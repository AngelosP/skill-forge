import { sha256Hex } from "../../utils/hash.ts";
import { samePath, stripExtendedPrefix } from "../../utils/paths.ts";
import type {
  ActivatedSkill,
  ActivationAssessment,
  ActivationTrigger,
  CatalogAttestation,
  CatalogEntry,
  FirstToolCall,
  PortEvent,
  RunStatus,
  SkillIdentity,
} from "./types.ts";

const TRIGGERS: ReadonlySet<string> = new Set<ActivationTrigger>([
  "user-invoked",
  "agent-invoked",
  "context-load",
]);

function asString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/** Turns a runtime `skill.invoked` event into the normalised record used everywhere else. */
export function normalizeInvoked(
  event: PortEvent,
  expected: SkillIdentity | null,
  platform: NodeJS.Platform = process.platform,
): ActivatedSkill {
  const data = event.data;
  const rawPath = asString(data.path);
  const trigger = asString(data.trigger);
  const turn = typeof data.invokedAtTurn === "number" ? data.invokedAtTurn : null;
  const normalizedPath = platform === "win32" ? stripExtendedPrefix(rawPath) : rawPath;
  return {
    name: asString(data.name),
    path: normalizedPath,
    contentSha256: sha256Hex(asString(data.content)),
    timestamp: event.timestamp,
    trigger: TRIGGERS.has(trigger) ? (trigger as ActivationTrigger) : "unknown",
    source: asString(data.source) || "unknown",
    eventId: event.id,
    invokedAtTurn: turn,
    matchesExpected:
      expected !== null &&
      asString(data.name) === expected.name &&
      normalizedPath.length > 0 &&
      samePath(normalizedPath, expected.skillMdPath, platform),
  };
}

/** Collects `skill.invoked` events as they arrive so a caller can react before the run ends. */
export class ActivationObserver {
  private readonly expected: SkillIdentity | null;
  private readonly platform: NodeJS.Platform;
  private readonly seen: ActivatedSkill[] = [];

  constructor(expected: SkillIdentity | null, platform: NodeJS.Platform = process.platform) {
    this.expected = expected;
    this.platform = platform;
  }

  observe(event: PortEvent): ActivatedSkill | null {
    if (event.type !== "skill.invoked") return null;
    const activation = normalizeInvoked(event, this.expected, this.platform);
    this.seen.push(activation);
    return activation;
  }

  get activations(): readonly ActivatedSkill[] {
    return this.seen;
  }
}

export interface AssessInput {
  expected: SkillIdentity | null;
  activations: readonly ActivatedSkill[];
  status: RunStatus;
  /** True when the run's isolation was not what it claimed; the run measures nothing. */
  contaminated: boolean;
  /** Overrides the default (catalog) explanation when something else contaminated the run. */
  contaminatedReason?: string;
  /** The first tool the model asked for (see `extractFirstToolCall`); null when it asked for none. */
  firstToolCall: FirstToolCall | null;
}

type Verdict = Pick<ActivationAssessment, "verdict" | "reason">;

/**
 * Decides what a run says about activation, two ways.
 *
 * `verdict` says whether the skill was activated at any point:
 * - A skill call the model made on its own is evidence even if the run later failed or timed out.
 * - A missing call is only a negative on a run that completed; otherwise it is unknown.
 * - Injection the model did not choose (slash command, eager preload) is never a trigger success.
 *
 * `firstToolVerdict` separately records whether the first tool call selected the skill; see
 * `firstToolVerdictOf`.
 */
export function assessActivation(input: AssessInput): ActivationAssessment {
  const matching = input.activations.filter((a) => a.matchesExpected);
  const unrelated = input.activations.filter((a) => !a.matchesExpected);
  const anyTime = anyTimeVerdict(input, matching, unrelated);
  return {
    ...anyTime.result,
    expected: input.expected,
    matching,
    unrelated,
    firstToolCall: input.firstToolCall,
    firstToolVerdict: anyTime.settled ? anyTime.result : firstToolVerdictOf(input, matching),
  };
}

/**
 * The any-time verdict. It is `settled` when the order of tool calls cannot change it: the run
 * measures nothing, the skill was injected, or the activation cannot be attributed.
 */
function anyTimeVerdict(
  input: AssessInput,
  matching: readonly ActivatedSkill[],
  unrelated: readonly ActivatedSkill[],
): { result: Verdict; settled: boolean } {
  const settled = (verdict: Verdict["verdict"], reason: string) => ({
    result: { verdict, reason },
    settled: true,
  });
  const open = (verdict: Verdict["verdict"], reason: string) => ({
    result: { verdict, reason },
    settled: false,
  });

  if (input.contaminated) {
    return settled(
      "unknown",
      input.contaminatedReason ??
        "The skill catalog was not the expected set, so this run measures nothing.",
    );
  }
  if (input.expected === null) {
    if (input.activations.length > 0) {
      return settled(
        "unknown",
        `A skill (${input.activations.map((a) => a.name).join(", ")}) was activated in a run that should have none.`,
      );
    }
    return input.status === "completed"
      ? settled("not_invoked", "No skill was visible and none was activated.")
      : settled("unknown", `Run ended as ${input.status}.`);
  }
  const unexpected = unrelated[0];
  if (unexpected !== undefined) {
    return settled(
      "unknown",
      unexpected.name !== input.expected.name
        ? `An unexpected skill ("${unexpected.name}") was activated; expected "${input.expected.name}".`
        : `An unexpected skill ("${unexpected.name}") was activated from a different path (${unexpected.path || "no path reported"}); expected ${input.expected.skillMdPath}.`,
    );
  }
  const injected = matching.filter(
    (a) => a.trigger === "user-invoked" || a.trigger === "context-load",
  );
  if (injected.length > 0) {
    return settled(
      "forced",
      `The skill was injected by "${injected[0]?.trigger}" rather than chosen by the model, so this is not an auto-trigger result.`,
    );
  }
  if (matching.some((a) => a.trigger === "agent-invoked")) {
    return open("invoked", "The model invoked the skill on its own (trigger agent-invoked).");
  }
  if (matching.length > 0) {
    // `trigger` is optional in the SDK's event type and absent from the documented
    // `skill.invoked` fields, so a runtime may omit it. That is not evidence either way.
    return settled(
      "unknown",
      "The runtime reported the skill as invoked but not who initiated it (no recognised trigger on the skill.invoked event), so this cannot be scored as an automatic activation.",
    );
  }
  if (input.status === "completed") {
    return open("not_invoked", "The run completed without the skill being invoked.");
  }
  return open(
    "unknown",
    `The run ended as ${input.status} before any activation; a missing skill.invoked event is not evidence of non-activation.`,
  );
}

/**
 * The first-tool rule: the skill counts as chosen only when the model's first tool call loaded
 * it. A load after any other tool, including a probe of another skill, is a negative, so a run
 * that timed out after its first call went elsewhere is decided too.
 */
function firstToolVerdictOf(input: AssessInput, matching: readonly ActivatedSkill[]): Verdict {
  const first = input.firstToolCall;
  const activated = matching.some((a) => a.trigger === "agent-invoked");
  const later = activated
    ? "; the model loaded the skill later, which this rule does not count as choosing it"
    : "";
  if (first === null) {
    if (activated) {
      return {
        verdict: "unknown",
        reason:
          "The runtime reported an activation, and no tool call was recorded, so what came first cannot be told.",
      };
    }
    return input.status === "completed"
      ? { verdict: "not_invoked", reason: "The run completed without the model calling any tool." }
      : {
          verdict: "unknown",
          reason: `The run ended as ${input.status} before the model called any tool.`,
        };
  }
  if (first.tool !== "skill") {
    return {
      verdict: "not_invoked",
      reason: `The model's first tool call was "${first.tool}", not the skill${later}.`,
    };
  }
  if (first.skill === null) {
    return {
      verdict: "unknown",
      reason:
        "The model's first tool call was the skill tool, and the skill it named could not be read.",
    };
  }
  if (first.skill !== input.expected?.name) {
    return {
      verdict: "not_invoked",
      reason: `The model's first tool call loaded another skill ("${first.skill}")${later}.`,
    };
  }
  if (activated) {
    return { verdict: "invoked", reason: "The model's first tool call loaded the skill." };
  }
  return {
    verdict: "unknown",
    reason:
      "The model's first tool call asked for the skill, and the runtime reported no activation of it.",
  };
}

/**
 * Compares the runtime's reported catalog with the expected set. Every expected skill must be
 * present, enabled and at the expected path, and nothing else may be visible.
 */
export function attestCatalog(
  expected: readonly SkillIdentity[],
  actual: readonly CatalogEntry[],
  platform: NodeJS.Platform = process.platform,
): CatalogAttestation {
  const problems: string[] = [];
  const normalizedActual = actual.map((entry) => ({
    name: entry.name,
    path: platform === "win32" ? stripExtendedPrefix(entry.path) : entry.path,
    source: entry.source,
    enabled: entry.enabled,
  }));
  for (const want of expected) {
    const byName = normalizedActual.filter((entry) => entry.name === want.name);
    if (byName.length === 0) {
      problems.push(`Expected skill "${want.name}" is not in the runtime catalog.`);
      continue;
    }
    const exact = byName.find((entry) => samePath(entry.path, want.skillMdPath, platform));
    if (!exact) {
      problems.push(
        `Skill "${want.name}" is loaded from ${byName.map((e) => e.path).join(", ")}, not the expected ${want.skillMdPath}.`,
      );
    } else if (!exact.enabled) {
      problems.push(`Skill "${want.name}" is present but disabled.`);
    }
  }
  for (const entry of normalizedActual) {
    const isExpected = expected.some(
      (want) => want.name === entry.name && samePath(entry.path, want.skillMdPath, platform),
    );
    if (!isExpected) {
      problems.push(
        `Unexpected skill "${entry.name}" (source ${entry.source}, path ${entry.path || "<none>"}) is visible to the runtime.`,
      );
    }
  }
  return { ok: problems.length === 0, expected: [...expected], actual: normalizedActual, problems };
}

import { loadPromptTemplate } from "../authoring/prompts.ts";
import type { Certainty, CertaintyStatus } from "../schemas/certainty.ts";
import type { ExamplesStore } from "../schemas/examples.ts";
import { EXAMPLES_SNAPSHOT_FILE, type TasteJudge } from "../schemas/run.ts";
import { sha256Hex } from "../utils/hash.ts";
import { currentCertainty, DEFAULT_CERTAINTY_BAR, partitionExamples } from "./certainty.ts";
import { loadExamples } from "./examples.ts";
import type { TasteJudgeMode } from "./taste-judge.ts";
import { guidanceSnapshot, type TasteGuidance, tastePrompt } from "./taste-session.ts";

export interface TasteOptions {
  tasteJudge?: TasteJudgeMode;
  anchorCount?: number;
  certaintyFile?: string;
  certaintyBar?: Certainty["bar"];
}

export type PreparedTaste =
  | { manifest: Extract<TasteJudge, { mode: "human" }> }
  | {
      manifest: Extract<TasteJudge, { mode: "ai" }>;
      guidance: TasteGuidance;
      snapshot: ExamplesStore;
      snapshotText: string;
      storeSha256: string;
      certainty: CertaintyStatus;
    };

export async function prepareTaste(
  options: TasteOptions,
  skillDir: string,
  model: string,
): Promise<PreparedTaste | null> {
  if (options.tasteJudge === undefined) return null;
  if (options.tasteJudge === "human") return { manifest: { mode: "human" } };
  const { store, sha256: storeSha256 } = await loadExamples(skillDir);
  const { anchors } = partitionExamples(store, options.anchorCount);
  const template = await loadPromptTemplate("taste-judge");
  const promptSha256 = sha256Hex(template);
  const guidance = {
    template,
    anchors,
    ...(store.styleNote === undefined ? {} : { styleNote: store.styleNote }),
  };
  tastePrompt(guidance, { task: "", output: "" });
  const snapshot = guidanceSnapshot(store, anchors);
  const snapshotText = `${JSON.stringify(snapshot, null, 2)}\n`;
  return {
    manifest: {
      mode: "ai",
      model,
      promptSha256,
      examples: { snapshotFile: EXAMPLES_SNAPSHOT_FILE, sha256: sha256Hex(snapshotText) },
    },
    guidance,
    snapshot,
    snapshotText,
    storeSha256,
    certainty: await currentCertainty(
      options.certaintyFile,
      store,
      anchors,
      model,
      promptSha256,
      options.certaintyBar ?? DEFAULT_CERTAINTY_BAR,
    ),
  };
}

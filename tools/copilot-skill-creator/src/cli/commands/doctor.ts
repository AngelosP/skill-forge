import path from "node:path";
import { parseArgs } from "node:util";
import { runDoctor } from "../../doctor/doctor.ts";
import { formatDoctorText } from "../../doctor/format.ts";
import { DEFAULT_MODEL } from "../../runtime/compat.ts";
import { resolveGitHubToken } from "../../runtime/isolation/env.ts";
import { defaultSandboxRoot } from "../../runtime/isolation/workspace.ts";
import { ExitCode, errorMessage } from "../../utils/errors.ts";
import { usageErrors } from "../args.ts";
import type { CliContext, Command } from "../context.ts";

export const DOCTOR_HELP = `Usage: skillforge doctor [options]

Checks that this machine can run skillforge: Node.js, the Copilot SDK and runtime, sign-in, the
model, session isolation, and the folders skillforge writes to. It sends no prompt, so it costs no
premium requests, and it never prints credentials.

Options:
  --json                 Print the report as JSON.
  --model <id>           The model to check (default: ${DEFAULT_MODEL}).
  --sandbox-root <dir>   Where per-run sandboxes are created (default: <temp>/skillforge).
  -h, --help             Show this help.

Exit codes: 0 no check failed (warnings are allowed), 2 usage error, 4 a check failed.
`;

async function run(args: readonly string[], ctx: CliContext): Promise<number> {
  const { values } = usageErrors(() =>
    parseArgs({
      args: [...args],
      options: {
        json: { type: "boolean" },
        model: { type: "string" },
        "sandbox-root": { type: "string" },
        help: { type: "boolean", short: "h" },
      },
      allowPositionals: false,
      strict: true,
    }),
  );
  if (values.help) {
    ctx.io.stdout(DOCTOR_HELP);
    return ExitCode.Ok;
  }

  let runtime: Awaited<ReturnType<CliContext["loadRuntime"]>> | null = null;
  let loadError: string | undefined;
  try {
    runtime = await ctx.loadRuntime();
  } catch (error) {
    loadError = errorMessage(error);
  }

  const token = resolveGitHubToken(ctx.env, ctx.platform);
  const sandboxRoot = values["sandbox-root"];
  const report = await runDoctor({
    nodeVersion: ctx.nodeVersion,
    platform: ctx.platform,
    model: values.model ?? DEFAULT_MODEL,
    sandboxRoot: sandboxRoot ? path.resolve(ctx.cwd, sandboxRoot) : defaultSandboxRoot(),
    artifactsRoot: path.join(ctx.cwd, ".skillforge"),
    runtime,
    ...(loadError === undefined ? {} : { loadError }),
    knownSecrets: token ? [token.token] : [],
  });
  ctx.io.stdout(values.json ? `${JSON.stringify(report, null, 2)}\n` : formatDoctorText(report));
  return report.ok ? ExitCode.Ok : ExitCode.Environment;
}

export const doctorCommand: Command = {
  summary: "Check that this machine can run skillforge (Node.js, SDK, sign-in, model, folders).",
  run,
};

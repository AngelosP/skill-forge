import {
  diffPatchLines,
  diffStatLines,
  diffSummary,
  hunkHeader,
  type TreeDiff,
} from "../skills/diff.ts";
import { plural } from "../utils/text.ts";

/** How many lines of a unified diff a command prints unless told otherwise. */
export const DEFAULT_PATCH_LINES = 400;

const OP_PREFIX = { same: " ", del: "-", add: "+" } as const;

/**
 * The summary, one line per changed file and, unless `patch` is false, the unified diff cut
 * after `maxLines` lines. `more` tells the reader how to see what was cut.
 */
export function diffTextLines(
  diff: TreeDiff,
  options: { patch: boolean; maxLines: number; more: string },
): string[] {
  const lines = [diffSummary(diff), ...diffStatLines(diff)];
  if (!options.patch || diff.identical) return lines;
  const { lines: patch, hidden } = diffPatchLines(diff, options.maxLines);
  lines.push("", ...patch);
  if (hidden > 0) lines.push(`(${plural(hidden, "more line")} not shown. ${options.more})`);
  return lines;
}

/** The whole comparison as plain data; JSON escapes whatever the files contain. */
export function diffJson(diff: TreeDiff) {
  return {
    before: diff.before,
    after: diff.after,
    identical: diff.identical,
    counts: diff.counts,
    changes: diff.changes.map((change) => ({
      path: change.path,
      status: change.status,
      toolSide: change.toolSide,
      before: change.before,
      after: change.after,
      content:
        change.content.kind === "text"
          ? {
              kind: "text" as const,
              added: change.content.added,
              removed: change.content.removed,
              notes: change.content.notes,
              hunks: change.content.hunks.map((hunk) => ({
                header: hunkHeader(hunk),
                lines: hunk.ops.map((op) => `${OP_PREFIX[op.kind]}${op.text}`),
              })),
            }
          : change.content,
    })),
  };
}

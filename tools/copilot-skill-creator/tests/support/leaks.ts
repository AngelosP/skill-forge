/**
 * Whether `text` mentions the directory `target`, however the path was written. Letter case is
 * ignored and every run of `\` and `/` counts as one separator, so the check also sees a path
 * that JSON escaped once or more. Runtime telemetry holds file paths as JSON text inside a JSON
 * string, which leaves four backslashes between the parts of a Windows path in a `.jsonl` file.
 * It also sees a path that a URL percent-encoded, and a drive written the Git Bash (`/c/`) or WSL
 * (`/mnt/c/`) way. This check is written apart from the redaction code so that it does not share
 * that code's mistakes.
 */
export function mentionsPath(text: string, target: string): boolean {
  return foldPathSpelling(text).includes(foldPathSpelling(target));
}

function foldPathSpelling(text: string): string {
  return decodePercent(text)
    .toLowerCase()
    .replace(/[\\/]+/g, "/")
    .replace(/(^|[^a-z0-9_.-])\/(?:mnt\/)?([a-z])\//g, "$1$2:/");
}

function decodePercent(text: string): string {
  return text.replace(/(?:%[0-9A-Fa-f]{2})+/g, (run) => {
    try {
      return decodeURIComponent(run);
    } catch {
      return run;
    }
  });
}

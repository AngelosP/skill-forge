import { errorCode, errorMessage, SkillforgeError } from "../utils/errors.ts";

/** Node ends some messages with advice about dashes: "To specify a positional argument ...". */
const DASH_ADVICE = /\.?\s*To specify .*$/s;

/**
 * Runs `node:util` `parseArgs` and turns its failures into usage errors (exit code 2). The advice
 * about dashes at the end of Node's message is noise for a typo, so it is dropped.
 */
export function usageErrors<T>(parse: () => T): T {
  try {
    return parse();
  } catch (error) {
    if (errorCode(error)?.startsWith("ERR_PARSE_ARGS_")) {
      throw new SkillforgeError("USAGE", errorMessage(error).replace(DASH_ADVICE, ""));
    }
    throw error;
  }
}

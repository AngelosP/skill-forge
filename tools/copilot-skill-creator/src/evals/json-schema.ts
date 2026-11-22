import { Ajv, type ErrorObject, type ValidateFunction } from "ajv";
import { Ajv2020 } from "ajv/dist/2020.js";

// Unknown keywords are errors so a typo in a schema cannot silently weaken a check. `format` is
// not validated (it needs a separate package), and `strictTypes`/`strictRequired` are off because
// they reject ordinary, correct schemas.
const OPTIONS = {
  allErrors: true,
  strictSchema: true,
  strictTypes: false,
  strictTuples: false,
  strictRequired: false,
  validateFormats: false,
} as const;

const DRAFT_07 = /^https?:\/\/json-schema\.org\/draft-07\/schema#?$/;
const DRAFT_2020 = /^https?:\/\/json-schema\.org\/draft\/2020-12\/schema#?$/;

const MAX_REPORTED_ERRORS = 8;

/** Returns one message per violation; an empty list means the data is valid. */
export type SchemaChecker = (data: unknown) => string[];

function describeError(error: ErrorObject): string {
  const where = error.instancePath === "" ? "the document" : error.instancePath;
  const extra =
    error.keyword === "additionalProperties" && typeof error.params.additionalProperty === "string"
      ? ` ("${error.params.additionalProperty}")`
      : "";
  return `${where} ${error.message ?? "is invalid"}${extra}`;
}

/**
 * Compiles an inline JSON Schema. Draft 2020-12 is the default and draft-07 is accepted when the
 * schema says so; anything else, and any schema Ajv rejects, throws with a readable message.
 */
export function compileJsonSchema(schema: Record<string, unknown>): SchemaChecker {
  const dialect = schema.$schema;
  let ajv: Ajv | Ajv2020;
  if (dialect === undefined || (typeof dialect === "string" && DRAFT_2020.test(dialect))) {
    ajv = new Ajv2020(OPTIONS);
  } else if (typeof dialect === "string" && DRAFT_07.test(dialect)) {
    ajv = new Ajv(OPTIONS);
  } else {
    throw new Error(
      `unsupported $schema ${JSON.stringify(dialect)}; use draft 2020-12 or draft-07`,
    );
  }
  let validate: ValidateFunction;
  try {
    validate = ajv.compile(schema);
  } catch (error) {
    throw new Error(
      `not a valid JSON Schema: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  return (data) => {
    if (validate(data)) return [];
    const errors = validate.errors ?? [];
    const messages = errors.slice(0, MAX_REPORTED_ERRORS).map(describeError);
    if (errors.length > MAX_REPORTED_ERRORS) {
      messages.push(`…and ${errors.length - MAX_REPORTED_ERRORS} more`);
    }
    return messages;
  };
}

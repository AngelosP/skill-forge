/** Stable process exit codes. Documented in docs/cli.md; do not renumber. */
export const ExitCode = {
  Ok: 0,
  /** Unexpected internal error. */
  Failure: 1,
  /** Invalid command line usage. */
  Usage: 2,
  /** A skill or evaluation suite failed validation. */
  Invalid: 3,
  /** The environment cannot run live sessions (runtime, authentication, model). */
  Environment: 4,
  /** The command finished but some trials were invalid, blocked or timed out. */
  Incomplete: 5,
  /** A safety policy refused the operation. */
  Refused: 6,
} as const;

export type ExitCodeValue = (typeof ExitCode)[keyof typeof ExitCode];

export type ErrorCode =
  | "USAGE"
  | "INTERNAL"
  | "NOT_FOUND"
  | "INVALID_SKILL"
  | "INVALID_SUITE"
  | "INVALID_EXAMPLES"
  | "INVALID_ARTIFACT"
  | "ENVIRONMENT"
  | "AUTH_MISSING"
  | "MODEL_UNAVAILABLE"
  | "LINK_REFUSED"
  | "PATH_ESCAPE"
  | "UNSAFE_WORKSPACE"
  | "POLICY_REFUSED"
  | "CONTAMINATED_CATALOG"
  | "CONTAMINATED_SURFACE"
  | "ARTIFACT_EXISTS"
  | "OUTPUT_TOO_LARGE"
  | "TIMEOUT"
  | "CANCELLED"
  | "SDK_ERROR"
  | "RATE_LIMITED"
  | "QUOTA_EXCEEDED"
  | "POLICY_BLOCKED";

const EXIT_BY_CODE: Record<ErrorCode, ExitCodeValue> = {
  USAGE: ExitCode.Usage,
  INTERNAL: ExitCode.Failure,
  NOT_FOUND: ExitCode.Invalid,
  INVALID_SKILL: ExitCode.Invalid,
  INVALID_SUITE: ExitCode.Invalid,
  INVALID_EXAMPLES: ExitCode.Invalid,
  INVALID_ARTIFACT: ExitCode.Invalid,
  ENVIRONMENT: ExitCode.Environment,
  AUTH_MISSING: ExitCode.Environment,
  MODEL_UNAVAILABLE: ExitCode.Environment,
  LINK_REFUSED: ExitCode.Refused,
  PATH_ESCAPE: ExitCode.Refused,
  UNSAFE_WORKSPACE: ExitCode.Refused,
  POLICY_REFUSED: ExitCode.Refused,
  CONTAMINATED_CATALOG: ExitCode.Incomplete,
  CONTAMINATED_SURFACE: ExitCode.Incomplete,
  ARTIFACT_EXISTS: ExitCode.Refused,
  OUTPUT_TOO_LARGE: ExitCode.Incomplete,
  TIMEOUT: ExitCode.Incomplete,
  CANCELLED: ExitCode.Incomplete,
  SDK_ERROR: ExitCode.Failure,
  RATE_LIMITED: ExitCode.Incomplete,
  QUOTA_EXCEEDED: ExitCode.Incomplete,
  POLICY_BLOCKED: ExitCode.Environment,
};

export class SkillforgeError extends Error {
  readonly code: ErrorCode;
  readonly details: Record<string, unknown> | undefined;

  constructor(
    code: ErrorCode,
    message: string,
    options: { details?: Record<string, unknown>; cause?: unknown } = {},
  ) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = "SkillforgeError";
    this.code = code;
    this.details = options.details;
  }

  get exitCode(): ExitCodeValue {
    return EXIT_BY_CODE[this.code];
  }
}

export function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return typeof error === "string" ? error : JSON.stringify(error);
}

export function errorCode(error: unknown): string | undefined {
  if (error instanceof SkillforgeError) return error.code;
  if (typeof error === "object" && error !== null && "code" in error) {
    const code = (error as { code: unknown }).code;
    return typeof code === "string" ? code : undefined;
  }
  return undefined;
}

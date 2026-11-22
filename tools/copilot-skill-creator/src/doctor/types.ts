export type CheckStatus = "pass" | "warn" | "fail" | "info" | "skip";

export interface DoctorCheck {
  /** Stable identifier for automation; the title and wording may change. */
  id: string;
  title: string;
  status: CheckStatus;
  detail: string;
  /** What to do about a warning or failure. */
  hint?: string;
}

export interface DoctorFacts {
  node: string;
  platform: string;
  sdk: string | null;
  runtime: string | null;
  protocol: number | null;
  model: string;
  authType: string | null;
  /** Name of the environment variable a token came from; never the token. */
  tokenSource: string | null;
}

export interface DoctorReport {
  schemaVersion: 1;
  /** True when no check failed; warnings do not make a report not ok. */
  ok: boolean;
  checks: DoctorCheck[];
  counts: Record<CheckStatus, number>;
  facts: DoctorFacts;
}

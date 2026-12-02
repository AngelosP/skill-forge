import path from "node:path";
import { fileURLToPath } from "node:url";
import { LOOK_ALIKES, MATCHING } from "../head-to-head/requests-select.mjs";
import { defaultFinalRequestsDirectory } from "./private-storage.mjs";

export const STUDY_SEED = "look-alikes-20261129";
export const DEV_SEED = "look-alikes-dev-20261129";
export const FINAL_TASK_IDS = Object.freeze([
  "delay-repay-claims",
  "disk-alerts",
  "tool-return-fees",
  "clearance-markdowns",
  "chore-points",
  "regatta-series",
  "allotment-offers",
  "print-quota",
  "return-refunds",
  "stationery-issue",
  "class-register",
  "excess-baggage",
  "taxi-fare-rules",
  "fuel-log-economy",
  "backup-retention",
  "enrolment-caps",
  "stop-departure-board",
  "golf-stableford",
  "loyalty-points",
  "cert-renewals",
  "flaky-tests",
  "toll-road-charges",
  "fridge-shelf-check",
  "bin-rota-plan",
  "coupon-checkout",
  "telescope-slots",
  "pager-rota",
  "gift-card-ledger",
  "cinema-showtimes",
  "price-match",
  "swim-heats",
  "bouldering-scorecard",
]);

export const COUNTS = Object.freeze({
  final: Object.freeze({ positives: MATCHING.keep, nearMisses: LOOK_ALIKES.keep }),
  dev: Object.freeze({ positives: 4, nearMisses: 8 }),
});
export const CANDIDATE_COUNTS = Object.freeze({
  matching: MATCHING.candidates,
  lookAlikes: LOOK_ALIKES.candidates,
});

export const DEFAULT_PACKET_ROOT = process.env.LOCALAPPDATA
  ? path.join(process.env.LOCALAPPDATA, "look-alikes-followup-20261202-packets")
  : undefined;
export const REQUESTS_DIR = fileURLToPath(new URL("./requests", import.meta.url));
export const FINAL_REQUESTS_DIR = defaultFinalRequestsDirectory();
export const DEV_REQUESTS_DIR = path.join(REQUESTS_DIR, "dev");
export const REQUESTS_DIRS = Object.freeze({ final: FINAL_REQUESTS_DIR, dev: DEV_REQUESTS_DIR });

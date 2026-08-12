import { PermanentPolicyError } from "../mediaPolicy.js";

const MAX_ATTEMPTS = 12;
const BASE_DELAY_MS = 30_000;
const MAX_DELAY_MS = 60 * 60 * 1000;

export type FailureAcknowledgement = {
  state: "failed";
  permanent: boolean;
  error_code: string;
  error_summary: string;
  retry_at?: string;
};

export function outboundFailureAcknowledgement(
  error: unknown,
  attemptCount: number,
  now = new Date(),
): FailureAcknowledgement {
  const summary = error instanceof Error ? error.message : String(error);
  if (error instanceof PermanentPolicyError) {
    return {
      state: "failed",
      permanent: true,
      error_code: "connector_policy_rejected",
      error_summary: summary,
    };
  }
  if (attemptCount >= MAX_ATTEMPTS) {
    return {
      state: "failed",
      permanent: true,
      error_code: "connector_retry_exhausted",
      error_summary: summary,
    };
  }
  const delay = Math.min(MAX_DELAY_MS, BASE_DELAY_MS * 2 ** Math.max(0, attemptCount - 1));
  return {
    state: "failed",
    permanent: false,
    error_code: "connector_send_failed",
    error_summary: summary,
    retry_at: new Date(now.getTime() + delay).toISOString(),
  };
}

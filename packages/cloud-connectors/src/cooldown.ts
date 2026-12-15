/**
 * Runtime-agnostic poll cooldown and upstream request-count budgeting helpers.
 *
 * Helps server-side schedulers stay safely under provider rate limits:
 * - FireBoard: 200 calls/hr and 17 calls / 5 min per IP -> scales cooldown by 20s per upstream HTTP call.
 * - MEATER Cloud: recommended 2 req/60s -> >= 30s poll floor.
 * - Govee Developer API: >= 30s poll floor protects per-account quotas.
 */

import { PROVIDER_MIN_POLL_SECONDS, type CloudProvider, type FetchLike } from "./types.js";

/**
 * FireBoard allows 17 calls / 5 min per IP (and 200 calls / hr).
 * Budgeting 20s per upstream HTTP call keeps sustained throughput at <= 15 calls / 5 min.
 */
export const FIREBOARD_SECONDS_PER_UPSTREAM_CALL = 20;

export interface AccountCooldownState {
  provider: CloudProvider;
  lastSyncedAt?: string | null;
  nextAllowedSyncAt?: string | null;
}

/**
 * Compute the next minimum poll cooldown (in seconds) based on the provider and
 * the actual number of upstream HTTP requests made during a sync attempt.
 */
export function computeNextPollCooldownSeconds(
  provider: CloudProvider,
  upstreamCallCount = 1,
): number {
  const minPollSeconds = PROVIDER_MIN_POLL_SECONDS[provider];
  if (provider === "fireboard") {
    const calls = Number.isFinite(upstreamCallCount) && upstreamCallCount > 0
      ? Math.ceil(upstreamCallCount)
      : 1;
    return Math.max(minPollSeconds, calls * FIREBOARD_SECONDS_PER_UPSTREAM_CALL);
  }
  return minPollSeconds;
}

/**
 * Compute a safe backoff cooldown (in seconds) after an upstream HTTP 429 rate-limit response.
 */
export function computeRateLimitBackoffSeconds(
  provider: CloudProvider,
  retryAfterSeconds?: number,
): number {
  const minPollSeconds = PROVIDER_MIN_POLL_SECONDS[provider];
  const parsed =
    typeof retryAfterSeconds === "number" && Number.isFinite(retryAfterSeconds) && retryAfterSeconds > 0
      ? Math.ceil(retryAfterSeconds)
      : 120;
  return Math.max(minPollSeconds * 2, parsed);
}

/**
 * Compute remaining seconds before an account is eligible to sync again (`0` if ready now).
 */
export function remainingCooldownSeconds(
  account: AccountCooldownState,
  nowMs = Date.now(),
): number {
  const minPollMs = PROVIDER_MIN_POLL_SECONDS[account.provider] * 1000;
  let waitUntilMs = 0;

  if (account.nextAllowedSyncAt) {
    const parsed = Date.parse(account.nextAllowedSyncAt);
    if (!Number.isNaN(parsed)) waitUntilMs = Math.max(waitUntilMs, parsed);
  }
  if (account.lastSyncedAt) {
    const parsed = Date.parse(account.lastSyncedAt);
    if (!Number.isNaN(parsed)) waitUntilMs = Math.max(waitUntilMs, parsed + minPollMs);
  }

  if (waitUntilMs <= nowMs) return 0;
  return Math.max(1, Math.ceil((waitUntilMs - nowMs) / 1000));
}

export interface CountedFetchHandle {
  fetchImpl: FetchLike;
  getCallCount: () => number;
}

/**
 * Wrap a FetchLike implementation to count how many upstream HTTP requests a sync executes.
 */
export function createCountedFetch(baseFetch: FetchLike = fetch): CountedFetchHandle {
  let count = 0;
  return {
    fetchImpl: (input, init) => {
      count += 1;
      return baseFetch(input, init);
    },
    getCallCount: () => count,
  };
}

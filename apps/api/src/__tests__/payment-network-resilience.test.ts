import { describe, it, expect, vi } from "vitest";
import {
  classifyProviderError,
  retryIdempotentProviderRead,
  withProviderTimeout,
} from "../modules/payment/services/payment-error-classifier";

describe("RZP-006 — Network Failure, Timeout & Error Classification", () => {
  it("classifies timeouts, rate limits, and 5xx/socket errors as retryable & ambiguous", () => {
    expect(classifyProviderError(new Error("connect ETIMEDOUT"))).toMatchObject({
      category: "PROVIDER_TIMEOUT",
      isRetryable: true,
      isAmbiguous: true,
      httpStatus: 504,
    });

    expect(classifyProviderError({ statusCode: 429, message: "Too many requests" })).toMatchObject({
      category: "RATE_LIMITED",
      isRetryable: true,
      isAmbiguous: true,
      httpStatus: 429,
    });

    expect(
      classifyProviderError({ statusCode: 503, message: "Service unavailable" })
    ).toMatchObject({
      category: "PROVIDER_UNAVAILABLE",
      isRetryable: true,
      isAmbiguous: true,
      httpStatus: 503,
    });
  });

  it("classifies 400/401/403 gateway errors as non-retryable and non-ambiguous", () => {
    expect(classifyProviderError({ statusCode: 400, message: "Bad amount" })).toMatchObject({
      category: "INVALID_REQUEST",
      isRetryable: false,
      isAmbiguous: false,
      httpStatus: 502,
    });

    expect(classifyProviderError({ statusCode: 401, message: "Invalid key" })).toMatchObject({
      category: "AUTHENTICATION_ERROR",
      isRetryable: false,
      isAmbiguous: false,
      httpStatus: 502,
    });
  });

  it("retries transient read errors up to maxAttempts and stops immediately on non-retryable errors", async () => {
    const transientFn = vi
      .fn()
      .mockRejectedValueOnce(new Error("ECONNRESET"))
      .mockRejectedValueOnce({ statusCode: 503 })
      .mockResolvedValueOnce({ id: "pay_ok" });

    const ok = await retryIdempotentProviderRead(transientFn, { maxAttempts: 3, baseDelayMs: 1 });
    expect(ok).toEqual({ id: "pay_ok" });
    expect(transientFn).toHaveBeenCalledTimes(3);

    const nonRetryableFn = vi.fn().mockRejectedValue({ statusCode: 400, message: "Bad request" });
    await expect(
      retryIdempotentProviderRead(nonRetryableFn, { maxAttempts: 3, baseDelayMs: 1 })
    ).rejects.toMatchObject({ statusCode: 400 });
    expect(nonRetryableFn).toHaveBeenCalledTimes(1);
  });

  it("rejects with TimeoutError when provider call exceeds timeout", async () => {
    const neverResolving = new Promise(() => {});
    await expect(withProviderTimeout(neverResolving, 10, "Test call")).rejects.toMatchObject({
      name: "TimeoutError",
    });
  });
});

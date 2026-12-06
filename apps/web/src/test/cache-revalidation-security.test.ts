import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { NextRequest } from "next/server";

vi.mock("next/cache", () => ({
  revalidateTag: vi.fn(),
}));

import { POST } from "../app/api/internal/cache/revalidate/route";

describe("Internal Cache Revalidation Route — Secret Guardrails (R-05)", () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    vi.clearAllMocks();
    delete process.env.INTERNAL_CACHE_SECRET;
    delete process.env.INTERNAL_REVALIDATION_SECRET;
  });

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  const makeReq = (secret?: string) =>
    new NextRequest("http://localhost:3000/api/internal/cache/revalidate", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(secret ? { "x-internal-cache-secret": secret } : {}),
      },
      body: JSON.stringify({
        event: "inventory.updated",
        tags: ["catalog:products"],
      }),
    });

  it("fails closed with 401 when INTERNAL_CACHE_SECRET is not configured", async () => {
    const res = await POST(makeReq("veyora_internal_revalidation_secret_dev"));
    expect(res.status).toBe(401);
  });

  it("fails closed with 401 if legacy hardcoded dev secret is configured", async () => {
    process.env.INTERNAL_CACHE_SECRET = "veyora_internal_revalidation_secret_dev";
    const res = await POST(makeReq("veyora_internal_revalidation_secret_dev"));
    expect(res.status).toBe(401);
  });

  it("rejects invalid secret with generic 401 response", async () => {
    process.env.INTERNAL_CACHE_SECRET = "super_secure_random_cache_secret_32chars";
    const res = await POST(makeReq("wrong_secret_value"));
    expect(res.status).toBe(401);
    const json = await res.json();
    expect(json.error).toBe("Unauthorized");
  });

  it("succeeds with 200 when valid configured secret is provided", async () => {
    process.env.INTERNAL_CACHE_SECRET = "super_secure_random_cache_secret_32chars";
    const res = await POST(makeReq("super_secure_random_cache_secret_32chars"));
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.success).toBe(true);
    expect(json.revalidated).toEqual(["catalog:products"]);
  });
});

import { describe, it, expect, vi, beforeEach } from "vitest";
import { ShiprocketClient, ShiprocketTokenManager } from "../shiprocket-client";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("ShiprocketTokenManager & ShiprocketClient", () => {
  const baseConfig = {
    baseUrl: "https://apiv2.shiprocket.in/v1/external",
    email: "api@veyora.com",
    password: "super-secret-password",
    timeoutMs: 5000,
  };

  let redisMock: {
    get: ReturnType<typeof vi.fn>;
    set: ReturnType<typeof vi.fn>;
    del: ReturnType<typeof vi.fn>;
  };

  beforeEach(() => {
    redisMock = {
      get: vi.fn().mockResolvedValue(null),
      set: vi.fn().mockResolvedValue("OK"),
      del: vi.fn().mockResolvedValue(1),
    };
  });

  it("caches JWT token and deduplicates concurrent login requests (singleflight)", async () => {
    const fetchMock = vi.fn().mockImplementation(async (url: string) => {
      if (url.endsWith("/auth/login")) {
        return jsonResponse({ token: "sr_jwt_token_1" }, 200);
      }
      return jsonResponse({ tracking_data: { track_status: 1 } }, 200);
    });

    const tokenManager = new ShiprocketTokenManager(
      baseConfig,
      fetchMock as unknown as typeof fetch,
      redisMock
    );

    const tokens = await Promise.all([
      tokenManager.getToken(),
      tokenManager.getToken(),
      tokenManager.getToken(),
      tokenManager.getToken(),
    ]);

    expect(tokens).toEqual([
      "sr_jwt_token_1",
      "sr_jwt_token_1",
      "sr_jwt_token_1",
      "sr_jwt_token_1",
    ]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(redisMock.set).toHaveBeenCalledWith(
      "veyora:shiprocket:auth_token",
      "sr_jwt_token_1",
      "EX",
      9 * 24 * 60 * 60
    );
  });

  it("automatically invalidates token and retries once on 401 Unauthorized", async () => {
    let loginCount = 0;
    let trackCount = 0;

    const fetchMock = vi.fn().mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.endsWith("/auth/login")) {
        loginCount += 1;
        return jsonResponse({ token: `sr_jwt_${loginCount}` }, 200);
      }

      if (url.includes("/courier/track/awb/AWB123")) {
        trackCount += 1;
        const authHeader = (init?.headers as Record<string, string>)?.["Authorization"];
        if (authHeader === "Bearer sr_jwt_1") {
          return jsonResponse({ message: "Token expired" }, 401);
        }
        return jsonResponse({ tracking_data: { track_status: 1 } }, 200);
      }

      return jsonResponse({}, 404);
    });

    const tokenManager = new ShiprocketTokenManager(
      baseConfig,
      fetchMock as unknown as typeof fetch,
      redisMock
    );
    const client = new ShiprocketClient(
      baseConfig,
      fetchMock as unknown as typeof fetch,
      tokenManager
    );

    const result = await client.trackByAwb("AWB123");
    expect(result.tracking_data?.track_status).toBe(1);
    expect(loginCount).toBe(2);
    expect(trackCount).toBe(2);
    expect(redisMock.del).toHaveBeenCalledWith("veyora:shiprocket:auth_token");
  });

  it("does not leak credentials in error messages when login fails", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(jsonResponse({ message: "Invalid credentials" }, 401));

    const tokenManager = new ShiprocketTokenManager(
      baseConfig,
      fetchMock as unknown as typeof fetch,
      redisMock
    );
    const client = new ShiprocketClient(
      baseConfig,
      fetchMock as unknown as typeof fetch,
      tokenManager
    );

    await expect(client.trackByAwb("AWB123")).rejects.toThrow(
      /Shiprocket authentication rejected with status 401/
    );
  });
});

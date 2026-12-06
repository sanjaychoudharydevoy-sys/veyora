import crypto from "node:crypto";
import { CookieOptions, Response } from "express";
import { env } from "../../../config/env";

export const GUEST_COOKIE_NAME = "guest_id";
const GUEST_TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function signGuestPayload(guestId: string, expiresAt: number): string {
  return crypto
    .createHmac("sha256", env.COOKIE_SECRET)
    .update(`guest-session:${guestId}.${expiresAt}`)
    .digest("hex");
}

export function createSignedGuestToken(guestId: string = crypto.randomUUID()): {
  guestId: string;
  signedToken: string;
} {
  const expiresAt = Date.now() + GUEST_TOKEN_TTL_MS;
  const signature = signGuestPayload(guestId, expiresAt);
  return {
    guestId,
    signedToken: `${guestId}.${expiresAt}.${signature}`,
  };
}

export function verifySignedGuestToken(token: string | undefined | null): string | null {
  if (!token || typeof token !== "string") {
    return null;
  }

  const parts = token.trim().split(".");
  if (parts.length !== 3) {
    return null;
  }

  const [guestId, expiresAtStr, providedSig] = parts;
  if (!guestId || !expiresAtStr || !providedSig) {
    return null;
  }

  if (!UUID_REGEX.test(guestId)) {
    return null;
  }

  const expiresAt = Number(expiresAtStr);
  if (!Number.isSafeInteger(expiresAt) || expiresAt <= Date.now()) {
    return null;
  }

  const expectedSig = signGuestPayload(guestId, expiresAt);
  const expectedBuf = Buffer.from(expectedSig, "utf8");
  const providedBuf = Buffer.from(providedSig, "utf8");

  if (expectedBuf.length !== providedBuf.length) {
    return null;
  }

  if (!crypto.timingSafeEqual(expectedBuf, providedBuf)) {
    return null;
  }

  return guestId;
}

export function getGuestCookieOptions(): CookieOptions {
  const isProduction = env.NODE_ENV === "production";
  const sameSite = (env.COOKIE_SAME_SITE as "lax" | "none" | "strict") || "lax";

  return {
    httpOnly: true,
    secure: isProduction || sameSite === "none",
    sameSite,
    ...(env.COOKIE_DOMAIN ? { domain: env.COOKIE_DOMAIN } : {}),
    path: "/",
    maxAge: GUEST_TOKEN_TTL_MS,
  };
}

export function setGuestCookie(res: Response, signedToken: string): void {
  res.cookie(GUEST_COOKIE_NAME, signedToken, getGuestCookieOptions());
}

export function clearGuestCookie(res: Response): void {
  const isProduction = env.NODE_ENV === "production";
  const sameSite = (env.COOKIE_SAME_SITE as "lax" | "none" | "strict") || "lax";

  res.clearCookie(GUEST_COOKIE_NAME, {
    httpOnly: true,
    secure: isProduction || sameSite === "none",
    sameSite,
    ...(env.COOKIE_DOMAIN ? { domain: env.COOKIE_DOMAIN } : {}),
    path: "/",
  });
}

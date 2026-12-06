import crypto from "node:crypto";
import { RedisService } from "../../../database/redis";
import { env } from "../../../config/env";
import { AuthTokens, AuthUser } from "@veyora/types";

export interface CachedRotationResult {
  user: AuthUser;
  tokens: AuthTokens;
  newSessionId: string;
}

export interface IRefreshCoordinator {
  acquireLock(hashedToken: string, ownerId: string, ttlMs: number): Promise<boolean>;
  releaseLock(hashedToken: string, ownerId: string): Promise<void>;
  setIdempotentResult(
    hashedToken: string,
    result: CachedRotationResult,
    ttlMs: number
  ): Promise<void>;
  getIdempotentResult(hashedToken: string): Promise<CachedRotationResult | null>;
  deleteIdempotentResult(hashedToken: string): Promise<void>;
}

const LOCK_PREFIX = "auth:refresh:lock:";
const RESULT_PREFIX = "auth:refresh:result:";

function deriveEncryptionKey(): Buffer {
  return crypto.createHash("sha256").update(`refresh-cache:${env.JWT_REFRESH_SECRET}`).digest();
}

function encryptPayload(payload: CachedRotationResult): string {
  const key = deriveEncryptionKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const plaintext = Buffer.from(JSON.stringify(payload), "utf8");
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString("base64")}.${tag.toString("base64")}.${encrypted.toString("base64")}`;
}

function decryptPayload(encoded: string): CachedRotationResult | null {
  try {
    const parts = encoded.split(".");
    if (parts.length !== 3) return null;
    const [ivB64, tagB64, dataB64] = parts;
    if (!ivB64 || !tagB64 || !dataB64) return null;

    const key = deriveEncryptionKey();
    const decipher = crypto.createDecipheriv("aes-256-gcm", key, Buffer.from(ivB64, "base64"));
    decipher.setAuthTag(Buffer.from(tagB64, "base64"));
    const decrypted = Buffer.concat([
      decipher.update(Buffer.from(dataB64, "base64")),
      decipher.final(),
    ]);
    return JSON.parse(decrypted.toString("utf8")) as CachedRotationResult;
  } catch {
    return null;
  }
}

export class RedisRefreshCoordinator implements IRefreshCoordinator {
  private readonly fallbackLocks = new Map<string, { ownerId: string; expiresAt: number }>();
  private readonly fallbackResults = new Map<string, { encrypted: string; expiresAt: number }>();

  private getReadyRedis() {
    try {
      const client = RedisService.getClient();
      if (client && client.status === "ready") {
        return client;
      }
    } catch {
      // Redis unavailable
    }
    return null;
  }

  async acquireLock(hashedToken: string, ownerId: string, ttlMs: number): Promise<boolean> {
    const redis = this.getReadyRedis();
    const key = `${LOCK_PREFIX}${hashedToken}`;
    if (redis) {
      const res = await redis.set(key, ownerId, "PX", ttlMs, "NX");
      return res === "OK";
    }

    const existing = this.fallbackLocks.get(key);
    if (existing && existing.expiresAt > Date.now()) {
      return false;
    }
    this.fallbackLocks.set(key, { ownerId, expiresAt: Date.now() + ttlMs });
    return true;
  }

  async releaseLock(hashedToken: string, ownerId: string): Promise<void> {
    const redis = this.getReadyRedis();
    const key = `${LOCK_PREFIX}${hashedToken}`;
    if (redis) {
      const script =
        'if redis.call("get", KEYS[1]) == ARGV[1] then return redis.call("del", KEYS[1]) else return 0 end';
      await redis.eval(script, 1, key, ownerId);
      return;
    }

    const existing = this.fallbackLocks.get(key);
    if (existing && existing.ownerId === ownerId) {
      this.fallbackLocks.delete(key);
    }
  }

  async setIdempotentResult(
    hashedToken: string,
    result: CachedRotationResult,
    ttlMs: number
  ): Promise<void> {
    const encrypted = encryptPayload(result);
    const key = `${RESULT_PREFIX}${hashedToken}`;
    const redis = this.getReadyRedis();
    if (redis) {
      await redis.set(key, encrypted, "PX", ttlMs);
      return;
    }

    this.fallbackResults.set(key, { encrypted, expiresAt: Date.now() + ttlMs });
    setTimeout(() => {
      this.fallbackResults.delete(key);
    }, ttlMs).unref?.();
  }

  async getIdempotentResult(hashedToken: string): Promise<CachedRotationResult | null> {
    const key = `${RESULT_PREFIX}${hashedToken}`;
    const redis = this.getReadyRedis();
    if (redis) {
      const encoded = await redis.get(key);
      return encoded ? decryptPayload(encoded) : null;
    }

    const entry = this.fallbackResults.get(key);
    if (!entry || entry.expiresAt <= Date.now()) {
      this.fallbackResults.delete(key);
      return null;
    }
    return decryptPayload(entry.encrypted);
  }

  async deleteIdempotentResult(hashedToken: string): Promise<void> {
    const key = `${RESULT_PREFIX}${hashedToken}`;
    const redis = this.getReadyRedis();
    if (redis) {
      await redis.del(key);
      return;
    }
    this.fallbackResults.delete(key);
  }
}

export const defaultRefreshCoordinator = new RedisRefreshCoordinator();

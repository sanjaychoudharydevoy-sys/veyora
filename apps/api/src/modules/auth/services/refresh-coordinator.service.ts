import crypto from "node:crypto";
import { RedisService } from "../../../database/redis";
import { env } from "../../../config/env";
import { logger } from "../../../config/logger";
import { AppError } from "@veyora/utils";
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
  private requireReadyRedis() {
    try {
      const client = RedisService.getClient();
      if (client && client.status === "ready") {
        return client;
      }
    } catch {
      // Fall through to fail-closed error
    }

    throw new AppError({
      message: "Distributed session coordination service is unavailable.",
      statusCode: 503,
      code: "AUTH_INFRASTRUCTURE_UNAVAILABLE",
    });
  }

  private getReadyRedisOrNull() {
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
    const redis = this.requireReadyRedis();
    const key = `${LOCK_PREFIX}${hashedToken}`;
    try {
      const res = await redis.set(key, ownerId, "PX", ttlMs, "NX");
      return res === "OK";
    } catch (err) {
      throw new AppError({
        message: "Distributed session coordination service is unavailable.",
        statusCode: 503,
        code: "AUTH_INFRASTRUCTURE_UNAVAILABLE",
        cause: err,
      });
    }
  }

  async releaseLock(hashedToken: string, ownerId: string): Promise<void> {
    const redis = this.getReadyRedisOrNull();
    if (!redis) return;
    const key = `${LOCK_PREFIX}${hashedToken}`;
    const script =
      'if redis.call("get", KEYS[1]) == ARGV[1] then return redis.call("del", KEYS[1]) else return 0 end';
    try {
      await redis.eval(script, 1, key, ownerId);
    } catch (err) {
      logger.warn(
        { error: err instanceof Error ? err.message : String(err) },
        "Failed to release Redis refresh lock; lock will expire via TTL."
      );
    }
  }

  async setIdempotentResult(
    hashedToken: string,
    result: CachedRotationResult,
    ttlMs: number
  ): Promise<void> {
    const encrypted = encryptPayload(result);
    const key = `${RESULT_PREFIX}${hashedToken}`;
    const redis = this.requireReadyRedis();
    try {
      await redis.set(key, encrypted, "PX", ttlMs);
    } catch (err) {
      throw new AppError({
        message: "Distributed session coordination service is unavailable.",
        statusCode: 503,
        code: "AUTH_INFRASTRUCTURE_UNAVAILABLE",
        cause: err,
      });
    }
  }

  async getIdempotentResult(hashedToken: string): Promise<CachedRotationResult | null> {
    const key = `${RESULT_PREFIX}${hashedToken}`;
    const redis = this.requireReadyRedis();
    try {
      const encoded = await redis.get(key);
      return encoded ? decryptPayload(encoded) : null;
    } catch (err) {
      throw new AppError({
        message: "Distributed session coordination service is unavailable.",
        statusCode: 503,
        code: "AUTH_INFRASTRUCTURE_UNAVAILABLE",
        cause: err,
      });
    }
  }

  async deleteIdempotentResult(hashedToken: string): Promise<void> {
    const key = `${RESULT_PREFIX}${hashedToken}`;
    const redis = this.getReadyRedisOrNull();
    if (!redis) return;
    try {
      await redis.del(key);
    } catch (err) {
      logger.warn(
        { error: err instanceof Error ? err.message : String(err) },
        "Failed to delete expired idempotent rotation record from Redis."
      );
    }
  }
}

export const defaultRefreshCoordinator = new RedisRefreshCoordinator();

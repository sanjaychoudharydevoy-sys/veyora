import { describe, it, expect, beforeAll, afterAll } from "vitest";
import mongoose from "mongoose";
import Redis from "ioredis";
import { AuthService } from "../modules/auth/services/auth.service";
import { RedisRefreshCoordinator } from "../modules/auth/services/refresh-coordinator.service";
import { User } from "../modules/auth/models/user.model";
import { Session } from "../modules/auth/models/session.model";
import { tokenService } from "../modules/auth/services/token.service";

const runRealInfra = process.env["RUN_REAL_INFRA_TESTS"] === "true";

describe.skipIf(!runRealInfra)(
  "Real Infrastructure Integration — MongoDB Replica Set + Shared Redis Distributed Refresh",
  () => {
    let redisClient: Redis;

    beforeAll(async () => {
      const mongoUri = process.env["MONGODB_URI"] || "mongodb://127.0.0.1:27017/veyora_test";
      await mongoose.connect(mongoUri);
      redisClient = new Redis(process.env["REDIS_URL"] || "redis://127.0.0.1:6379");
    });

    afterAll(async () => {
      await redisClient?.quit();
      await mongoose.disconnect();
    });

    it("rotates refresh tokens across two AuthService instances with real MongoDB transaction and Redis lock", async () => {
      const coordinator = new RedisRefreshCoordinator();
      const instanceA = new AuthService(coordinator);
      const instanceB = new AuthService(coordinator);

      const user = await User.create({
        email: `real-infra-${Date.now()}@veyora.test`,
        passwordHash: "hashed",
        firstName: "Real",
        lastName: "Infra",
        role: "customer",
        permissions: [],
        isActive: true,
        isEmailVerified: true,
      });

      const familyId = `fam-${Date.now()}`;
      const session = await Session.create({
        userId: user._id,
        refreshTokenHash: "pending",
        familyId,
        isRevoked: false,
        expiresAt: new Date(Date.now() + 3600_000),
      });

      const tokens = tokenService.generateTokens(user, session._id.toString(), familyId);
      session.refreshTokenHash = tokenService.hashToken(tokens.refreshToken);
      await session.save();

      const [resA, resB] = await Promise.all([
        instanceA.refreshTokens(tokens.refreshToken),
        instanceB.refreshTokens(tokens.refreshToken),
      ]);

      expect(resA.tokens.refreshToken).toBe(resB.tokens.refreshToken);

      await Session.deleteMany({ familyId });
      await User.deleteOne({ _id: user._id });
    });
  }
);

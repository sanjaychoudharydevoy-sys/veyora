import crypto from "node:crypto";
import { env } from "../../../config/env";
import { Order } from "../models/order.model";
import { GuestOrderRecovery } from "../models/guest-order-recovery.model";
import { UnauthorizedError, logger } from "@veyora/utils";
import { emailService } from "../../email/email.service";

const RECOVERY_OTP_TTL_MS = 10 * 60 * 1000; // 10 minutes
const RECOVERY_TOKEN_TTL_MS = 15 * 60 * 1000; // 15 minutes
const MAX_OTP_ATTEMPTS = 5;

export interface GuestOrderRecoveryClaims {
  orderId: string;
  orderNumber: string;
  email: string;
  exp: number;
}

export class GuestOrderRecoveryService {
  private hashOtp(orderNumber: string, email: string, otp: string): string {
    return crypto
      .createHmac("sha256", env.COOKIE_SECRET)
      .update(`guest-order-otp:${orderNumber}:${email}:${otp}`)
      .digest("hex");
  }

  private signRecoveryPayload(payloadB64: string): string {
    return crypto
      .createHmac("sha256", env.COOKIE_SECRET)
      .update(`guest-order-token:${payloadB64}`)
      .digest("base64url");
  }

  public createRecoveryToken(claims: Omit<GuestOrderRecoveryClaims, "exp">): {
    token: string;
    expiresIn: number;
  } {
    const exp = Date.now() + RECOVERY_TOKEN_TTL_MS;
    const payload: GuestOrderRecoveryClaims = { ...claims, exp };
    const payloadB64 = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
    const sig = this.signRecoveryPayload(payloadB64);
    return {
      token: `${payloadB64}.${sig}`,
      expiresIn: Math.floor(RECOVERY_TOKEN_TTL_MS / 1000),
    };
  }

  public verifyRecoveryToken(token: string | undefined | null): GuestOrderRecoveryClaims | null {
    if (!token || typeof token !== "string") {
      return null;
    }

    const parts = token.trim().split(".");
    if (parts.length !== 2) {
      return null;
    }

    const [payloadB64, providedSig] = parts;
    if (!payloadB64 || !providedSig) {
      return null;
    }

    const expectedSig = this.signRecoveryPayload(payloadB64);
    const expectedBuf = Buffer.from(expectedSig, "utf8");
    const providedBuf = Buffer.from(providedSig, "utf8");

    if (expectedBuf.length !== providedBuf.length) {
      return null;
    }

    if (!crypto.timingSafeEqual(expectedBuf, providedBuf)) {
      return null;
    }

    try {
      const parsed = JSON.parse(
        Buffer.from(payloadB64, "base64url").toString("utf8")
      ) as GuestOrderRecoveryClaims;
      if (
        !parsed.orderId ||
        !parsed.orderNumber ||
        !parsed.email ||
        !Number.isSafeInteger(parsed.exp) ||
        parsed.exp <= Date.now()
      ) {
        return null;
      }
      return parsed;
    } catch {
      return null;
    }
  }

  /**
   * Request a 6-digit OTP for recovering a guest order.
   * Always returns a generic confirmation message to prevent order/email enumeration.
   */
  public async requestRecoveryOtp(
    orderNumber: string,
    email: string
  ): Promise<{ message: string; otp?: string }> {
    const cleanOrderNumber = orderNumber.trim().toUpperCase();
    const cleanEmail = email.trim().toLowerCase();

    const genericMessage =
      "If a matching guest order exists, a verification code has been sent to your email.";

    const order = await Order.findOne({
      orderNumber: cleanOrderNumber,
      customerEmail: cleanEmail,
      userId: null,
    });

    if (!order) {
      return { message: genericMessage };
    }

    const otp = String(crypto.randomInt(100000, 1000000));
    const otpHash = this.hashOtp(cleanOrderNumber, cleanEmail, otp);
    const expiresAt = new Date(Date.now() + RECOVERY_OTP_TTL_MS);

    await GuestOrderRecovery.findOneAndUpdate(
      { orderNumber: cleanOrderNumber, email: cleanEmail },
      {
        $set: {
          otpHash,
          attempts: 0,
          maxAttempts: MAX_OTP_ATTEMPTS,
          expiresAt,
        },
      },
      { upsert: true, new: true }
    );

    try {
      await emailService.enqueueEmail({
        type: "otp",
        recipient: cleanEmail,
        recipientName: order.customerName,
        data: {
          otp,
          expiresInMinutes: 10,
          orderNumber: cleanOrderNumber,
        },
        idempotencyKey: `order-recovery:${cleanOrderNumber}:${expiresAt.getTime()}`,
      });
    } catch (err) {
      logger.warn("ORDER_RECOVERY", "Failed to enqueue guest order recovery email", {
        orderNumber: cleanOrderNumber,
        error: err instanceof Error ? err.message : "Unknown error",
      });
    }

    return {
      message: genericMessage,
      ...(env.NODE_ENV === "test" && { otp }),
    };
  }

  /**
   * Verify OTP and issue a short-lived signed recovery token scoped to the single guest order.
   */
  public async verifyRecoveryOtp(
    orderNumber: string,
    email: string,
    otp: string
  ): Promise<{ recoveryToken: string; expiresIn: number; orderId: string; orderNumber: string }> {
    const cleanOrderNumber = orderNumber.trim().toUpperCase();
    const cleanEmail = email.trim().toLowerCase();
    const cleanOtp = otp.trim();

    const record = await GuestOrderRecovery.findOne({
      orderNumber: cleanOrderNumber,
      email: cleanEmail,
    });

    if (!record || record.expiresAt.getTime() <= Date.now()) {
      throw new UnauthorizedError(
        "Invalid or expired verification code.",
        undefined,
        "ORDER_RECOVERY_INVALID"
      );
    }

    if (record.attempts >= record.maxAttempts) {
      await GuestOrderRecovery.deleteOne({ _id: record._id });
      throw new UnauthorizedError(
        "Maximum verification attempts exceeded. Please request a new code.",
        undefined,
        "ORDER_RECOVERY_LOCKED"
      );
    }

    const expectedHash = this.hashOtp(cleanOrderNumber, cleanEmail, cleanOtp);
    const expectedBuf = Buffer.from(expectedHash, "utf8");
    const actualBuf = Buffer.from(record.otpHash, "utf8");

    if (
      expectedBuf.length !== actualBuf.length ||
      !crypto.timingSafeEqual(expectedBuf, actualBuf)
    ) {
      await GuestOrderRecovery.updateOne({ _id: record._id }, { $inc: { attempts: 1 } });
      throw new UnauthorizedError(
        "Invalid or expired verification code.",
        undefined,
        "ORDER_RECOVERY_INVALID"
      );
    }

    const order = await Order.findOne({
      orderNumber: cleanOrderNumber,
      customerEmail: cleanEmail,
      userId: null,
    });

    if (!order) {
      throw new UnauthorizedError(
        "Invalid or expired verification code.",
        undefined,
        "ORDER_RECOVERY_INVALID"
      );
    }

    // Single-use OTP: delete after successful verification
    await GuestOrderRecovery.deleteOne({ _id: record._id });

    const { token, expiresIn } = this.createRecoveryToken({
      orderId: order._id.toString(),
      orderNumber: order.orderNumber,
      email: cleanEmail,
    });

    return {
      recoveryToken: token,
      expiresIn,
      orderId: order._id.toString(),
      orderNumber: order.orderNumber,
    };
  }
}

export const guestOrderRecoveryService = new GuestOrderRecoveryService();

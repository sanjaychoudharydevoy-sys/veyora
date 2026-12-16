/* eslint-disable @typescript-eslint/no-explicit-any */
import mongoose, { Types } from "mongoose";
import { Payment } from "../models/payment.model";
import { PaymentAttempt } from "../models/payment-attempt.model";
import { WebhookEvent } from "../models/webhook-event.model";
import { Order } from "../../checkout/models/order.model";
import { PaymentProviderFactory } from "../providers/payment-provider.factory";
import {
  assertValidPaymentTransition,
  assertValidRefundTransition,
  isTerminalOrRefundedPaymentStatus,
} from "./payment-state-machine";
import { classifyProviderError } from "./payment-error-classifier";
import {
  PaymentProvider,
  PaymentOrderInitDto,
  VerifyPaymentPayload,
  PaymentVerificationResultDto,
  PaymentRefundDto,
  PaymentDetailsDto,
  RecoverableRefundIntentsResponseDto,
  ApiPaymentCode,
  ApiOrderCode,
} from "@veyora/types";
import {
  AppError,
  BadRequestError,
  ConflictError,
  NotFoundError,
  UnauthorizedError,
  logger,
} from "@veyora/utils";
import crypto from "node:crypto";
import { refundIdempotencyKeySchema } from "@veyora/validators";
import { env } from "../../../config/env";
import { notificationService } from "../../notification/services/notification.service";
import { couponService } from "../../coupon/services/coupon.service";
import { cartService } from "../../cart/services/cart.service";
import { CouponUsage } from "../../coupon/models/coupon-usage.model";
import { emailService } from "../../email/email.service";
import { eventPublisher } from "../../../infrastructure/events/event-publisher";
import { paymentAuditService } from "./payment-audit.service";

export class PaymentService {
  private static readonly WEBHOOK_LEASE_MS = 2 * 60 * 1000;

  private async runInPaymentTransaction<T>(
    operation: (session?: mongoose.ClientSession) => Promise<T>
  ): Promise<T> {
    const requiresTransaction = env.NODE_ENV === "production" || env.NODE_ENV === "staging";

    if (mongoose.connection.readyState === 1 && typeof mongoose.startSession === "function") {
      let mongoSession: mongoose.ClientSession | null = null;
      try {
        mongoSession = await mongoose.startSession();
        let result!: T;
        await mongoSession.withTransaction(async () => {
          result = await operation(mongoSession!);
        });
        return result;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (msg.includes("Transaction numbers are only allowed on a replica set")) {
          if (requiresTransaction) {
            throw new AppError({
              message: "MongoDB replica-set transactions are required for payment mutations.",
              statusCode: 503,
              code: "PAYMENT_TRANSACTION_UNAVAILABLE",
              cause: err,
            });
          }
          return operation(undefined);
        }
        throw err;
      } finally {
        if (mongoSession) {
          await mongoSession.endSession();
        }
      }
    }

    if (requiresTransaction) {
      throw new AppError({
        message: "Database connection unavailable for transactional payment mutation.",
        statusCode: 503,
        code: "PAYMENT_TRANSACTION_UNAVAILABLE",
      });
    }

    return operation(undefined);
  }
  /**
   * 1. INITIATE PAYMENT ORDER
   */
  public async initiatePayment(
    orderIdOrNumber: string,
    userId: string | undefined,
    guestId: string | undefined,
    provider: PaymentProvider = "razorpay",
    currency = "INR",
    idempotencyKey?: string
  ): Promise<PaymentOrderInitDto> {
    const isObjectId = mongoose.Types.ObjectId.isValid(orderIdOrNumber);
    const orderQuery: Record<string, any> = isObjectId
      ? {
          $or: [
            { _id: new Types.ObjectId(orderIdOrNumber) },
            { orderNumber: orderIdOrNumber.toUpperCase() },
          ],
        }
      : { orderNumber: orderIdOrNumber.toUpperCase() };

    const order = await Order.findOne(orderQuery);
    if (!order) {
      throw new NotFoundError(
        "Order not found with specified identifier.",
        undefined,
        ApiOrderCode.ORDER_NOT_FOUND
      );
    }

    // Access control
    if (order.userId) {
      if (!userId || order.userId.toString() !== userId) {
        throw new NotFoundError("Order not found.", undefined, ApiOrderCode.ORDER_NOT_FOUND);
      }
    } else if (order.guestId) {
      if (!guestId || order.guestId !== guestId) {
        throw new NotFoundError("Order not found.", undefined, ApiOrderCode.ORDER_NOT_FOUND);
      }
    } else {
      throw new NotFoundError("Order not found.", undefined, ApiOrderCode.ORDER_NOT_FOUND);
    }

    if (order.status === "cancelled" || order.status === "refunded") {
      throw new BadRequestError(
        `Cannot initiate payment for order in terminal status "${order.status}".`,
        undefined,
        ApiPaymentCode.PAYMENT_ORDER_CREATION_FAILED
      );
    }

    // Validate canonical server-side currency and payable amount
    const canonicalCurrency = (order.pricingSnapshot?.currency || "INR").toUpperCase();
    const requestedCurrency = currency.toUpperCase();
    if (requestedCurrency !== canonicalCurrency) {
      throw new BadRequestError(
        `Currency mismatch: order requires "${canonicalCurrency}", received "${requestedCurrency}".`,
        undefined,
        ApiPaymentCode.PAYMENT_CURRENCY_MISMATCH
      );
    }

    const amountSubunits = Math.round(order.total * 100);
    if (!Number.isFinite(amountSubunits) || amountSubunits <= 0) {
      throw new BadRequestError(
        "Order total must be greater than zero to initiate payment.",
        undefined,
        ApiPaymentCode.PAYMENT_AMOUNT_MISMATCH
      );
    }

    // Check if order already has a settled payment
    const existingSettledPayment = await Payment.findOne({
      orderId: order._id,
      status: { $in: ["successful", "partially_refunded", "refunded"] },
    });
    if (existingSettledPayment) {
      throw new ConflictError(
        "Order has already been settled and paid successfully.",
        undefined,
        ApiPaymentCode.PAYMENT_ALREADY_SETTLED
      );
    }

    if (mongoose.connection.readyState === 1 && order.couponCode) {
      const activeReservation = await CouponUsage.findOne({
        orderId: order._id,
        couponCode: order.couponCode,
        status: { $in: ["reserved", "applied"] },
      });
      if (!activeReservation) {
        throw new ConflictError(
          "Order coupon reservation is missing or expired. Please retry checkout.",
          undefined,
          "COUPON_RESERVATION_MISSING"
        );
      }
    }

    const providerInstance = PaymentProviderFactory.getProvider(provider);

    // Ensure a single canonical Payment record exists for this order before creating attempts
    let payment = await Payment.findOne({
      orderId: order._id,
      status: { $in: ["pending", "processing", "failed"] },
    });

    if (payment) {
      assertValidPaymentTransition(payment.status, "pending", { viaRetry: true });
    }

    // Idempotency: reuse matching PaymentAttempt by explicit idempotencyKey or active created attempt
    if (idempotencyKey) {
      const idempotentAttempt = await PaymentAttempt.findOne({
        orderId: order._id,
        idempotencyKey,
      });
      if (idempotentAttempt?.gatewayOrderId && payment) {
        return {
          orderId: order._id.toString(),
          orderNumber: order.orderNumber,
          paymentId: payment._id.toString(),
          attemptId: idempotentAttempt.attemptId,
          provider,
          gatewayOrderId: idempotentAttempt.gatewayOrderId,
          amount: order.total,
          amountSubunits,
          currency: canonicalCurrency,
          keyId: providerInstance.keyId,
          customer: {
            name: order.customerName,
            email: order.customerEmail,
            phone: order.shippingAddress.phone || undefined,
          },
        };
      }
    }

    const activeAttempt = await PaymentAttempt.findOne({
      orderId: order._id,
      status: { $in: ["created", "authorized", "unknown"] },
    }).sort({ attemptNumber: -1 });

    if (activeAttempt) {
      if (activeAttempt.status === "authorized" || activeAttempt.status === "unknown") {
        throw new ConflictError(
          "A payment attempt is already in progress or awaiting gateway verification.",
          undefined,
          ApiPaymentCode.PAYMENT_ALREADY_PROCESSED
        );
      }

      if (
        activeAttempt.status === "created" &&
        activeAttempt.gatewayOrderId &&
        activeAttempt.amountSubunits === amountSubunits &&
        activeAttempt.currency === canonicalCurrency &&
        activeAttempt.provider === provider &&
        payment
      ) {
        return {
          orderId: order._id.toString(),
          orderNumber: order.orderNumber,
          paymentId: payment._id.toString(),
          attemptId: activeAttempt.attemptId,
          provider,
          gatewayOrderId: activeAttempt.gatewayOrderId,
          amount: order.total,
          amountSubunits,
          currency: canonicalCurrency,
          keyId: providerInstance.keyId,
          customer: {
            name: order.customerName,
            email: order.customerEmail,
            phone: order.shippingAddress.phone || undefined,
          },
        };
      }

      if (activeAttempt.status === "created" && !activeAttempt.gatewayOrderId) {
        throw new ConflictError(
          "Payment order creation is already in progress for this order. Please wait.",
          undefined,
          ApiPaymentCode.PAYMENT_ALREADY_PROCESSED
        );
      }
    }

    if (!payment) {
      payment = new Payment({
        orderId: order._id,
        orderNumber: order.orderNumber,
        userId: order.userId || null,
        guestId: order.guestId || null,
        provider,
        gatewayOrderId: `pending_${order._id.toString()}`,
        amount: order.total,
        currency: canonicalCurrency,
        status: "pending",
        verificationStatus: "unverified",
        capturedAmount: 0,
        refundedAmount: 0,
        attemptCount: 0,
        refunds: [],
        metadata: {
          customerEmail: order.customerEmail,
          customerName: order.customerName,
        },
      });
      await payment.save();
    }

    const latestAttempt = await PaymentAttempt.findOne({ orderId: order._id }).sort({
      attemptNumber: -1,
    });
    const nextAttemptNumber = (latestAttempt?.attemptNumber ?? 0) + 1;
    const attemptId = `att_${crypto.randomBytes(8).toString("hex")}`;

    let reservedAttempt;
    try {
      reservedAttempt = await PaymentAttempt.create({
        attemptId,
        paymentId: payment._id,
        orderId: order._id,
        orderNumber: order.orderNumber,
        attemptNumber: nextAttemptNumber,
        provider,
        gatewayOrderId: null,
        amount: order.total,
        amountSubunits,
        currency: canonicalCurrency,
        status: "created",
        verificationStatus: "unverified",
        idempotencyKey: idempotencyKey || null,
      });
    } catch (err) {
      const mongoErr = err as { code?: number };
      if (mongoErr?.code === 11000) {
        throw new ConflictError(
          "Concurrent payment initiation detected for this order. Please refresh status.",
          undefined,
          ApiPaymentCode.PAYMENT_ALREADY_PROCESSED
        );
      }
      throw err;
    }

    let gatewayResult;
    try {
      gatewayResult = await providerInstance.createPaymentOrder({
        amountSubunits,
        currency: canonicalCurrency,
        receipt: order.orderNumber,
        notes: {
          orderId: order._id.toString(),
          orderNumber: order.orderNumber,
          attemptId,
          customerEmail: order.customerEmail,
        },
      });
    } catch (err) {
      reservedAttempt.status = "failed";
      reservedAttempt.failureCode = ApiPaymentCode.PAYMENT_ORDER_CREATION_FAILED;
      reservedAttempt.failureDescription =
        err instanceof Error ? err.message : "Gateway order creation failed";
      await reservedAttempt.save();
      throw err;
    }

    reservedAttempt.gatewayOrderId = gatewayResult.gatewayOrderId;
    await reservedAttempt.save();

    payment.attemptCount = nextAttemptNumber;
    payment.activeAttemptId = attemptId;
    payment.provider = provider;
    payment.gatewayOrderId = gatewayResult.gatewayOrderId;
    payment.amount = order.total;
    payment.currency = canonicalCurrency;
    payment.status = "pending";
    payment.verificationStatus = "unverified";
    payment.error = null;
    await payment.save();

    return {
      orderId: order._id.toString(),
      orderNumber: order.orderNumber,
      paymentId: payment._id.toString(),
      attemptId,
      provider,
      gatewayOrderId: gatewayResult.gatewayOrderId,
      amount: order.total,
      amountSubunits,
      currency: canonicalCurrency,
      keyId: providerInstance.keyId,
      customer: {
        name: order.customerName,
        email: order.customerEmail,
        phone: order.shippingAddress.phone || undefined,
      },
    };
  }

  /**
   * 2. SERVER-SIDE PAYMENT SIGNATURE VERIFICATION
   * NEVER trust client payment success claims without cryptographic verification!
   */
  public async verifyPayment(
    userId: string | undefined,
    guestId: string | undefined,
    payload: VerifyPaymentPayload
  ): Promise<PaymentVerificationResultDto> {
    const isObjectId = mongoose.Types.ObjectId.isValid(payload.orderId);
    const orderQuery: Record<string, any> = isObjectId
      ? {
          $or: [
            { _id: new Types.ObjectId(payload.orderId) },
            { orderNumber: payload.orderId.toUpperCase() },
          ],
        }
      : { orderNumber: payload.orderId.toUpperCase() };

    const order = await Order.findOne(orderQuery);
    if (!order) {
      throw new NotFoundError(
        "Order not found with specified identifier.",
        undefined,
        ApiOrderCode.ORDER_NOT_FOUND
      );
    }

    // Access control
    if (order.userId) {
      if (!userId || order.userId.toString() !== userId) {
        throw new NotFoundError("Order not found.", undefined, ApiOrderCode.ORDER_NOT_FOUND);
      }
    } else if (order.guestId) {
      if (!guestId || order.guestId !== guestId) {
        throw new NotFoundError("Order not found.", undefined, ApiOrderCode.ORDER_NOT_FOUND);
      }
    } else {
      throw new NotFoundError("Order not found.", undefined, ApiOrderCode.ORDER_NOT_FOUND);
    }

    if (order.status === "cancelled" || order.status === "refunded") {
      throw new ConflictError(
        `Cannot verify payment for order in terminal status "${order.status}".`,
        undefined,
        ApiPaymentCode.PAYMENT_ALREADY_PROCESSED
      );
    }

    const payment = await Payment.findOne({
      orderId: order._id,
      gatewayOrderId: payload.gatewayOrderId,
    });

    if (!payment) {
      throw new NotFoundError(
        "Payment record not found for this gateway order.",
        undefined,
        ApiPaymentCode.PAYMENT_NOT_FOUND
      );
    }

    // Idempotent short-circuit for already settled/verified payments
    if (
      payment.status === "successful" ||
      payment.status === "partially_refunded" ||
      payment.status === "refunded"
    ) {
      if (payment.gatewayPaymentId && payment.gatewayPaymentId !== payload.gatewayPaymentId) {
        throw new ConflictError(
          "Order is already settled with a different gateway payment ID.",
          undefined,
          ApiPaymentCode.PAYMENT_ALREADY_SETTLED
        );
      }

      return {
        success: true,
        orderId: order._id.toString(),
        orderNumber: order.orderNumber,
        paymentId: payment._id.toString(),
        gatewayPaymentId: payment.gatewayPaymentId || payload.gatewayPaymentId,
        status: payment.status,
        verifiedAt: payment.updatedAt?.toISOString() || new Date().toISOString(),
      };
    }

    // Server-side cryptographic signature check
    const providerInstance = PaymentProviderFactory.getProvider(payment.provider);
    const isValidSignature = providerInstance.verifyPaymentSignature({
      orderId: payload.gatewayOrderId,
      paymentId: payload.gatewayPaymentId,
      signature: payload.gatewaySignature,
    });

    if (!isValidSignature) {
      assertValidPaymentTransition(payment.status, "failed");
      payment.status = "failed";
      payment.verificationStatus = "failed";
      payment.error = {
        code: "INVALID_SIGNATURE",
        description: "Payment verification failed: cryptographic signature mismatch.",
        timestamp: new Date(),
      };
      await payment.save();

      await PaymentAttempt.updateOne(
        { orderId: order._id, gatewayOrderId: payload.gatewayOrderId },
        {
          $set: {
            status: "failed",
            verificationStatus: "failed",
            failureCode: "INVALID_SIGNATURE",
            failureDescription: "Cryptographic signature mismatch.",
          },
        }
      );

      logger.warn(
        "PAYMENT_SECURITY",
        "Potential payment tampering detected. Cryptographic signature check failed.",
        { orderId: order._id.toString(), gatewayOrderId: payload.gatewayOrderId }
      );

      paymentAuditService.recordVerification(false, {
        orderId: order._id.toString(),
        paymentId: payment._id.toString(),
        gatewayOrderId: payload.gatewayOrderId,
        gatewayPaymentId: payload.gatewayPaymentId,
        errorCode: "INVALID_SIGNATURE",
      });

      throw new BadRequestError(
        "Payment verification failed. Invalid gateway signature.",
        undefined,
        ApiPaymentCode.PAYMENT_SIGNATURE_INVALID
      );
    }

    // Authoritative provider fetch: signature proves callback authenticity, NOT capture!
    let gatewayPayment;
    try {
      gatewayPayment = await providerInstance.fetchPayment(payload.gatewayPaymentId);
    } catch (fetchErr) {
      const classified = classifyProviderError(fetchErr);
      if (classified.isAmbiguous) {
        // Network timeout / 5xx / rate limit does NOT prove payment failure.
        // Preserve the attempt and mark it as requiring reconciliation.
        assertValidPaymentTransition(payment.status, "processing");
        payment.status = "processing";
        payment.verificationStatus = "verification_required";
        payment.gatewayPaymentId = payload.gatewayPaymentId;
        payment.gatewaySignature = payload.gatewaySignature;
        await payment.save();

        await PaymentAttempt.updateOne(
          { orderId: order._id, gatewayOrderId: payload.gatewayOrderId },
          {
            $set: {
              status: "unknown",
              verificationStatus: "verification_required",
              gatewayPaymentId: payload.gatewayPaymentId,
              failureCode: classified.category,
              failureDescription:
                "Gateway confirmation timed out or unavailable; awaiting reconciliation.",
            },
          }
        );

        throw new AppError({
          message:
            "Payment received, but confirmation with Razorpay is temporarily delayed. Please check payment status shortly.",
          statusCode: 503,
          code: ApiPaymentCode.PAYMENT_STATUS_UNKNOWN,
          cause: fetchErr,
        });
      }
      throw fetchErr;
    }

    if (gatewayPayment.gatewayOrderId && gatewayPayment.gatewayOrderId !== payload.gatewayOrderId) {
      throw new BadRequestError(
        "Gateway payment does not belong to the expected Razorpay order.",
        undefined,
        ApiPaymentCode.PAYMENT_ORDER_MISMATCH
      );
    }

    const expectedCurrency = payment.currency.toUpperCase();
    if (gatewayPayment.currency.toUpperCase() !== expectedCurrency) {
      throw new BadRequestError(
        `Gateway currency mismatch: expected "${expectedCurrency}", got "${gatewayPayment.currency}".`,
        undefined,
        ApiPaymentCode.PAYMENT_CURRENCY_MISMATCH
      );
    }

    const expectedAmountSubunits = Math.round(payment.amount * 100);
    if (gatewayPayment.amountSubunits !== expectedAmountSubunits) {
      throw new BadRequestError(
        "Gateway payment amount does not match internal order amount.",
        undefined,
        ApiPaymentCode.PAYMENT_AMOUNT_MISMATCH
      );
    }

    if (gatewayPayment.status === "failed") {
      assertValidPaymentTransition(payment.status, "failed");
      payment.status = "failed";
      payment.verificationStatus = "failed";
      payment.gatewayPaymentId = payload.gatewayPaymentId;
      payment.error = {
        code: gatewayPayment.errorCode || "PAYMENT_FAILED",
        description: gatewayPayment.errorDescription || "Payment failed at Razorpay gateway.",
        timestamp: new Date(),
      };
      await payment.save();

      await PaymentAttempt.updateOne(
        { orderId: order._id, gatewayOrderId: payload.gatewayOrderId },
        {
          $set: {
            status: "failed",
            verificationStatus: "failed",
            gatewayPaymentId: payload.gatewayPaymentId,
            failureCode: gatewayPayment.errorCode || "PAYMENT_FAILED",
            failureDescription:
              gatewayPayment.errorDescription || "Payment failed at Razorpay gateway.",
          },
        }
      );

      throw new BadRequestError(
        "Payment failed at gateway.",
        undefined,
        ApiPaymentCode.PAYMENT_FAILED
      );
    }

    if (gatewayPayment.status === "authorized" && !gatewayPayment.captured) {
      assertValidPaymentTransition(payment.status, "processing");
      payment.status = "processing";
      payment.verificationStatus = "pending_verification";
      payment.gatewayPaymentId = payload.gatewayPaymentId;
      payment.gatewaySignature = payload.gatewaySignature;
      await payment.save();

      await PaymentAttempt.updateOne(
        { orderId: order._id, gatewayOrderId: payload.gatewayOrderId },
        {
          $set: {
            status: "authorized",
            verificationStatus: "pending_verification",
            gatewayPaymentId: payload.gatewayPaymentId,
          },
        }
      );

      throw new ConflictError(
        "Payment is authorized by Razorpay but not yet captured.",
        undefined,
        ApiPaymentCode.PAYMENT_NOT_CAPTURED
      );
    }

    if (!gatewayPayment.captured && gatewayPayment.status !== "captured") {
      payment.verificationStatus = "unknown";
      await payment.save();

      await PaymentAttempt.updateOne(
        { orderId: order._id, gatewayOrderId: payload.gatewayOrderId },
        {
          $set: {
            status: "unknown",
            verificationStatus: "unknown",
            gatewayPaymentId: payload.gatewayPaymentId,
          },
        }
      );

      throw new ConflictError(
        "Unable to confirm payment capture status with gateway yet.",
        undefined,
        ApiPaymentCode.PAYMENT_STATUS_UNKNOWN
      );
    }

    await this.runInPaymentTransaction(async (session) => {
      // Transition payment to successful only after confirmed capture
      assertValidPaymentTransition(payment.status, "successful", {
        viaAuthoritativeReconciliation: payment.status === "failed",
      });
      payment.status = "successful";
      payment.verificationStatus = "verified";
      payment.capturedAmount = payment.amount;
      payment.gatewayPaymentId = payload.gatewayPaymentId;
      payment.gatewaySignature = payload.gatewaySignature;
      payment.error = null;
      await payment.save({ session });

      await PaymentAttempt.updateOne(
        { orderId: order._id, gatewayOrderId: payload.gatewayOrderId },
        {
          $set: {
            status: "captured",
            verificationStatus: "verified",
            gatewayPaymentId: payload.gatewayPaymentId,
            failureCode: null,
            failureDescription: null,
          },
        },
        { session: session || undefined }
      );

      // Transition Order from pending -> confirmed if currently pending
      if (order.status === "pending") {
        order.status = "confirmed";
        order.statusHistory.push({
          fromStatus: "pending",
          toStatus: "confirmed",
          changedBy: userId || guestId || "system",
          role: "customer",
          reason: `Payment captured & verified via ${payment.provider.toUpperCase()} (${payload.gatewayPaymentId})`,
          timestamp: new Date(),
        });
        await order.save({ session });
      }

      if (order.couponCode) {
        await couponService.finalizeCouponRedemption(
          order.couponCode,
          order._id.toString(),
          session
        );
      }
    });

    // Clear server-side cart only after confirmed capture
    try {
      await cartService.clearCart(order.userId?.toString(), order.guestId || undefined);
    } catch {
      // Non-critical if cart already empty or unavailable
    }

    // Publish real-time notification & enqueue payment confirmation email
    try {
      if (order.userId) {
        await notificationService.createNotification({
          userId: order.userId.toString(),
          type: "payment",
          title: "Payment Confirmed",
          message: `Payment of ₹${payment.amount} for Order #${order.orderNumber} was successfully verified.`,
          actionUrl: `/orders/${order._id.toString()}`,
          idempotencyKey: `payment-verified:${payment._id.toString()}`,
        });
      }

      await emailService.sendPaymentConfirmation(
        payment._id.toString(),
        order.orderNumber,
        order.customerEmail,
        payment.amount,
        order.customerName
      );

      eventPublisher.publishPaymentUpdate({
        id: payment._id.toString(),
        orderId: order._id.toString(),
        status: payment.status,
        amount: payment.amount,
        userId: order.userId?.toString(),
      });
    } catch {
      // Non-critical background event
    }

    paymentAuditService.recordVerification(true, {
      orderId: order._id.toString(),
      paymentId: payment._id.toString(),
      gatewayOrderId: payment.gatewayOrderId,
      gatewayPaymentId: payload.gatewayPaymentId,
      status: payment.status,
    });
    paymentAuditService.recordPaymentOutcome("captured", {
      orderId: order._id.toString(),
      paymentId: payment._id.toString(),
      gatewayOrderId: payment.gatewayOrderId,
      gatewayPaymentId: payload.gatewayPaymentId,
    });

    return {
      success: true,
      orderId: order._id.toString(),
      orderNumber: order.orderNumber,
      paymentId: payment._id.toString(),
      gatewayPaymentId: payload.gatewayPaymentId,
      status: payment.status,
      verifiedAt: new Date().toISOString(),
    };
  }

  /**
   * 3. WEBHOOK EVENT HANDLER (IDEMPOTENT & SIGNATURE-VERIFIED)
   */
  public async handleWebhook(
    provider: PaymentProvider,
    rawBody: string,
    signature: string,
    eventPayload: Record<string, any>,
    providerEventId?: string
  ): Promise<{ success: boolean; message: string; duplicate?: boolean }> {
    const webhookStartedAt = Date.now();
    const providerInstance = PaymentProviderFactory.getProvider(provider);

    // 1. Verify Webhook Signature
    const isValidSignature = providerInstance.verifyWebhookSignature(rawBody, signature);
    if (!isValidSignature) {
      paymentAuditService.recordWebhookSignatureFailure({
        provider,
        eventId: providerEventId,
        eventType: eventPayload?.event,
      });
      throw new UnauthorizedError(
        "Invalid webhook signature.",
        undefined,
        ApiPaymentCode.PAYMENT_WEBHOOK_SIGNATURE_INVALID
      );
    }

    // 2. Extract Authoritative Event ID for Idempotency:
    // Prefer the provider's delivery event header (`x-razorpay-event-id`) or top-level `eventPayload.id`.
    // Never fall back to `payment.entity.id` or `order.entity.id`, as different event types for the
    // same payment (e.g. `payment.captured` vs `refund.processed`) share those entity IDs.
    const normalizedHeaderId = providerEventId?.trim();
    const normalizedBodyEventId =
      typeof eventPayload.id === "string" ? eventPayload.id.trim() : undefined;
    const eventId =
      (normalizedHeaderId && normalizedHeaderId.length > 0 ? normalizedHeaderId : undefined) ||
      (normalizedBodyEventId && normalizedBodyEventId.length > 0
        ? normalizedBodyEventId
        : undefined) ||
      `evt_${crypto.createHash("sha256").update(rawBody).digest("hex").slice(0, 24)}`;

    const eventType = eventPayload.event || "unknown";

    // 3. Atomic Idempotency, Processing Lease & Retry Claim:
    // - "processed" / "ignored": ACK as duplicate
    // - "processing" with active lease: reject concurrent duplicate worker with 409
    // - "failed" or expired "processing" lease: atomically claim via conditional findOneAndUpdate
    const now = new Date();
    const leaseExpiresAt = new Date(now.getTime() + PaymentService.WEBHOOK_LEASE_MS);

    const existingEvent = await WebhookEvent.findOne({ eventId });
    if (
      existingEvent &&
      (existingEvent.status === "processed" || existingEvent.status === "ignored")
    ) {
      paymentAuditService.recordWebhookDuplicate({ eventId, eventType, provider });
      return { success: true, message: "Webhook already processed.", duplicate: true };
    }

    let webhookDoc: any = await WebhookEvent.findOneAndUpdate(
      {
        eventId,
        $or: [
          { status: "failed" },
          { status: "processing", leaseExpiresAt: { $lte: now } },
          { status: "processing", leaseExpiresAt: null },
        ],
      },
      {
        $set: {
          status: "processing",
          error: null,
          payload: eventPayload,
          processingAt: now,
          leaseExpiresAt,
        },
        $inc: { attemptCount: 1 },
      },
      { new: true }
    );

    if (!webhookDoc) {
      if (existingEvent) {
        throw new ConflictError(
          "Webhook event is currently being processed.",
          undefined,
          "WEBHOOK_IN_PROGRESS"
        );
      }

      try {
        webhookDoc = new WebhookEvent({
          eventId,
          provider,
          eventType,
          payload: eventPayload,
          status: "processing",
          processingAt: now,
          leaseExpiresAt,
          attemptCount: 1,
          processedAt: now,
        });
        await webhookDoc.save();
      } catch (createErr: any) {
        if (createErr?.code === 11000) {
          const raced = await WebhookEvent.findOne({ eventId });
          if (raced && (raced.status === "processed" || raced.status === "ignored")) {
            return { success: true, message: "Webhook already processed.", duplicate: true };
          }
          throw new ConflictError(
            "Webhook event is currently being processed.",
            undefined,
            "WEBHOOK_IN_PROGRESS"
          );
        }
        throw createErr;
      }
    }

    // 5. Handle Provider Events inside transaction; keep external notifications outside transaction
    let confirmationEmailPayload: {
      paymentId: string;
      orderNumber: string;
      customerEmail: string;
      amount: number;
      customerName: string;
    } | null = null;

    let cartClearTarget: { userId?: string; guestId?: string } | null = null;
    let socketPaymentPayload: {
      id: string;
      orderId: string;
      status: string;
      amount: number;
      userId?: string | null;
      eventType: string;
    } | null = null;

    try {
      await this.runInPaymentTransaction(async (session) => {
        if (eventType === "order.paid" || eventType === "payment.captured") {
          const paymentEntity = eventPayload.payload?.payment?.entity;
          const orderEntity = eventPayload.payload?.order?.entity;
          const gatewayOrderId = paymentEntity?.order_id || orderEntity?.id;
          const gatewayPaymentId = paymentEntity?.id;
          const entityAmountSubunits =
            paymentEntity?.amount !== undefined
              ? Number(paymentEntity.amount)
              : orderEntity?.amount !== undefined
                ? Number(orderEntity.amount)
                : undefined;
          const entityCurrency = (
            paymentEntity?.currency ||
            orderEntity?.currency ||
            ""
          ).toUpperCase();

          if (gatewayOrderId) {
            const matchedAttempt = await PaymentAttempt.findOne({ gatewayOrderId }).session(
              session || null
            );
            const payment =
              (await Payment.findOne({ gatewayOrderId }).session(session || null)) ||
              (matchedAttempt
                ? await Payment.findById(matchedAttempt.paymentId).session(session || null)
                : null);

            if (payment) {
              const expectedSubunits = Math.round(payment.amount * 100);
              if (
                typeof entityAmountSubunits === "number" &&
                Number.isFinite(entityAmountSubunits) &&
                entityAmountSubunits !== expectedSubunits
              ) {
                throw new ConflictError(
                  `Webhook amount mismatch: expected ${expectedSubunits}, got ${entityAmountSubunits}.`,
                  undefined,
                  ApiPaymentCode.PAYMENT_AMOUNT_MISMATCH
                );
              }
              if (entityCurrency && entityCurrency !== payment.currency.toUpperCase()) {
                throw new ConflictError(
                  `Webhook currency mismatch: expected ${payment.currency}, got ${entityCurrency}.`,
                  undefined,
                  ApiPaymentCode.PAYMENT_CURRENCY_MISMATCH
                );
              }

              const isDuplicateCapture =
                Boolean(gatewayPaymentId) &&
                Boolean(payment.gatewayPaymentId) &&
                payment.gatewayPaymentId !== gatewayPaymentId &&
                (payment.status === "successful" ||
                  isTerminalOrRefundedPaymentStatus(payment.status));

              if (isDuplicateCapture) {
                logger.error(
                  "DUPLICATE_CAPTURE_DETECTED",
                  "Multiple Razorpay payments captured for the same internal order; manual/auto refund required.",
                  {
                    orderId: payment.orderId.toString(),
                    paymentId: payment._id.toString(),
                    existingGatewayPaymentId: payment.gatewayPaymentId,
                    duplicateGatewayPaymentId: gatewayPaymentId,
                    gatewayOrderId,
                  }
                );

                await PaymentAttempt.updateOne(
                  { orderId: payment.orderId, gatewayOrderId },
                  {
                    $set: {
                      status: "captured",
                      verificationStatus: "verified",
                      gatewayPaymentId,
                      duplicateCaptureDetected: true,
                    },
                  },
                  { session: session || undefined }
                );
              } else {
                if (!isTerminalOrRefundedPaymentStatus(payment.status)) {
                  assertValidPaymentTransition(payment.status, "successful", {
                    viaAuthoritativeReconciliation: true,
                  });
                  payment.status = "successful";
                  payment.verificationStatus = "verified";
                  payment.capturedAmount = payment.amount;
                  if (gatewayPaymentId) payment.gatewayPaymentId = gatewayPaymentId;
                  await payment.save({ session });
                }

                await PaymentAttempt.updateOne(
                  { orderId: payment.orderId, gatewayOrderId },
                  {
                    $set: {
                      status: "captured",
                      verificationStatus: "verified",
                      ...(gatewayPaymentId ? { gatewayPaymentId } : {}),
                      failureCode: null,
                      failureDescription: null,
                    },
                  },
                  { session: session || undefined }
                );
              }

              const order = await Order.findById(payment.orderId).session(session || null);
              if (order && order.status === "pending") {
                order.status = "confirmed";
                order.statusHistory.push({
                  fromStatus: "pending",
                  toStatus: "confirmed",
                  changedBy: "webhook",
                  role: "system",
                  reason: `Payment confirmed via webhook (${eventType})`,
                  timestamp: new Date(),
                });
                await order.save({ session });
              }

              if (order && order.couponCode && order.status === "confirmed") {
                await couponService.finalizeCouponRedemption(
                  order.couponCode,
                  order._id.toString(),
                  session
                );
              }

              if (order) {
                cartClearTarget = {
                  userId: order.userId?.toString(),
                  guestId: order.guestId || undefined,
                };
                confirmationEmailPayload = {
                  paymentId: payment._id.toString(),
                  orderNumber: order.orderNumber,
                  customerEmail: order.customerEmail,
                  amount: payment.amount,
                  customerName: order.customerName,
                };
                socketPaymentPayload = {
                  id: payment._id.toString(),
                  orderId: order._id.toString(),
                  status: payment.status,
                  amount: payment.amount,
                  userId: order.userId?.toString() || payment.userId?.toString() || null,
                  eventType,
                };
              }
            }
          }
        } else if (eventType === "payment.authorized") {
          const paymentEntity = eventPayload.payload?.payment?.entity;
          const gatewayOrderId = paymentEntity?.order_id;
          const gatewayPaymentId = paymentEntity?.id;
          if (gatewayOrderId) {
            const payment = await Payment.findOne({ gatewayOrderId }).session(session || null);
            if (payment && (payment.status === "pending" || payment.status === "processing")) {
              assertValidPaymentTransition(payment.status, "processing");
              payment.status = "processing";
              payment.verificationStatus = "pending_verification";
              if (gatewayPaymentId) payment.gatewayPaymentId = gatewayPaymentId;
              await payment.save({ session });

              await PaymentAttempt.updateOne(
                { orderId: payment.orderId, gatewayOrderId },
                {
                  $set: {
                    status: "authorized",
                    verificationStatus: "pending_verification",
                    ...(gatewayPaymentId ? { gatewayPaymentId } : {}),
                  },
                },
                { session: session || undefined }
              );
              socketPaymentPayload = {
                id: payment._id.toString(),
                orderId: payment.orderId.toString(),
                status: payment.status,
                amount: payment.amount,
                userId: payment.userId?.toString() || null,
                eventType,
              };
            }
          }
        } else if (eventType === "payment.failed") {
          const paymentEntity = eventPayload.payload?.payment?.entity;
          const gatewayOrderId = paymentEntity?.order_id;
          const gatewayPaymentId = paymentEntity?.id;
          if (gatewayOrderId) {
            const payment = await Payment.findOne({ gatewayOrderId }).session(session || null);
            if (payment && (payment.status === "pending" || payment.status === "processing")) {
              assertValidPaymentTransition(payment.status, "failed");
              payment.status = "failed";
              payment.verificationStatus = "failed";
              if (gatewayPaymentId) payment.gatewayPaymentId = gatewayPaymentId;
              payment.error = {
                code: paymentEntity?.error_code || "PAYMENT_FAILED",
                description:
                  paymentEntity?.error_description || "Payment failed via gateway webhook.",
                timestamp: new Date(),
              };
              await payment.save({ session });

              await PaymentAttempt.updateOne(
                { orderId: payment.orderId, gatewayOrderId },
                {
                  $set: {
                    status: "failed",
                    verificationStatus: "failed",
                    ...(gatewayPaymentId ? { gatewayPaymentId } : {}),
                    failureCode: paymentEntity?.error_code || "PAYMENT_FAILED",
                    failureDescription:
                      paymentEntity?.error_description || "Payment failed via gateway webhook.",
                  },
                },
                { session: session || undefined }
              );

              const order = await Order.findById(payment.orderId).session(session || null);
              socketPaymentPayload = {
                id: payment._id.toString(),
                orderId: payment.orderId.toString(),
                status: payment.status,
                amount: payment.amount,
                userId: order?.userId?.toString() || payment.userId?.toString() || null,
                eventType,
              };
              if (order && order.status === "pending" && order.couponCode) {
                await couponService.releaseCouponReservation(
                  order.couponCode,
                  {
                    orderId: order._id.toString(),
                    customerEmail: order.customerEmail,
                    reason: "payment_failed",
                  },
                  session
                );
              }
            }
          }
        } else if (eventType === "refund.created") {
          const refundEntity = eventPayload.payload?.refund?.entity;
          const gatewayPaymentId = refundEntity?.payment_id;
          if (gatewayPaymentId) {
            const payment = await Payment.findOne({ gatewayPaymentId }).session(session || null);
            if (payment) {
              const noteRefundId =
                typeof refundEntity.notes?.refundId === "string"
                  ? refundEntity.notes.refundId
                  : undefined;
              const receiptRefundId =
                typeof refundEntity.receipt === "string" ? refundEntity.receipt : undefined;
              const existingRefund =
                payment.refunds.find((r) => r.gatewayRefundId === refundEntity.id) ||
                (noteRefundId
                  ? payment.refunds.find((r) => r.refundId === noteRefundId)
                  : undefined) ||
                (receiptRefundId
                  ? payment.refunds.find((r) => r.refundId === receiptRefundId)
                  : undefined);
              if (existingRefund && existingRefund.status !== "processed") {
                assertValidRefundTransition(existingRefund.status, "pending");
                existingRefund.gatewayRefundId = refundEntity.id;
                existingRefund.status = "pending";
                await payment.save({ session });
              }
            }
          }
        } else if (eventType === "refund.failed") {
          const refundEntity = eventPayload.payload?.refund?.entity;
          const gatewayPaymentId = refundEntity?.payment_id;
          if (gatewayPaymentId) {
            const payment = await Payment.findOne({ gatewayPaymentId }).session(session || null);
            if (payment) {
              const noteRefundId =
                typeof refundEntity.notes?.refundId === "string"
                  ? refundEntity.notes.refundId
                  : undefined;
              const receiptRefundId =
                typeof refundEntity.receipt === "string" ? refundEntity.receipt : undefined;
              const existingRefund =
                payment.refunds.find((r) => r.gatewayRefundId === refundEntity.id) ||
                (noteRefundId
                  ? payment.refunds.find((r) => r.refundId === noteRefundId)
                  : undefined) ||
                (receiptRefundId
                  ? payment.refunds.find((r) => r.refundId === receiptRefundId)
                  : undefined);
              if (existingRefund && existingRefund.status !== "failed") {
                assertValidRefundTransition(existingRefund.status, "failed");
                existingRefund.gatewayRefundId = refundEntity.id;
                existingRefund.status = "failed";
                existingRefund.error =
                  refundEntity.error_description || "Refund failed via gateway webhook.";

                const processedTotal = payment.refunds
                  .filter((r) => r.status === "processed")
                  .reduce((sum, r) => sum + r.amount, 0);
                const committedTotal = payment.refunds
                  .filter((r) => r.status === "processed" || r.status === "pending")
                  .reduce((sum, r) => sum + r.amount, 0);

                payment.refundedAmount = processedTotal;
                await payment.save({ session });

                const order = await Order.findById(payment.orderId).session(session || null);
                if (order && order.status === "refund_pending" && committedTotal < order.total) {
                  order.status = "confirmed";
                  order.statusHistory.push({
                    fromStatus: "refund_pending",
                    toStatus: "confirmed",
                    changedBy: "webhook",
                    role: "system",
                    reason: `Refund (${refundEntity.id}) failed at gateway; reverted refund_pending.`,
                    timestamp: new Date(),
                  });
                  await order.save({ session });
                }
              }
            }
          }
        } else if (eventType === "refund.processed") {
          const refundEntity = eventPayload.payload?.refund?.entity;
          const gatewayPaymentId = refundEntity?.payment_id;
          if (gatewayPaymentId) {
            const payment = await Payment.findOne({ gatewayPaymentId }).session(session || null);
            if (payment) {
              const refundAmount = Number(refundEntity.amount) / 100;
              const noteRefundId =
                typeof refundEntity.notes?.refundId === "string"
                  ? refundEntity.notes.refundId
                  : undefined;
              const receiptRefundId =
                typeof refundEntity.receipt === "string" ? refundEntity.receipt : undefined;

              const existingRefund =
                payment.refunds.find((r) => r.gatewayRefundId === refundEntity.id) ||
                (noteRefundId
                  ? payment.refunds.find((r) => r.refundId === noteRefundId)
                  : undefined) ||
                (receiptRefundId
                  ? payment.refunds.find((r) => r.refundId === receiptRefundId)
                  : undefined);

              if (!existingRefund) {
                const unlinkedIntents = payment.refunds.filter(
                  (r) => (r.status === "intent" || r.status === "ambiguous") && !r.gatewayRefundId
                );
                if (unlinkedIntents.length > 0) {
                  logger.error(
                    "REFUND_RECONCILIATION_AMBIGUOUS",
                    "Webhook refund lacks stable refundId/receipt/gatewayRefundId while unlinked refund intents exist.",
                    {
                      paymentId: payment._id.toString(),
                      orderId: payment.orderId.toString(),
                      gatewayRefundId: refundEntity.id,
                      refundAmount,
                      unlinkedIntentIds: unlinkedIntents.map((r) => r.refundId),
                    }
                  );
                  throw new ConflictError(
                    "Webhook refund cannot be unambiguously matched to an existing refund intent.",
                    undefined,
                    "REFUND_RECONCILIATION_AMBIGUOUS"
                  );
                }
              }

              if (existingRefund) {
                assertValidRefundTransition(existingRefund.status, "processed");
                existingRefund.gatewayRefundId = refundEntity.id;
                existingRefund.status = "processed";
                existingRefund.error = null;
                if (!existingRefund.reason && refundEntity.notes?.reason) {
                  existingRefund.reason = refundEntity.notes.reason;
                }
              } else {
                payment.refunds.push({
                  refundId:
                    noteRefundId ||
                    receiptRefundId ||
                    `ref_${crypto.randomBytes(6).toString("hex")}`,
                  gatewayRefundId: refundEntity.id,
                  idempotencyKey: null,
                  amount: refundAmount,
                  reason: refundEntity.notes?.reason || "Webhook refund processed",
                  status: "processed",
                  createdAt: new Date(),
                });
              }

              const processedTotal = payment.refunds
                .filter((r) => r.status === "processed")
                .reduce((sum, r) => sum + r.amount, 0);
              const committedTotal = payment.refunds
                .filter((r) => r.status === "processed" || r.status === "pending")
                .reduce((sum, r) => sum + r.amount, 0);

              const nextPaymentStatus =
                processedTotal >= payment.amount ? "refunded" : "partially_refunded";
              assertValidPaymentTransition(payment.status, nextPaymentStatus);
              payment.refundedAmount = processedTotal;
              payment.status = nextPaymentStatus;
              await payment.save({ session });

              const order = await Order.findById(payment.orderId).session(session || null);
              socketPaymentPayload = {
                id: payment._id.toString(),
                orderId: payment.orderId.toString(),
                status: payment.status,
                amount: payment.amount,
                userId: order?.userId?.toString() || payment.userId?.toString() || null,
                eventType,
              };
              if (order) {
                const previousOrderStatus = order.status;
                const canTransitionRefund =
                  previousOrderStatus !== "cancelled" && previousOrderStatus !== "refunded";
                const nextOrderStatus = !canTransitionRefund
                  ? previousOrderStatus
                  : processedTotal >= order.total
                    ? "refunded"
                    : committedTotal >= order.total
                      ? "refund_pending"
                      : previousOrderStatus;
                if (nextOrderStatus !== previousOrderStatus) {
                  order.status = nextOrderStatus;
                  order.statusHistory.push({
                    fromStatus: previousOrderStatus,
                    toStatus: nextOrderStatus,
                    changedBy: "webhook",
                    role: "system",
                    reason: `Refund of ₹${refundAmount} confirmed via gateway webhook.`,
                    timestamp: new Date(),
                  });
                  await order.save({ session });
                }

                if (order.couponCode && nextOrderStatus === "refunded") {
                  await couponService.releaseCouponReservation(
                    order.couponCode,
                    {
                      orderId: order._id.toString(),
                      customerEmail: order.customerEmail,
                      reason: "cancelled",
                    },
                    session
                  );
                }
              }
            }
          }
        }
      });

      const completedAt = new Date();
      await WebhookEvent.findOneAndUpdate(
        { _id: webhookDoc._id, status: "processing" },
        {
          $set: {
            status: "processed",
            error: null,
            processedAt: completedAt,
            leaseExpiresAt: null,
          },
        },
        { new: true }
      );

      if (cartClearTarget) {
        const target = cartClearTarget as { userId?: string; guestId?: string };
        try {
          await cartService.clearCart(target.userId, target.guestId);
        } catch {
          // Non-critical if cart already cleared
        }
      }
    } catch (err: any) {
      const failedAt = new Date();
      const errMessage = err?.message || "Failed processing webhook event.";
      await WebhookEvent.findOneAndUpdate(
        { _id: webhookDoc._id, status: "processing" },
        {
          $set: {
            status: "failed",
            error: errMessage,
            lastErrorAt: failedAt,
            processingAt: null,
            leaseExpiresAt: null,
          },
        }
      ).catch(() => undefined);

      paymentAuditService.recordWebhookFailed({
        eventId,
        eventType,
        provider,
        errorCode: err?.code || "WEBHOOK_PROCESSING_FAILED",
      });

      if (err instanceof AppError) {
        throw err;
      }

      throw new AppError({
        message: "Webhook processing failed; please retry.",
        statusCode: 500,
        code: "WEBHOOK_PROCESSING_FAILED",
        cause: err,
      });
    }

    if (confirmationEmailPayload) {
      const emailPayload = confirmationEmailPayload as {
        paymentId: string;
        orderNumber: string;
        customerEmail: string;
        amount: number;
        customerName: string;
      };
      void emailService
        .sendPaymentConfirmation(
          emailPayload.paymentId,
          emailPayload.orderNumber,
          emailPayload.customerEmail,
          emailPayload.amount,
          emailPayload.customerName
        )
        .catch(() => {});
    }

    if (socketPaymentPayload) {
      const payload = socketPaymentPayload as {
        id: string;
        orderId: string;
        status: string;
        amount: number;
        userId?: string | null;
        eventType: string;
      };
      try {
        eventPublisher.publishPaymentUpdate(
          {
            id: payload.id,
            orderId: payload.orderId,
            status: payload.status,
            amount: payload.amount,
            userId: payload.userId,
          },
          payload.eventType
        );
      } catch {
        // Non-critical socket emission
      }
    }

    paymentAuditService.recordWebhookProcessed(Date.now() - webhookStartedAt, {
      eventId,
      eventType,
      provider,
      orderId: socketPaymentPayload
        ? (socketPaymentPayload as { orderId: string }).orderId
        : undefined,
      paymentId: socketPaymentPayload ? (socketPaymentPayload as { id: string }).id : undefined,
    });

    return { success: true, message: "Webhook processed successfully." };
  }

  /**
   * 4. RETRY PAYMENT
   * Reconciles prior active/unknown attempts with Razorpay before superseding and creating a new attempt.
   */
  public async retryPayment(
    orderIdOrNumber: string,
    userId: string | undefined,
    guestId: string | undefined
  ): Promise<PaymentOrderInitDto> {
    const isObjectId = mongoose.Types.ObjectId.isValid(orderIdOrNumber);
    const orderQuery: Record<string, any> = isObjectId
      ? {
          $or: [
            { _id: new Types.ObjectId(orderIdOrNumber) },
            { orderNumber: orderIdOrNumber.toUpperCase() },
          ],
        }
      : { orderNumber: orderIdOrNumber.toUpperCase() };

    const order = await Order.findOne(orderQuery);
    if (!order) {
      throw new NotFoundError(
        "Order not found with specified identifier.",
        undefined,
        ApiOrderCode.ORDER_NOT_FOUND
      );
    }

    if (order.userId) {
      if (!userId || order.userId.toString() !== userId) {
        throw new NotFoundError("Order not found.", undefined, ApiOrderCode.ORDER_NOT_FOUND);
      }
    } else if (order.guestId) {
      if (!guestId || order.guestId !== guestId) {
        throw new NotFoundError("Order not found.", undefined, ApiOrderCode.ORDER_NOT_FOUND);
      }
    } else {
      throw new NotFoundError("Order not found.", undefined, ApiOrderCode.ORDER_NOT_FOUND);
    }

    if (order.status === "cancelled" || order.status === "refunded") {
      throw new BadRequestError(
        `Cannot retry payment for order in terminal status "${order.status}".`,
        undefined,
        ApiPaymentCode.PAYMENT_ORDER_CREATION_FAILED
      );
    }

    const existingSettled = await Payment.findOne({
      orderId: order._id,
      status: { $in: ["successful", "partially_refunded", "refunded"] },
    });
    if (existingSettled) {
      throw new ConflictError(
        "Order has already been settled and paid successfully.",
        undefined,
        ApiPaymentCode.PAYMENT_ALREADY_SETTLED
      );
    }

    const payment = await Payment.findOne({
      orderId: order._id,
      status: { $in: ["pending", "processing", "failed"] },
    });

    const providerInstance = PaymentProviderFactory.getProvider(payment?.provider || "razorpay");

    // Reconcile any active/uncertain prior attempt before creating a new Razorpay order
    const priorAttempt = await PaymentAttempt.findOne({
      orderId: order._id,
      status: { $in: ["created", "authorized", "unknown"] },
    }).sort({ attemptNumber: -1 });

    if (priorAttempt && priorAttempt.gatewayOrderId) {
      let gatewayPayments;
      try {
        gatewayPayments = await providerInstance.fetchOrderPayments(priorAttempt.gatewayOrderId);
      } catch (err) {
        throw new AppError({
          message:
            "Unable to verify previous payment attempt with Razorpay. Please wait a moment before retrying.",
          statusCode: 503,
          code: ApiPaymentCode.PAYMENT_STATUS_UNKNOWN,
          cause: err,
        });
      }

      const capturedGw = gatewayPayments.find((p) => p.captured || p.status === "captured");
      if (capturedGw && payment) {
        await this.runInPaymentTransaction(async (session) => {
          assertValidPaymentTransition(payment.status, "successful", {
            viaAuthoritativeReconciliation: true,
          });
          payment.status = "successful";
          payment.verificationStatus = "verified";
          payment.capturedAmount = payment.amount;
          payment.gatewayPaymentId = capturedGw.gatewayPaymentId;
          await payment.save({ session });

          await PaymentAttempt.updateOne(
            { _id: priorAttempt._id },
            {
              $set: {
                status: "captured",
                verificationStatus: "verified",
                gatewayPaymentId: capturedGw.gatewayPaymentId,
              },
            },
            { session: session || undefined }
          );

          if (order.status === "pending") {
            order.status = "confirmed";
            order.statusHistory.push({
              fromStatus: "pending",
              toStatus: "confirmed",
              changedBy: userId || guestId || "system",
              role: "customer",
              reason: `Captured prior payment (${capturedGw.gatewayPaymentId}) reconciled on retry`,
              timestamp: new Date(),
            });
            await order.save({ session });
          }

          if (order.couponCode) {
            await couponService.finalizeCouponRedemption(
              order.couponCode,
              order._id.toString(),
              session
            );
          }
        });

        try {
          await cartService.clearCart(order.userId?.toString(), order.guestId || undefined);
        } catch {
          // Non-critical
        }

        throw new ConflictError(
          "Your previous payment was already captured and your order is confirmed.",
          undefined,
          ApiPaymentCode.PAYMENT_ALREADY_SETTLED
        );
      }

      const authorizedGw = gatewayPayments.find((p) => p.status === "authorized" && !p.captured);
      if (authorizedGw) {
        if (payment) {
          assertValidPaymentTransition(payment.status, "processing");
          payment.status = "processing";
          payment.verificationStatus = "pending_verification";
          payment.gatewayPaymentId = authorizedGw.gatewayPaymentId;
          await payment.save();
        }
        await PaymentAttempt.updateOne(
          { _id: priorAttempt._id },
          {
            $set: {
              status: "authorized",
              verificationStatus: "pending_verification",
              gatewayPaymentId: authorizedGw.gatewayPaymentId,
            },
          }
        );

        throw new ConflictError(
          "A previous payment attempt is authorized and awaiting confirmation. Please check status instead of retrying.",
          undefined,
          ApiPaymentCode.PAYMENT_NOT_CAPTURED
        );
      }

      // Safe to supersede prior unpaid attempt; never mark it "failed" just because retry was clicked
      await PaymentAttempt.updateOne(
        { _id: priorAttempt._id },
        {
          $set: {
            status: "superseded",
          },
        }
      );

      if (payment && payment.status === "processing") {
        payment.status = "failed";
        await payment.save();
      }
    }

    const result = await this.initiatePayment(
      orderIdOrNumber,
      userId,
      guestId,
      payment?.provider || "razorpay",
      order.pricingSnapshot?.currency || "INR"
    );

    if (priorAttempt && result.attemptId) {
      await PaymentAttempt.updateOne(
        { _id: priorAttempt._id },
        { $set: { supersededByAttemptId: result.attemptId } }
      );
    }

    return result;
  }

  /**
   * 5. INITIATE REFUND (ADMIN OR RETURN — Durable Intent, Gateway Idempotency & Reconciliation)
   */
  public async initiateRefund(
    orderIdOrNumber: string,
    amount: number | undefined,
    reason: string | undefined,
    adminUser: { id: string; email?: string },
    idempotencyKey: string
  ): Promise<PaymentRefundDto> {
    const parsedKey = refundIdempotencyKeySchema.safeParse(idempotencyKey);
    if (!parsedKey.success) {
      throw new BadRequestError(
        "A valid refund idempotency key (minimum 10 characters: letters, numbers, hyphens, underscores) is required.",
        undefined,
        "REFUND_IDEMPOTENCY_KEY_INVALID"
      );
    }
    const cleanIdempotencyKey = parsedKey.data;

    const isObjectId = mongoose.Types.ObjectId.isValid(orderIdOrNumber);
    const orderQuery: Record<string, any> = isObjectId
      ? {
          $or: [
            { _id: new Types.ObjectId(orderIdOrNumber) },
            { orderNumber: orderIdOrNumber.toUpperCase() },
          ],
        }
      : { orderNumber: orderIdOrNumber.toUpperCase() };

    // Phase 1: Durable local refund intent inside MongoDB transaction (NO external gateway call)
    const intentState = await this.runInPaymentTransaction(async (session) => {
      const order = await Order.findOne(orderQuery).session(session || null);
      if (!order) {
        throw new NotFoundError(
          "Order not found with specified identifier.",
          undefined,
          ApiOrderCode.ORDER_NOT_FOUND
        );
      }

      const conflictingPayment = await Payment.findOne({
        "refunds.idempotencyKey": cleanIdempotencyKey,
        orderId: { $ne: order._id },
      }).session(session || null);
      if (conflictingPayment) {
        throw new ConflictError(
          "Refund idempotency key has already been used for another order.",
          undefined,
          "REFUND_IDEMPOTENCY_CONFLICT"
        );
      }

      const payment = await Payment.findOne({
        orderId: order._id,
        status: { $in: ["successful", "partially_refunded", "refunded"] },
      }).session(session || null);

      if (!payment) {
        throw new BadRequestError(
          "No successful payment found to refund for this order.",
          undefined,
          ApiPaymentCode.PAYMENT_NOT_FOUND
        );
      }

      if (!payment.gatewayPaymentId) {
        throw new BadRequestError(
          "Payment does not have a valid gateway payment identifier.",
          undefined,
          ApiPaymentCode.REFUND_CREATION_FAILED
        );
      }

      const normalizedReason = (reason || "Administrator initiated refund").trim();

      const existingIntent = payment.refunds.find((r) => r.idempotencyKey === cleanIdempotencyKey);
      if (existingIntent) {
        const amountMismatch =
          amount !== undefined && Math.abs(existingIntent.amount - amount) >= 0.01;
        const reasonMismatch =
          reason !== undefined && (existingIntent.reason || "").trim() !== normalizedReason;

        if (amountMismatch || reasonMismatch) {
          throw new ConflictError(
            "Refund idempotency key has already been used with different refund parameters.",
            undefined,
            "REFUND_IDEMPOTENCY_CONFLICT"
          );
        }

        if (existingIntent.status === "processed" || existingIntent.status === "pending") {
          return {
            alreadySettled: {
              refundId: existingIntent.refundId,
              gatewayRefundId: existingIntent.gatewayRefundId || null,
              orderId: order._id.toString(),
              amount: existingIntent.amount,
              reason: existingIntent.reason,
              status: existingIntent.status,
              createdAt: existingIntent.createdAt.toISOString(),
            } as PaymentRefundDto,
            orderId: order._id.toString(),
            orderNumber: order.orderNumber,
            customerEmail: order.customerEmail,
            customerName: order.customerName,
            paymentId: payment._id.toString(),
            provider: payment.provider,
            gatewayPaymentId: payment.gatewayPaymentId,
            refundId: existingIntent.refundId,
            refundAmount: existingIntent.amount,
            reason: existingIntent.reason || normalizedReason,
            isRecovery: false,
          };
        }

        if (existingIntent.status === "failed") {
          throw new ConflictError(
            "This refund idempotency key previously failed; generate a new idempotency key for a new attempt.",
            undefined,
            "REFUND_IDEMPOTENCY_CONFLICT"
          );
        }

        // Existing "intent" or "ambiguous" from an interrupted/uncertain attempt: recover it
        return {
          alreadySettled: null,
          orderId: order._id.toString(),
          orderNumber: order.orderNumber,
          customerEmail: order.customerEmail,
          customerName: order.customerName,
          paymentId: payment._id.toString(),
          provider: payment.provider,
          gatewayPaymentId: payment.gatewayPaymentId,
          refundId: existingIntent.refundId,
          refundAmount: existingIntent.amount,
          reason: existingIntent.reason || normalizedReason,
          isRecovery: true,
        };
      }

      const activeRefunded = payment.refunds
        .filter((r) => r.status !== "failed")
        .reduce((acc, r) => acc + r.amount, 0);
      const remainingBalance = Math.round((payment.amount - activeRefunded) * 100) / 100;

      if (remainingBalance <= 0) {
        throw new BadRequestError(
          "This order has already been fully refunded.",
          undefined,
          ApiPaymentCode.REFUND_ALREADY_PROCESSED
        );
      }

      if (amount !== undefined && amount > remainingBalance + 0.001) {
        throw new ConflictError(
          `Requested refund amount (₹${amount.toFixed(2)}) exceeds remaining refundable balance (₹${remainingBalance.toFixed(2)}).`,
          undefined,
          ApiPaymentCode.REFUND_CREATION_FAILED
        );
      }

      const refundAmount = amount ? Math.min(amount, remainingBalance) : remainingBalance;
      const refundId = `ref_${crypto
        .createHash("sha256")
        .update(`${payment._id.toString()}:${cleanIdempotencyKey}`)
        .digest("hex")
        .slice(0, 16)}`;

      payment.refunds.push({
        refundId,
        gatewayRefundId: null,
        idempotencyKey: cleanIdempotencyKey,
        amount: refundAmount,
        reason: normalizedReason,
        status: "intent",
        error: null,
        createdAt: new Date(),
      });
      await payment.save({ session });

      return {
        alreadySettled: null,
        orderId: order._id.toString(),
        orderNumber: order.orderNumber,
        customerEmail: order.customerEmail,
        customerName: order.customerName,
        paymentId: payment._id.toString(),
        provider: payment.provider,
        gatewayPaymentId: payment.gatewayPaymentId,
        refundId,
        refundAmount,
        reason: normalizedReason,
        isRecovery: false,
      };
    });

    if (intentState.alreadySettled) {
      return intentState.alreadySettled;
    }

    const markIntentStatus = async (
      status: "ambiguous" | "failed",
      errMessage: string
    ): Promise<void> => {
      await this.runInPaymentTransaction(async (session) => {
        const payment = await Payment.findById(intentState.paymentId).session(session || null);
        if (!payment) return;
        const rec = payment.refunds.find((r) => r.refundId === intentState.refundId);
        if (rec && (rec.status === "intent" || rec.status === "ambiguous")) {
          rec.status = status;
          rec.error = errMessage;
          await payment.save({ session });
        }
      }).catch(() => undefined);
    };

    // Phase 2: External gateway call OUTSIDE MongoDB transaction
    const providerInstance = PaymentProviderFactory.getProvider(intentState.provider);
    const amountSubunits = Math.round(intentState.refundAmount * 100);
    let refundResult: {
      gatewayRefundId: string;
      status: string;
    } | null = null;

    const lookupGatewayRefund = async (): Promise<
      | { ok: true; match: { gatewayRefundId: string; status: string } | null }
      | { ok: false; error: unknown }
    > => {
      if (typeof providerInstance.fetchRefunds !== "function") {
        return { ok: true, match: null };
      }
      try {
        const existing = await providerInstance.fetchRefunds(intentState.gatewayPaymentId);
        const found =
          existing.find(
            (r) => r.receipt === intentState.refundId || r.notes?.refundId === intentState.refundId
          ) || null;
        return {
          ok: true,
          match: found ? { gatewayRefundId: found.gatewayRefundId, status: found.status } : null,
        };
      } catch (err) {
        return { ok: false, error: err };
      }
    };

    if (intentState.isRecovery) {
      const lookup = await lookupGatewayRefund();
      if (!lookup.ok) {
        await markIntentStatus(
          "ambiguous",
          "Gateway refund reconciliation lookup failed; outcome remains unresolved."
        );
        throw new AppError({
          message:
            "Unable to verify existing refund status with payment gateway. Please retry reconciliation.",
          statusCode: 503,
          code: "REFUND_RECONCILIATION_UNAVAILABLE",
          cause: lookup.error,
        });
      }
      if (lookup.match) {
        refundResult = lookup.match;
      }
    }

    if (!refundResult) {
      try {
        const created = await providerInstance.initiateRefund({
          paymentId: intentState.gatewayPaymentId,
          amountSubunits,
          receipt: intentState.refundId,
          idempotencyKey: cleanIdempotencyKey,
          notes: {
            orderId: intentState.orderId,
            orderNumber: intentState.orderNumber,
            refundId: intentState.refundId,
            reason: intentState.reason,
          },
        });
        refundResult = {
          gatewayRefundId: created.gatewayRefundId,
          status: created.status,
        };
      } catch (gatewayErr: any) {
        const lookup = await lookupGatewayRefund();
        if (lookup.ok && lookup.match) {
          refundResult = lookup.match;
        } else {
          const classified = classifyProviderError(gatewayErr);
          const errMessage = gatewayErr?.message || "Gateway error during refund initiation.";

          if (!classified.isAmbiguous) {
            await markIntentStatus("failed", errMessage);
            throw new BadRequestError(
              "Refund request was rejected by the payment gateway.",
              undefined,
              ApiPaymentCode.REFUND_CREATION_FAILED
            );
          }

          await markIntentStatus("ambiguous", errMessage);
          throw new AppError({
            message:
              "Refund outcome is ambiguous at the payment gateway. Retry with the same idempotency key to reconcile.",
            statusCode: 503,
            code: "REFUND_OUTCOME_AMBIGUOUS",
            cause: gatewayErr,
          });
        }
      }
    }

    if (refundResult.status === "failed") {
      await this.runInPaymentTransaction(async (session) => {
        const payment = await Payment.findById(intentState.paymentId).session(session || null);
        if (payment) {
          const rec = payment.refunds.find((r) => r.refundId === intentState.refundId);
          if (rec) {
            assertValidRefundTransition(rec.status, "failed");
            rec.gatewayRefundId = refundResult!.gatewayRefundId;
            rec.status = "failed";
            rec.error = "Refund failed at payment gateway.";
            await payment.save({ session });
          }
        }
      });

      throw new BadRequestError(
        "Refund failed at the payment gateway.",
        undefined,
        ApiPaymentCode.REFUND_CREATION_FAILED
      );
    }

    const finalRefundStatus: "processed" | "pending" =
      refundResult.status === "processed" ? "processed" : "pending";

    // Phase 3: Persist reconciled gateway outcome + Order/Coupon state inside MongoDB transaction
    const settledDto = await this.runInPaymentTransaction(async (session) => {
      const [payment, order] = await Promise.all([
        Payment.findById(intentState.paymentId).session(session || null),
        Order.findById(intentState.orderId).session(session || null),
      ]);

      if (!payment || !order) {
        throw new NotFoundError(
          "Payment or Order record missing during refund finalization.",
          undefined,
          ApiPaymentCode.PAYMENT_NOT_FOUND
        );
      }

      const refundRecord =
        payment.refunds.find((r) => r.refundId === intentState.refundId) ||
        payment.refunds.find((r) => r.gatewayRefundId === refundResult!.gatewayRefundId);

      if (!refundRecord) {
        payment.refunds.push({
          refundId: intentState.refundId,
          gatewayRefundId: refundResult!.gatewayRefundId,
          idempotencyKey: cleanIdempotencyKey || null,
          amount: intentState.refundAmount,
          reason: intentState.reason,
          status: finalRefundStatus,
          createdAt: new Date(),
        });
      } else {
        refundRecord.gatewayRefundId = refundResult!.gatewayRefundId;
        if (refundRecord.status !== "processed") {
          refundRecord.status = finalRefundStatus;
        }
      }

      const activeRecord =
        payment.refunds.find((r) => r.refundId === intentState.refundId) ||
        payment.refunds.find((r) => r.gatewayRefundId === refundResult!.gatewayRefundId)!;

      const processedTotal = payment.refunds
        .filter((r) => r.status === "processed")
        .reduce((acc, r) => acc + r.amount, 0);
      const committedTotal = payment.refunds
        .filter((r) => r.status === "processed" || r.status === "pending")
        .reduce((acc, r) => acc + r.amount, 0);

      const nextPaymentStatus =
        processedTotal >= payment.amount
          ? "refunded"
          : committedTotal > 0
            ? "partially_refunded"
            : payment.status;
      assertValidPaymentTransition(payment.status, nextPaymentStatus);
      payment.refundedAmount = processedTotal;
      payment.status = nextPaymentStatus;

      const previousOrderStatus = order.status;
      const canTransitionRefund =
        previousOrderStatus !== "cancelled" && previousOrderStatus !== "refunded";
      if (canTransitionRefund) {
        if (processedTotal >= payment.amount) {
          order.status = "refunded";
        } else if (committedTotal >= payment.amount) {
          order.status = "refund_pending";
        }
      }

      if (order.status !== previousOrderStatus) {
        order.statusHistory.push({
          fromStatus: previousOrderStatus,
          toStatus: order.status,
          changedBy: adminUser.email || adminUser.id,
          role: "admin",
          reason: `Refund of ₹${intentState.refundAmount.toFixed(2)} ${activeRecord.status} (${intentState.reason})`,
          timestamp: new Date(),
        });
      }

      await Promise.all([payment.save({ session }), order.save({ session })]);

      if (order.couponCode && order.status === "refunded") {
        await couponService.releaseCouponReservation(
          order.couponCode,
          {
            orderId: order._id.toString(),
            customerEmail: order.customerEmail,
            reason: "cancelled",
          },
          session
        );
      }

      return {
        refundId: activeRecord.refundId,
        gatewayRefundId: activeRecord.gatewayRefundId || refundResult!.gatewayRefundId,
        orderId: order._id.toString(),
        amount: activeRecord.amount,
        reason: activeRecord.reason,
        status: activeRecord.status,
        createdAt: activeRecord.createdAt.toISOString(),
      } as PaymentRefundDto;
    });

    void emailService
      .sendOrderRefund(
        settledDto.refundId,
        intentState.orderNumber,
        intentState.customerEmail,
        settledDto.amount,
        intentState.customerName
      )
      .catch(() => {});

    return settledDto;
  }

  /**
   * 6. GET PAYMENT DETAILS
   */
  public async getPaymentDetails(
    orderIdOrNumber: string,
    userId: string | undefined,
    guestId: string | undefined,
    isAdmin = false
  ): Promise<PaymentDetailsDto> {
    const isObjectId = mongoose.Types.ObjectId.isValid(orderIdOrNumber);
    const orderQuery: Record<string, any> = isObjectId
      ? {
          $or: [
            { _id: new Types.ObjectId(orderIdOrNumber) },
            { orderNumber: orderIdOrNumber.toUpperCase() },
          ],
        }
      : { orderNumber: orderIdOrNumber.toUpperCase() };

    const order = await Order.findOne(orderQuery);
    if (!order) {
      throw new NotFoundError(
        "Order not found with specified identifier.",
        undefined,
        ApiOrderCode.ORDER_NOT_FOUND
      );
    }

    if (!isAdmin) {
      if (order.userId) {
        if (!userId || order.userId.toString() !== userId) {
          throw new NotFoundError("Order not found.", undefined, ApiOrderCode.ORDER_NOT_FOUND);
        }
      } else if (order.guestId) {
        if (!guestId || order.guestId !== guestId) {
          throw new NotFoundError("Order not found.", undefined, ApiOrderCode.ORDER_NOT_FOUND);
        }
      } else {
        throw new NotFoundError("Order not found.", undefined, ApiOrderCode.ORDER_NOT_FOUND);
      }
    }

    const payment = await Payment.findOne({ orderId: order._id }).sort({ createdAt: -1 });
    if (!payment) {
      throw new NotFoundError(
        "No payment record found for this order.",
        undefined,
        ApiPaymentCode.PAYMENT_NOT_FOUND
      );
    }

    return {
      id: payment._id.toString(),
      orderId: order._id.toString(),
      orderNumber: order.orderNumber,
      provider: payment.provider,
      gatewayOrderId: payment.gatewayOrderId,
      gatewayPaymentId: payment.gatewayPaymentId || undefined,
      amount: payment.amount,
      currency: payment.currency,
      status: payment.status,
      attemptCount: payment.attemptCount,
      refunds: payment.refunds.map((r) => ({
        refundId: r.refundId,
        gatewayRefundId: r.gatewayRefundId,
        orderId: order._id.toString(),
        amount: r.amount,
        reason: r.reason,
        status: r.status,
        createdAt: r.createdAt.toISOString(),
      })),
      createdAt: payment.createdAt.toISOString(),
      updatedAt: payment.updatedAt.toISOString(),
    };
  }

  /**
   * 7. GET RECOVERABLE REFUND INTENTS (ADMIN ONLY)
   * Returns existing unresolved ('intent' | 'ambiguous') refund intents for an order
   * without creating any new intent.
   */
  public async getRecoverableRefundIntents(
    orderIdOrNumber: string
  ): Promise<RecoverableRefundIntentsResponseDto> {
    const isObjectId = mongoose.Types.ObjectId.isValid(orderIdOrNumber);
    const orderQuery: Record<string, any> = isObjectId
      ? {
          $or: [
            { _id: new Types.ObjectId(orderIdOrNumber) },
            { orderNumber: orderIdOrNumber.toUpperCase() },
          ],
        }
      : { orderNumber: orderIdOrNumber.toUpperCase() };

    const order = await Order.findOne(orderQuery);
    if (!order) {
      throw new NotFoundError(
        "Order not found with specified identifier.",
        undefined,
        ApiOrderCode.ORDER_NOT_FOUND
      );
    }

    const payment = await Payment.findOne({ orderId: order._id }).sort({ createdAt: -1 });
    if (!payment || payment.orderId.toString() !== order._id.toString()) {
      throw new NotFoundError(
        "No payment record found for this order.",
        undefined,
        ApiPaymentCode.PAYMENT_NOT_FOUND
      );
    }

    const recoverableIntents = payment.refunds
      .filter(
        (r) => (r.status === "intent" || r.status === "ambiguous") && Boolean(r.idempotencyKey)
      )
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
      .map((r) => ({
        refundId: r.refundId,
        idempotencyKey: r.idempotencyKey as string,
        amount: r.amount,
        reason: r.reason,
        status: r.status as "intent" | "ambiguous",
        createdAt: r.createdAt.toISOString(),
        requiresReconciliation: r.status === "ambiguous",
      }));

    return {
      orderId: order._id.toString(),
      orderNumber: order.orderNumber,
      paymentId: payment._id.toString(),
      recoverableIntents,
    };
  }
}

export const paymentService = new PaymentService();

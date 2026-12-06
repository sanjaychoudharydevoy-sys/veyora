/* eslint-disable @typescript-eslint/no-explicit-any */
import mongoose, { Types } from "mongoose";
import { Payment } from "../models/payment.model";
import { WebhookEvent } from "../models/webhook-event.model";
import { Order } from "../../checkout/models/order.model";
import { PaymentProviderFactory } from "../providers/payment-provider.factory";
import {
  PaymentProvider,
  PaymentOrderInitDto,
  VerifyPaymentPayload,
  PaymentVerificationResultDto,
  PaymentRefundDto,
  PaymentDetailsDto,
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
import { env } from "../../../config/env";
import { notificationService } from "../../notification/services/notification.service";
import { couponService } from "../../coupon/services/coupon.service";
import { CouponUsage } from "../../coupon/models/coupon-usage.model";
import { emailService } from "../../email/email.service";
import { eventPublisher } from "../../../infrastructure/events/event-publisher";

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
    currency = "INR"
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

    // Check if order already has a successful payment
    const existingSuccessfulPayment = await Payment.findOne({
      orderId: order._id,
      status: "successful",
    });
    if (existingSuccessfulPayment) {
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
    const amountSubunits = Math.round(order.total * 100);

    // Create provider gateway order
    const gatewayResult = await providerInstance.createPaymentOrder({
      amountSubunits,
      currency: currency.toUpperCase(),
      receipt: order.orderNumber,
      notes: {
        orderId: order._id.toString(),
        orderNumber: order.orderNumber,
        customerEmail: order.customerEmail,
      },
    });

    // Check for existing pending/failed payment to reuse or increment attempts
    let payment = await Payment.findOne({
      orderId: order._id,
      status: { $in: ["pending", "processing", "failed"] },
    });

    if (payment) {
      payment.attemptCount += 1;
      payment.provider = provider;
      payment.gatewayOrderId = gatewayResult.gatewayOrderId;
      payment.amount = order.total;
      payment.currency = currency.toUpperCase();
      payment.status = "pending";
      payment.error = null;
    } else {
      payment = new Payment({
        orderId: order._id,
        orderNumber: order.orderNumber,
        userId: order.userId || null,
        guestId: order.guestId || null,
        provider,
        gatewayOrderId: gatewayResult.gatewayOrderId,
        amount: order.total,
        currency: currency.toUpperCase(),
        status: "pending",
        attemptCount: 1,
        refunds: [],
        metadata: {
          customerEmail: order.customerEmail,
          customerName: order.customerName,
        },
      });
    }

    await payment.save();

    return {
      orderId: order._id.toString(),
      orderNumber: order.orderNumber,
      paymentId: payment._id.toString(),
      provider,
      gatewayOrderId: gatewayResult.gatewayOrderId,
      amount: order.total,
      amountSubunits,
      currency: currency.toUpperCase(),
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

    // Server-side cryptographic signature check
    const providerInstance = PaymentProviderFactory.getProvider(payment.provider);
    const isValidSignature = providerInstance.verifyPaymentSignature({
      orderId: payload.gatewayOrderId,
      paymentId: payload.gatewayPaymentId,
      signature: payload.gatewaySignature,
    });

    if (!isValidSignature) {
      payment.status = "failed";
      payment.error = {
        code: "INVALID_SIGNATURE",
        description: "Payment verification failed: cryptographic signature mismatch.",
        timestamp: new Date(),
      };
      await payment.save();

      logger.warn(
        "PAYMENT_SECURITY",
        "Potential payment tampering detected. Cryptographic signature check failed.",
        { orderId: order._id.toString(), gatewayOrderId: payload.gatewayOrderId }
      );

      throw new BadRequestError(
        "Payment verification failed. Invalid gateway signature.",
        undefined,
        ApiPaymentCode.PAYMENT_SIGNATURE_INVALID
      );
    }

    await this.runInPaymentTransaction(async (session) => {
      // Transition payment to successful
      payment.status = "successful";
      payment.gatewayPaymentId = payload.gatewayPaymentId;
      payment.gatewaySignature = payload.gatewaySignature;
      payment.error = null;
      await payment.save({ session });

      // Transition Order from pending -> confirmed if currently pending
      if (order.status === "pending") {
        order.status = "confirmed";
        order.statusHistory.push({
          fromStatus: "pending",
          toStatus: "confirmed",
          changedBy: userId || guestId || "system",
          role: "customer",
          reason: `Payment verified via ${payment.provider.toUpperCase()} (${payload.gatewayPaymentId})`,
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
    const providerInstance = PaymentProviderFactory.getProvider(provider);

    // 1. Verify Webhook Signature
    const isValidSignature = providerInstance.verifyWebhookSignature(rawBody, signature);
    if (!isValidSignature) {
      logger.warn("WEBHOOK_SECURITY", "Received webhook with invalid signature.", { provider });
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
      logger.info("WEBHOOK", "Webhook event already processed (idempotent ACK).", {
        eventId,
        eventType,
      });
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

    try {
      await this.runInPaymentTransaction(async (session) => {
        if (eventType === "order.paid" || eventType === "payment.captured") {
          const paymentEntity =
            eventPayload.payload?.payment?.entity || eventPayload.payload?.order?.entity;
          const gatewayOrderId = paymentEntity?.order_id || paymentEntity?.id;
          const gatewayPaymentId = paymentEntity?.id;

          if (gatewayOrderId) {
            const payment = await Payment.findOne({ gatewayOrderId }).session(session || null);
            if (payment) {
              payment.status = "successful";
              if (gatewayPaymentId) payment.gatewayPaymentId = gatewayPaymentId;
              await payment.save({ session });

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
                confirmationEmailPayload = {
                  paymentId: payment._id.toString(),
                  orderNumber: order.orderNumber,
                  customerEmail: order.customerEmail,
                  amount: payment.amount,
                  customerName: order.customerName,
                };
              }
            }
          }
        } else if (eventType === "payment.failed") {
          const paymentEntity = eventPayload.payload?.payment?.entity;
          const gatewayOrderId = paymentEntity?.order_id;
          if (gatewayOrderId) {
            const payment = await Payment.findOne({ gatewayOrderId }).session(session || null);
            if (payment && payment.status === "pending") {
              payment.status = "failed";
              payment.error = {
                code: paymentEntity?.error_code || "PAYMENT_FAILED",
                description:
                  paymentEntity?.error_description || "Payment failed via gateway webhook.",
                timestamp: new Date(),
              };
              await payment.save({ session });

              const order = await Order.findById(payment.orderId).session(session || null);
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
                  : undefined) ||
                payment.refunds.find(
                  (r) =>
                    r.status === "intent" &&
                    !r.gatewayRefundId &&
                    Math.abs(r.amount - refundAmount) < 0.01
                );

              if (existingRefund) {
                existingRefund.gatewayRefundId = refundEntity.id;
                existingRefund.status = "processed";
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

              payment.status = processedTotal >= payment.amount ? "refunded" : "partially_refunded";
              await payment.save({ session });

              const order = await Order.findById(payment.orderId).session(session || null);
              if (order) {
                const previousOrderStatus = order.status;
                const nextOrderStatus =
                  processedTotal >= order.total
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

      logger.error("WEBHOOK", "Error processing webhook business logic.", { err, eventId });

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

    return { success: true, message: "Webhook processed successfully." };
  }

  /**
   * 4. RETRY PAYMENT
   */
  public async retryPayment(
    orderIdOrNumber: string,
    userId: string | undefined,
    guestId: string | undefined
  ): Promise<PaymentOrderInitDto> {
    return this.initiatePayment(orderIdOrNumber, userId, guestId, "razorpay");
  }

  /**
   * 5. INITIATE REFUND (ADMIN OR RETURN — Durable Intent, Gateway Idempotency & Reconciliation)
   */
  public async initiateRefund(
    orderIdOrNumber: string,
    amount: number | undefined,
    reason: string | undefined,
    adminUser: { id: string; email?: string },
    idempotencyKey?: string
  ): Promise<PaymentRefundDto> {
    const isObjectId = mongoose.Types.ObjectId.isValid(orderIdOrNumber);
    const orderQuery: Record<string, any> = isObjectId
      ? {
          $or: [
            { _id: new Types.ObjectId(orderIdOrNumber) },
            { orderNumber: orderIdOrNumber.toUpperCase() },
          ],
        }
      : { orderNumber: orderIdOrNumber.toUpperCase() };

    const cleanIdempotencyKey = idempotencyKey?.trim() || undefined;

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

      if (cleanIdempotencyKey) {
        const existingIntent = payment.refunds.find(
          (r) => r.idempotencyKey === cleanIdempotencyKey && r.status !== "failed"
        );
        if (existingIntent) {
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
              reason: existingIntent.reason || "Administrator initiated refund",
              isRecovery: false,
            };
          }
          // Existing "intent" from an interrupted/crashed previous attempt: recover it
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
            reason: existingIntent.reason || reason || "Administrator initiated refund",
            isRecovery: true,
          };
        }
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
      const refundId = cleanIdempotencyKey
        ? `ref_${crypto
            .createHash("sha256")
            .update(`${payment._id.toString()}:${cleanIdempotencyKey}`)
            .digest("hex")
            .slice(0, 16)}`
        : `ref_${crypto.randomBytes(6).toString("hex")}`;
      const refundReason = reason || "Administrator initiated refund";

      payment.refunds.push({
        refundId,
        gatewayRefundId: null,
        idempotencyKey: cleanIdempotencyKey || null,
        amount: refundAmount,
        reason: refundReason,
        status: "intent",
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
        reason: refundReason,
        isRecovery: false,
      };
    });

    if (intentState.alreadySettled) {
      return intentState.alreadySettled;
    }

    // Phase 2: External gateway call OUTSIDE MongoDB transaction
    const providerInstance = PaymentProviderFactory.getProvider(intentState.provider);
    const amountSubunits = Math.round(intentState.refundAmount * 100);
    let refundResult: {
      gatewayRefundId: string;
      status: string;
    } | null = null;

    const findMatchingGatewayRefund = async () => {
      if (typeof providerInstance.fetchRefunds !== "function") return null;
      const existing = await providerInstance.fetchRefunds(intentState.gatewayPaymentId);
      return (
        existing.find(
          (r) => r.receipt === intentState.refundId || r.notes?.refundId === intentState.refundId
        ) || null
      );
    };

    if (intentState.isRecovery) {
      const recovered = await findMatchingGatewayRefund();
      if (recovered) {
        refundResult = {
          gatewayRefundId: recovered.gatewayRefundId,
          status: recovered.status,
        };
      }
    }

    if (!refundResult) {
      try {
        const created = await providerInstance.initiateRefund({
          paymentId: intentState.gatewayPaymentId,
          amountSubunits,
          receipt: intentState.refundId,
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
      } catch (gatewayErr) {
        // Reconcile ambiguous gateway outcome (e.g. network timeout after gateway accepted refund)
        const reconciled = await findMatchingGatewayRefund();
        if (reconciled) {
          refundResult = {
            gatewayRefundId: reconciled.gatewayRefundId,
            status: reconciled.status,
          };
        } else {
          throw gatewayErr;
        }
      }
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

      if (processedTotal >= payment.amount) {
        payment.status = "refunded";
      } else if (committedTotal > 0) {
        payment.status = "partially_refunded";
      }

      const previousOrderStatus = order.status;
      if (processedTotal >= payment.amount) {
        order.status = "refunded";
      } else if (committedTotal >= payment.amount) {
        order.status = "refund_pending";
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
}

export const paymentService = new PaymentService();

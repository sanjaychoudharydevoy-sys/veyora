import mongoose, { Types } from "mongoose";
import { ApiOrderCode, ApiPaymentCode, OrderStatus, PaymentStatus } from "@veyora/types";
import { logger, NotFoundError } from "@veyora/utils";
import { Order } from "../../checkout/models/order.model";
import { Payment } from "../models/payment.model";
import { PaymentAttempt } from "../models/payment-attempt.model";
import { PaymentProviderFactory } from "../providers/payment-provider.factory";
import {
  assertValidPaymentTransition,
  assertValidRefundTransition,
  isTerminalOrRefundedPaymentStatus,
} from "./payment-state-machine";
import { couponService } from "../../coupon/services/coupon.service";
import { cartService } from "../../cart/services/cart.service";
import { eventPublisher } from "../../../infrastructure/events/event-publisher";
import { paymentAuditService } from "./payment-audit.service";

export interface ReconciliationResult {
  orderId: string;
  reconciled: boolean;
  outcome: "captured" | "authorized" | "failed" | "refund_reconciled" | "unchanged";
  paymentStatus: PaymentStatus;
  orderStatus: OrderStatus;
}

export class PaymentReconciliationService {
  public async reconcilePaymentForOrder(orderIdOrNumber: string): Promise<ReconciliationResult> {
    const isObjectId = mongoose.Types.ObjectId.isValid(orderIdOrNumber);
    const orderQuery = isObjectId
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
    if (!payment) {
      throw new NotFoundError(
        "Payment record not found for this order.",
        undefined,
        ApiPaymentCode.PAYMENT_NOT_FOUND
      );
    }

    const providerInstance = PaymentProviderFactory.getProvider(payment.provider);

    // 1. If payment is already settled/refunded, reconcile any pending/ambiguous refunds
    if (payment.status === "successful" || isTerminalOrRefundedPaymentStatus(payment.status)) {
      let refundChanged = false;
      const unresolvedRefunds = payment.refunds.filter(
        (r) => r.status === "pending" || r.status === "ambiguous" || r.status === "intent"
      );

      if (
        unresolvedRefunds.length > 0 &&
        payment.gatewayPaymentId &&
        typeof providerInstance.fetchRefunds === "function"
      ) {
        const gwRefunds = await providerInstance.fetchRefunds(payment.gatewayPaymentId);
        for (const rec of unresolvedRefunds) {
          const match = gwRefunds.find(
            (g) =>
              (rec.gatewayRefundId && g.gatewayRefundId === rec.gatewayRefundId) ||
              g.receipt === rec.refundId ||
              g.notes?.refundId === rec.refundId
          );
          if (match && (match.status === "processed" || match.status === "failed")) {
            assertValidRefundTransition(rec.status, match.status);
            rec.gatewayRefundId = match.gatewayRefundId;
            rec.status = match.status;
            if (match.status === "failed") {
              rec.error = "Refund failed at gateway (reconciled).";
            }
            refundChanged = true;
          }
        }

        if (refundChanged) {
          const processedTotal = payment.refunds
            .filter((r) => r.status === "processed")
            .reduce((sum, r) => sum + r.amount, 0);
          const committedTotal = payment.refunds
            .filter((r) => r.status === "processed" || r.status === "pending")
            .reduce((sum, r) => sum + r.amount, 0);

          const nextPaymentStatus: PaymentStatus =
            processedTotal >= payment.amount
              ? "refunded"
              : committedTotal > 0
                ? "partially_refunded"
                : payment.status;

          assertValidPaymentTransition(payment.status, nextPaymentStatus);
          payment.refundedAmount = processedTotal;
          payment.status = nextPaymentStatus;
          await payment.save();

          if (order.status !== "cancelled" && order.status !== "refunded") {
            const nextOrderStatus: OrderStatus =
              processedTotal >= order.total
                ? "refunded"
                : committedTotal >= order.total
                  ? "refund_pending"
                  : order.status === "refund_pending"
                    ? "confirmed"
                    : order.status;
            if (nextOrderStatus !== order.status) {
              const prev = order.status;
              order.status = nextOrderStatus;
              order.statusHistory.push({
                fromStatus: prev,
                toStatus: nextOrderStatus,
                changedBy: "reconciliation",
                role: "system",
                reason: "Refund status reconciled with Razorpay gateway.",
                timestamp: new Date(),
              });
              await order.save();
            }
          }
        }
      }

      return {
        orderId: order._id.toString(),
        reconciled: refundChanged,
        outcome: refundChanged ? "refund_reconciled" : "unchanged",
        paymentStatus: payment.status,
        orderStatus: order.status,
      };
    }

    // 2. Reconcile unsettled payment attempts against Razorpay
    const attempts = await PaymentAttempt.find({
      orderId: order._id,
      status: { $in: ["created", "authorized", "unknown", "superseded"] },
      gatewayOrderId: { $type: "string" },
    }).sort({ attemptNumber: -1 });

    const candidateGatewayOrderIds = Array.from(
      new Set([
        ...attempts.map((a) => a.gatewayOrderId).filter((id): id is string => Boolean(id)),
        ...(payment.gatewayOrderId && !payment.gatewayOrderId.startsWith("pending_")
          ? [payment.gatewayOrderId]
          : []),
      ])
    );

    const expectedSubunits = Math.round(payment.amount * 100);
    const expectedCurrency = payment.currency.toUpperCase();

    for (const gatewayOrderId of candidateGatewayOrderIds) {
      const gwPayments = await providerInstance.fetchOrderPayments(gatewayOrderId);
      const validCaptured = gwPayments.find(
        (gp) =>
          (gp.captured || gp.status === "captured") &&
          gp.amountSubunits === expectedSubunits &&
          gp.currency.toUpperCase() === expectedCurrency
      );

      if (validCaptured) {
        assertValidPaymentTransition(payment.status, "successful", {
          viaAuthoritativeReconciliation: true,
        });
        payment.status = "successful";
        payment.verificationStatus = "verified";
        payment.capturedAmount = payment.amount;
        payment.gatewayOrderId = gatewayOrderId;
        payment.gatewayPaymentId = validCaptured.gatewayPaymentId;
        payment.error = null;
        await payment.save();

        await PaymentAttempt.updateOne(
          { orderId: order._id, gatewayOrderId },
          {
            $set: {
              status: "captured",
              verificationStatus: "verified",
              gatewayPaymentId: validCaptured.gatewayPaymentId,
              failureCode: null,
              failureDescription: null,
            },
          }
        );

        if (order.status === "pending") {
          order.status = "confirmed";
          order.statusHistory.push({
            fromStatus: "pending",
            toStatus: "confirmed",
            changedBy: "reconciliation",
            role: "system",
            reason: `Captured Razorpay payment (${validCaptured.gatewayPaymentId}) recovered via reconciliation`,
            timestamp: new Date(),
          });
          await order.save();
        }

        if (order.couponCode && order.status === "confirmed") {
          await couponService.finalizeCouponRedemption(order.couponCode, order._id.toString());
        }

        try {
          await cartService.clearCart(order.userId?.toString(), order.guestId || undefined);
        } catch {
          // Non-critical
        }

        eventPublisher.publishPaymentUpdate({
          id: payment._id.toString(),
          orderId: order._id.toString(),
          status: payment.status,
          amount: payment.amount,
          userId: order.userId?.toString(),
        });

        paymentAuditService.recordReconciliationOutcome("captured", {
          orderId: order._id.toString(),
          paymentId: payment._id.toString(),
          gatewayOrderId: payment.gatewayOrderId,
          gatewayPaymentId: payment.gatewayPaymentId,
        });

        return {
          orderId: order._id.toString(),
          reconciled: true,
          outcome: "captured",
          paymentStatus: payment.status,
          orderStatus: order.status,
        };
      }

      const validAuthorized = gwPayments.find(
        (gp) =>
          gp.status === "authorized" &&
          !gp.captured &&
          gp.amountSubunits === expectedSubunits &&
          gp.currency.toUpperCase() === expectedCurrency
      );

      if (validAuthorized) {
        if (payment.status === "pending") {
          assertValidPaymentTransition(payment.status, "processing");
          payment.status = "processing";
        }
        payment.verificationStatus = "pending_verification";
        payment.gatewayPaymentId = validAuthorized.gatewayPaymentId;
        await payment.save();

        await PaymentAttempt.updateOne(
          { orderId: order._id, gatewayOrderId },
          {
            $set: {
              status: "authorized",
              verificationStatus: "pending_verification",
              gatewayPaymentId: validAuthorized.gatewayPaymentId,
            },
          }
        );

        return {
          orderId: order._id.toString(),
          reconciled: true,
          outcome: "authorized",
          paymentStatus: payment.status,
          orderStatus: order.status,
        };
      }
    }

    return {
      orderId: order._id.toString(),
      reconciled: false,
      outcome: "unchanged",
      paymentStatus: payment.status,
      orderStatus: order.status,
    };
  }

  public async reconcileUncertainPaymentsBatch(limit = 25): Promise<{
    scanned: number;
    reconciled: number;
    failed: number;
  }> {
    const staleThreshold = new Date(Date.now() - 5 * 60 * 1000);
    const uncertainAttempts = await PaymentAttempt.find({
      $or: [
        { status: { $in: ["unknown", "authorized"] } },
        { status: "created", createdAt: { $lte: staleThreshold } },
      ],
    })
      .sort({ createdAt: 1 })
      .limit(limit);

    const uniqueOrderIds = Array.from(new Set(uncertainAttempts.map((a) => a.orderId.toString())));

    if (uniqueOrderIds.length >= limit) {
      paymentAuditService.emitAlert(
        "RECONCILIATION_BACKLOG_HIGH",
        `Reconciliation backlog reached batch limit (${uniqueOrderIds.length} orders)`,
        { backlogSize: uniqueOrderIds.length, limit },
        "warn"
      );
    }

    let reconciled = 0;
    let failed = 0;
    for (const oid of uniqueOrderIds) {
      try {
        const res = await this.reconcilePaymentForOrder(oid);
        if (res.reconciled) reconciled += 1;
      } catch (err) {
        failed += 1;
        logger.warn("PAYMENT_RECONCILIATION", "Failed reconciling uncertain payment for order.", {
          orderId: oid,
          errorMessage: err instanceof Error ? err.message : "Unknown reconciliation error",
        });
      }
    }

    return { scanned: uniqueOrderIds.length, reconciled, failed };
  }
}

export const paymentReconciliationService = new PaymentReconciliationService();

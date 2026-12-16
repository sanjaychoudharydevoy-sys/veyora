import { ApiPaymentCode, PaymentAttemptStatus, PaymentStatus, RefundStatus } from "@veyora/types";
import { ConflictError } from "@veyora/utils";

export interface PaymentTransitionContext {
  /**
   * Authoritative late-payment reconciliation (from gateway fetch or verified webhook)
   * is the only path allowed to transition `failed -> successful` or `superseded -> captured`.
   */
  viaAuthoritativeReconciliation?: boolean;
  /**
   * Explicit customer/admin retry initiation is allowed to transition `failed -> pending`.
   */
  viaRetry?: boolean;
}

const PAYMENT_TRANSITIONS: Record<PaymentStatus, readonly PaymentStatus[]> = {
  pending: ["pending", "processing", "successful", "failed"],
  processing: ["processing", "successful", "failed"],
  failed: ["failed", "pending", "processing", "successful"],
  successful: ["successful", "partially_refunded", "refunded"],
  partially_refunded: ["partially_refunded", "refunded"],
  refunded: ["refunded"],
};

const REFUND_TRANSITIONS: Record<RefundStatus, readonly RefundStatus[]> = {
  intent: ["intent", "pending", "processed", "failed", "ambiguous"],
  ambiguous: ["ambiguous", "pending", "processed", "failed"],
  pending: ["pending", "processed", "failed"],
  processed: ["processed"],
  failed: ["failed"],
};

const ATTEMPT_TRANSITIONS: Record<PaymentAttemptStatus, readonly PaymentAttemptStatus[]> = {
  created: ["created", "authorized", "captured", "failed", "unknown", "superseded"],
  unknown: ["unknown", "authorized", "captured", "failed", "superseded"],
  authorized: ["authorized", "captured", "failed", "unknown"],
  failed: ["failed", "captured"],
  captured: ["captured"],
  superseded: ["superseded", "captured"],
};

export function canTransitionPaymentStatus(
  from: PaymentStatus,
  to: PaymentStatus,
  context: PaymentTransitionContext = {}
): boolean {
  const allowed = PAYMENT_TRANSITIONS[from];
  if (!allowed || !allowed.includes(to)) {
    return false;
  }

  if (from === "failed" && to === "successful" && !context.viaAuthoritativeReconciliation) {
    return false;
  }

  if (
    from === "failed" &&
    (to === "pending" || to === "processing") &&
    !context.viaRetry &&
    !context.viaAuthoritativeReconciliation
  ) {
    return false;
  }

  return true;
}

export function assertValidPaymentTransition(
  from: PaymentStatus,
  to: PaymentStatus,
  context: PaymentTransitionContext = {}
): void {
  if (!canTransitionPaymentStatus(from, to, context)) {
    throw new ConflictError(
      `Invalid payment state transition from "${from}" to "${to}"`,
      undefined,
      ApiPaymentCode.INVALID_PAYMENT_STATE_TRANSITION
    );
  }
}

export function canTransitionRefundStatus(from: RefundStatus, to: RefundStatus): boolean {
  const allowed = REFUND_TRANSITIONS[from];
  return Boolean(allowed && allowed.includes(to));
}

export function assertValidRefundTransition(from: RefundStatus, to: RefundStatus): void {
  if (!canTransitionRefundStatus(from, to)) {
    throw new ConflictError(
      `Invalid refund state transition from "${from}" to "${to}"`,
      undefined,
      ApiPaymentCode.INVALID_REFUND_STATE_TRANSITION
    );
  }
}

export function canTransitionAttemptStatus(
  from: PaymentAttemptStatus,
  to: PaymentAttemptStatus,
  context: PaymentTransitionContext = {}
): boolean {
  const allowed = ATTEMPT_TRANSITIONS[from];
  if (!allowed || !allowed.includes(to)) {
    return false;
  }

  if (
    (from === "failed" || from === "superseded") &&
    to === "captured" &&
    !context.viaAuthoritativeReconciliation
  ) {
    return false;
  }

  return true;
}

export function assertValidAttemptTransition(
  from: PaymentAttemptStatus,
  to: PaymentAttemptStatus,
  context: PaymentTransitionContext = {}
): void {
  if (!canTransitionAttemptStatus(from, to, context)) {
    throw new ConflictError(
      `Invalid payment attempt transition from "${from}" to "${to}"`,
      undefined,
      ApiPaymentCode.INVALID_PAYMENT_STATE_TRANSITION
    );
  }
}

export function isTerminalOrRefundedPaymentStatus(status: PaymentStatus): boolean {
  return status === "refunded" || status === "partially_refunded";
}

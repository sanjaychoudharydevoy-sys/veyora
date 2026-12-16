import { describe, it, expect } from "vitest";
import { ApiPaymentCode } from "@veyora/types";
import { ConflictError } from "@veyora/utils";
import {
  assertValidAttemptTransition,
  assertValidPaymentTransition,
  assertValidRefundTransition,
  canTransitionAttemptStatus,
  canTransitionPaymentStatus,
  canTransitionRefundStatus,
  isTerminalOrRefundedPaymentStatus,
} from "../modules/payment/services/payment-state-machine";

describe("RZP-002 — Payment, Attempt & Refund State Machine", () => {
  describe("Payment status transitions", () => {
    it("allows valid forward payment lifecycle transitions", () => {
      expect(canTransitionPaymentStatus("pending", "processing")).toBe(true);
      expect(canTransitionPaymentStatus("pending", "successful")).toBe(true);
      expect(canTransitionPaymentStatus("pending", "failed")).toBe(true);
      expect(canTransitionPaymentStatus("processing", "successful")).toBe(true);
      expect(canTransitionPaymentStatus("successful", "partially_refunded")).toBe(true);
      expect(canTransitionPaymentStatus("successful", "refunded")).toBe(true);
      expect(canTransitionPaymentStatus("partially_refunded", "refunded")).toBe(true);
    });

    it("rejects regressions from successful, partially_refunded, and refunded", () => {
      expect(() => assertValidPaymentTransition("successful", "failed")).toThrow(ConflictError);
      expect(() => assertValidPaymentTransition("successful", "pending")).toThrow(ConflictError);
      expect(() => assertValidPaymentTransition("partially_refunded", "successful")).toThrow(
        ConflictError
      );
      expect(() => assertValidPaymentTransition("refunded", "successful")).toThrow(ConflictError);
      expect(() => assertValidPaymentTransition("refunded", "partially_refunded")).toThrow(
        ConflictError
      );

      try {
        assertValidPaymentTransition("refunded", "successful");
      } catch (err) {
        expect(err).toMatchObject({
          statusCode: 409,
          code: ApiPaymentCode.INVALID_PAYMENT_STATE_TRANSITION,
        });
      }
    });

    it("requires authoritative reconciliation for failed -> successful and retry/reconcile for failed -> pending", () => {
      expect(canTransitionPaymentStatus("failed", "successful")).toBe(false);
      expect(
        canTransitionPaymentStatus("failed", "successful", { viaAuthoritativeReconciliation: true })
      ).toBe(true);

      expect(canTransitionPaymentStatus("failed", "pending")).toBe(false);
      expect(canTransitionPaymentStatus("failed", "pending", { viaRetry: true })).toBe(true);
    });

    it("identifies terminal or refunded statuses accurately", () => {
      expect(isTerminalOrRefundedPaymentStatus("refunded")).toBe(true);
      expect(isTerminalOrRefundedPaymentStatus("partially_refunded")).toBe(true);
      expect(isTerminalOrRefundedPaymentStatus("successful")).toBe(false);
      expect(isTerminalOrRefundedPaymentStatus("pending")).toBe(false);
    });
  });

  describe("Refund status transitions", () => {
    it("allows valid refund progression and blocks terminal regressions", () => {
      expect(canTransitionRefundStatus("intent", "pending")).toBe(true);
      expect(canTransitionRefundStatus("intent", "ambiguous")).toBe(true);
      expect(canTransitionRefundStatus("ambiguous", "processed")).toBe(true);
      expect(canTransitionRefundStatus("pending", "processed")).toBe(true);
      expect(canTransitionRefundStatus("pending", "failed")).toBe(true);

      expect(() => assertValidRefundTransition("processed", "failed")).toThrow(ConflictError);
      expect(() => assertValidRefundTransition("processed", "pending")).toThrow(ConflictError);
      expect(() => assertValidRefundTransition("failed", "processed")).toThrow(ConflictError);
    });
  });

  describe("PaymentAttempt status transitions", () => {
    it("validates attempt lifecycle and requires reconciliation for late capture", () => {
      expect(canTransitionAttemptStatus("created", "authorized")).toBe(true);
      expect(canTransitionAttemptStatus("authorized", "captured")).toBe(true);
      expect(canTransitionAttemptStatus("created", "unknown")).toBe(true);
      expect(canTransitionAttemptStatus("unknown", "captured")).toBe(true);

      expect(canTransitionAttemptStatus("superseded", "captured")).toBe(false);
      expect(
        canTransitionAttemptStatus("superseded", "captured", {
          viaAuthoritativeReconciliation: true,
        })
      ).toBe(true);
      expect(canTransitionAttemptStatus("failed", "captured")).toBe(false);
      expect(
        canTransitionAttemptStatus("failed", "captured", { viaAuthoritativeReconciliation: true })
      ).toBe(true);

      expect(() => assertValidAttemptTransition("captured", "failed")).toThrow(ConflictError);
    });
  });
});

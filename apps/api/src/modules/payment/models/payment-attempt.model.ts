import mongoose, { Document, Schema, Types } from "mongoose";
import { PaymentAttemptStatus, PaymentProvider, PaymentVerificationStatus } from "@veyora/types";

export interface IPaymentAttempt extends Document {
  _id: Types.ObjectId;
  attemptId: string;
  paymentId: Types.ObjectId;
  orderId: Types.ObjectId;
  orderNumber: string;
  attemptNumber: number;
  provider: PaymentProvider;
  gatewayOrderId?: string | null;
  gatewayPaymentId?: string | null;
  amount: number;
  amountSubunits: number;
  currency: string;
  status: PaymentAttemptStatus;
  verificationStatus: PaymentVerificationStatus;
  idempotencyKey?: string | null;
  supersededByAttemptId?: string | null;
  duplicateCaptureDetected: boolean;
  failureCode?: string | null;
  failureDescription?: string | null;
  providerMetadata: Record<string, unknown>;
  createdAt: Date;
  updatedAt: Date;
}

const paymentAttemptSchema = new Schema<IPaymentAttempt>(
  {
    attemptId: {
      type: String,
      required: true,
      unique: true,
      trim: true,
      index: true,
    },
    paymentId: {
      type: Schema.Types.ObjectId,
      ref: "Payment",
      required: true,
      index: true,
    },
    orderId: {
      type: Schema.Types.ObjectId,
      ref: "Order",
      required: true,
      index: true,
    },
    orderNumber: {
      type: String,
      required: true,
      uppercase: true,
      trim: true,
    },
    attemptNumber: {
      type: Number,
      required: true,
      min: 1,
    },
    provider: {
      type: String,
      enum: ["razorpay", "stripe", "cod"],
      default: "razorpay",
      required: true,
    },
    gatewayOrderId: {
      type: String,
      default: null,
      trim: true,
    },
    gatewayPaymentId: {
      type: String,
      default: null,
      trim: true,
    },
    amount: {
      type: Number,
      required: true,
      min: 0,
    },
    amountSubunits: {
      type: Number,
      required: true,
      min: 1,
    },
    currency: {
      type: String,
      required: true,
      uppercase: true,
      default: "INR",
    },
    status: {
      type: String,
      enum: ["created", "authorized", "captured", "failed", "unknown", "superseded"],
      default: "created",
      index: true,
    },
    verificationStatus: {
      type: String,
      enum: [
        "unverified",
        "pending_verification",
        "verification_required",
        "verified",
        "failed",
        "unknown",
      ],
      default: "unverified",
    },
    idempotencyKey: {
      type: String,
      default: null,
      trim: true,
    },
    supersededByAttemptId: {
      type: String,
      default: null,
    },
    duplicateCaptureDetected: {
      type: Boolean,
      default: false,
    },
    failureCode: {
      type: String,
      default: null,
    },
    failureDescription: {
      type: String,
      default: null,
    },
    providerMetadata: {
      type: Schema.Types.Mixed,
      default: {},
    },
  },
  {
    timestamps: true,
  }
);

paymentAttemptSchema.index({ orderId: 1, attemptNumber: 1 }, { unique: true });
paymentAttemptSchema.index(
  { gatewayOrderId: 1 },
  { unique: true, partialFilterExpression: { gatewayOrderId: { $type: "string" } } }
);
paymentAttemptSchema.index(
  { gatewayPaymentId: 1 },
  { unique: true, partialFilterExpression: { gatewayPaymentId: { $type: "string" } } }
);
paymentAttemptSchema.index(
  { orderId: 1, idempotencyKey: 1 },
  { unique: true, partialFilterExpression: { idempotencyKey: { $type: "string" } } }
);
paymentAttemptSchema.index({ status: 1, createdAt: -1 });

export const PaymentAttempt = mongoose.model<IPaymentAttempt>(
  "PaymentAttempt",
  paymentAttemptSchema
);

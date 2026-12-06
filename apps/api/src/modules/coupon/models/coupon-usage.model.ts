import mongoose, { Document, Schema, Types } from "mongoose";

export interface ICouponUsage extends Document {
  _id: Types.ObjectId;
  couponId: Types.ObjectId;
  couponCode: string;
  orderId?: Types.ObjectId | null;
  orderNumber?: string | null;
  userId?: Types.ObjectId | null;
  customerEmail: string;
  discountAmount: number;
  orderTotal: number;
  status: "reserved" | "applied" | "reverted" | "expired";
  reservedAt?: Date | null;
  expiresAt?: Date | null;
  nextAttemptAt?: Date | null;
  deferCount: number;
  appliedAt?: Date | null;
  revertedAt?: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

const couponUsageSchema = new Schema<ICouponUsage>(
  {
    couponId: {
      type: Schema.Types.ObjectId,
      ref: "Coupon",
      required: true,
      index: true,
    },
    couponCode: {
      type: String,
      required: true,
      uppercase: true,
      trim: true,
      index: true,
    },
    orderId: {
      type: Schema.Types.ObjectId,
      ref: "Order",
      default: null,
      index: true,
    },
    orderNumber: {
      type: String,
      default: null,
      uppercase: true,
      trim: true,
    },
    userId: {
      type: Schema.Types.ObjectId,
      ref: "User",
      default: null,
      index: true,
    },
    customerEmail: {
      type: String,
      required: true,
      lowercase: true,
      trim: true,
      index: true,
    },
    discountAmount: {
      type: Number,
      required: true,
      min: 0,
    },
    orderTotal: {
      type: Number,
      required: true,
      min: 0,
    },
    status: {
      type: String,
      enum: ["reserved", "applied", "reverted", "expired"],
      default: "applied",
      index: true,
    },
    reservedAt: {
      type: Date,
      default: null,
    },
    expiresAt: {
      type: Date,
      default: null,
      index: true,
    },
    nextAttemptAt: {
      type: Date,
      default: null,
      index: true,
    },
    deferCount: {
      type: Number,
      default: 0,
      min: 0,
    },
    appliedAt: {
      type: Date,
      default: null,
    },
    revertedAt: {
      type: Date,
      default: null,
    },
  },
  {
    timestamps: true,
  }
);

couponUsageSchema.index(
  { couponId: 1, orderId: 1 },
  {
    unique: true,
    partialFilterExpression: { orderId: { $type: "objectId" } },
  }
);
couponUsageSchema.index({ status: 1, expiresAt: 1, nextAttemptAt: 1 });

export const CouponUsage: mongoose.Model<ICouponUsage> =
  (mongoose.models.CouponUsage as mongoose.Model<ICouponUsage>) ||
  mongoose.model<ICouponUsage>("CouponUsage", couponUsageSchema);

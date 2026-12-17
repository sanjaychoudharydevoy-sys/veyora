import { Schema, model, Document } from "mongoose";

export interface IGuestOrderRecovery extends Document {
  orderNumber: string;
  email: string;
  otpHash: string;
  attempts: number;
  maxAttempts: number;
  expiresAt: Date;
  createdAt: Date;
  updatedAt: Date;
}

const guestOrderRecoverySchema = new Schema<IGuestOrderRecovery>(
  {
    orderNumber: {
      type: String,
      required: true,
      uppercase: true,
      trim: true,
      index: true,
    },
    email: {
      type: String,
      required: true,
      lowercase: true,
      trim: true,
      index: true,
    },
    otpHash: {
      type: String,
      required: true,
    },
    attempts: {
      type: Number,
      default: 0,
    },
    maxAttempts: {
      type: Number,
      default: 5,
    },
    expiresAt: {
      type: Date,
      required: true,
      index: { expires: 0 },
    },
  },
  {
    timestamps: true,
  }
);

guestOrderRecoverySchema.index({ orderNumber: 1, email: 1 }, { unique: true });

export const GuestOrderRecovery = model<IGuestOrderRecovery>(
  "GuestOrderRecovery",
  guestOrderRecoverySchema
);

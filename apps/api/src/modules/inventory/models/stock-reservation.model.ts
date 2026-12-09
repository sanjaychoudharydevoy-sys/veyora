import mongoose, { Schema, Document, Types } from "mongoose";
import crypto from "node:crypto";
import { StockReservationStatus } from "@veyora/types";

export interface IStockReservation extends Document {
  _id: Types.ObjectId;
  reservationId: string;
  inventoryId: Types.ObjectId;
  productId: Types.ObjectId;
  variantId?: Types.ObjectId | null;
  sku: string;
  referenceId: string;
  quantity: number;
  status: StockReservationStatus;
  releasedAt?: Date | null;
  committedAt?: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

const stockReservationSchema = new Schema<IStockReservation>(
  {
    reservationId: {
      type: String,
      required: true,
      unique: true,
      default: () => `res_${crypto.randomUUID().replace(/-/g, "")}`,
    },
    inventoryId: {
      type: Schema.Types.ObjectId,
      ref: "Inventory",
      required: true,
    },
    productId: {
      type: Schema.Types.ObjectId,
      ref: "Product",
      required: true,
    },
    variantId: {
      type: Schema.Types.ObjectId,
      default: null,
    },
    sku: {
      type: String,
      required: true,
      uppercase: true,
      trim: true,
    },
    referenceId: {
      type: String,
      required: true,
      trim: true,
    },
    quantity: {
      type: Number,
      required: true,
      min: 1,
    },
    status: {
      type: String,
      enum: ["reserved", "released", "committed"],
      required: true,
      default: "reserved",
    },
    releasedAt: {
      type: Date,
      default: null,
    },
    committedAt: {
      type: Date,
      default: null,
    },
  },
  {
    timestamps: true,
  }
);

// Enforces per-reference-per-SKU reservation ownership and idempotency at DB level
stockReservationSchema.index({ referenceId: 1, sku: 1 }, { unique: true });
stockReservationSchema.index({ inventoryId: 1, status: 1 });
stockReservationSchema.index({ status: 1, createdAt: 1 });

export const StockReservation: mongoose.Model<IStockReservation> =
  (mongoose.models.StockReservation as mongoose.Model<IStockReservation>) ||
  mongoose.model<IStockReservation>("StockReservation", stockReservationSchema);

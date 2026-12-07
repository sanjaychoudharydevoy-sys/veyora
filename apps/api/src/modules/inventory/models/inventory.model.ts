import mongoose, { Document, Schema } from "mongoose";
import { InventoryStatus } from "@veyora/types";

export interface IInventory extends Document {
  _id: mongoose.Types.ObjectId;
  productId: mongoose.Types.ObjectId;
  productTitle: string;
  variantId?: mongoose.Types.ObjectId | null;
  variantName?: string;
  sku: string;
  onHand: number;
  reserved: number;
  available: number;
  lowStockThreshold: number;
  status: InventoryStatus;
  trackQuantity: boolean;
  createdAt: Date;
  updatedAt: Date;
}

const inventorySchema = new Schema<IInventory>(
  {
    productId: {
      type: Schema.Types.ObjectId,
      ref: "Product",
      required: true,
      index: true,
    },
    productTitle: {
      type: String,
      required: true,
      trim: true,
    },
    variantId: {
      type: Schema.Types.ObjectId,
      default: null,
      index: true,
    },
    variantName: {
      type: String,
      trim: true,
    },
    sku: {
      type: String,
      required: true,
      unique: true,
      uppercase: true,
      trim: true,
    },
    onHand: {
      type: Number,
      required: true,
      default: 0,
      min: 0,
    },
    reserved: {
      type: Number,
      required: true,
      default: 0,
      min: 0,
    },
    lowStockThreshold: {
      type: Number,
      required: true,
      default: 5,
      min: 0,
    },
    status: {
      type: String,
      enum: ["in_stock", "low_stock", "out_of_stock"],
      default: "in_stock",
      index: true,
    },
    trackQuantity: {
      type: Boolean,
      default: true,
    },
  },
  {
    timestamps: true,
    toJSON: { virtuals: true },
    toObject: { virtuals: true },
  }
);

// Virtual for available stock
inventorySchema.virtual("available").get(function () {
  return Math.max(0, this.onHand - this.reserved);
});

export function computeInventoryStatus(
  onHand: number,
  reserved: number,
  lowStockThreshold: number
): "in_stock" | "low_stock" | "out_of_stock" {
  const available = Math.max(0, onHand - reserved);
  if (available <= 0) {
    return "out_of_stock";
  }
  if (available <= lowStockThreshold) {
    return "low_stock";
  }
  return "in_stock";
}

// Pre-save lifecycle hook to calculate inventory status
inventorySchema.pre("save", function (next) {
  this.status = computeInventoryStatus(this.onHand, this.reserved, this.lowStockThreshold);
  next();
});

export const Inventory: mongoose.Model<IInventory> =
  (mongoose.models.Inventory as mongoose.Model<IInventory>) ||
  mongoose.model<IInventory>("Inventory", inventorySchema);

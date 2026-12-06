import { Schema, model, Document } from "mongoose";

export interface ISetting extends Document {
  key: string;
  storeName: string;
  currency: string;
  freeShippingThreshold: number;
  standardShippingFee: number;
  expressShippingFee: number;
  taxRate: number;
  taxInclusive: boolean;
  enableExpress: boolean;
  createdAt: Date;
  updatedAt: Date;
}

const settingSchema = new Schema<ISetting>(
  {
    key: {
      type: String,
      required: true,
      unique: true,
      default: "global_settings",
      index: true,
    },
    storeName: {
      type: String,
      required: true,
      default: "Veyora Fashion Atelier",
    },
    currency: {
      type: String,
      required: true,
      default: "INR",
    },
    freeShippingThreshold: {
      type: Number,
      required: true,
      default: 150,
    },
    standardShippingFee: {
      type: Number,
      required: true,
      default: 15,
    },
    expressShippingFee: {
      type: Number,
      required: true,
      default: 25,
    },
    taxRate: {
      type: Number,
      required: true,
      default: 0.08,
      min: 0,
      max: 1,
    },
    taxInclusive: {
      type: Boolean,
      required: true,
      default: false,
    },
    enableExpress: {
      type: Boolean,
      required: true,
      default: true,
    },
  },
  {
    timestamps: true,
  }
);

export const Setting = model<ISetting>("Setting", settingSchema);

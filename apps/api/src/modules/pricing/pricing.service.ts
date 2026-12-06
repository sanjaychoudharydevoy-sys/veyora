import mongoose from "mongoose";
import { PricingSnapshotDto } from "@veyora/types";
import { BadRequestError } from "@veyora/utils";
import { Setting } from "../system/models/setting.model";

export interface PricingLineItem {
  productId: string;
  categoryId?: string;
  unitPrice: number;
  quantity: number;
}

export interface PricingConfigSnapshot {
  currency: string;
  freeShippingThreshold: number;
  standardShippingFee: number;
  expressShippingFee: number;
  taxRate: number;
  taxInclusive: boolean;
  enableExpress: boolean;
}

export interface CanonicalPricingInput {
  items: PricingLineItem[];
  shippingMethod?: "standard" | "express";
  coupon?: {
    code: string;
    discountType: "percentage" | "fixed";
    discountAmount: number;
  } | null;
  shippingOverride?: number;
  configOverride?: Partial<PricingConfigSnapshot>;
}

export interface CanonicalPricingResult {
  currency: string;
  subtotalPaise: number;
  discountPaise: number;
  shippingPaise: number;
  taxPaise: number;
  totalPaise: number;
  subtotal: number;
  discount: number;
  shippingCost: number;
  tax: number;
  total: number;
  freeShippingThreshold: number;
  amountToFreeShipping: number;
  taxRate: number;
  taxInclusive: boolean;
  snapshot: PricingSnapshotDto;
}

export const DEFAULT_PRICING_CONFIG: PricingConfigSnapshot = {
  currency: "INR",
  freeShippingThreshold: 150,
  standardShippingFee: 15,
  expressShippingFee: 25,
  taxRate: 0.08,
  taxInclusive: false,
  enableExpress: true,
};

/**
 * Converts a rupee amount into integer minor units (paise) using deterministic rounding.
 */
export function toPaise(amount: number): number {
  if (!Number.isFinite(amount)) {
    throw new BadRequestError(
      "Monetary amount must be a finite number.",
      undefined,
      "INVALID_AMOUNT"
    );
  }
  return Math.round(amount * 100);
}

/**
 * Converts integer minor units (paise) back to standard 2-decimal INR representation.
 */
export function fromPaise(paise: number): number {
  return Math.round(paise) / 100;
}

export class PricingService {
  /**
   * Loads persisted store pricing configuration from MongoDB `Setting` when available,
   * falling back to documented system defaults if no settings document has been created.
   */
  public async getPricingConfig(
    override?: Partial<PricingConfigSnapshot>
  ): Promise<PricingConfigSnapshot> {
    let dbSetting: Partial<PricingConfigSnapshot> | null = null;
    try {
      if (mongoose.connection.readyState === 1 && typeof Setting?.findOne === "function") {
        const doc = await Setting.findOne({ key: "global_settings" });
        if (doc) {
          dbSetting = {
            currency: doc.currency?.startsWith("INR") ? "INR" : doc.currency || "INR",
            freeShippingThreshold:
              typeof doc.freeShippingThreshold === "number"
                ? doc.freeShippingThreshold
                : DEFAULT_PRICING_CONFIG.freeShippingThreshold,
            standardShippingFee:
              typeof doc.standardShippingFee === "number"
                ? doc.standardShippingFee
                : DEFAULT_PRICING_CONFIG.standardShippingFee,
            expressShippingFee:
              typeof doc.expressShippingFee === "number"
                ? doc.expressShippingFee
                : DEFAULT_PRICING_CONFIG.expressShippingFee,
            taxRate: typeof doc.taxRate === "number" ? doc.taxRate : DEFAULT_PRICING_CONFIG.taxRate,
            taxInclusive:
              typeof doc.taxInclusive === "boolean"
                ? doc.taxInclusive
                : DEFAULT_PRICING_CONFIG.taxInclusive,
            enableExpress:
              typeof doc.enableExpress === "boolean"
                ? doc.enableExpress
                : DEFAULT_PRICING_CONFIG.enableExpress,
          };
        }
      }
    } catch {
      // Non-fatal in isolated unit tests without DB connection; uses explicit defaults
    }

    return {
      ...DEFAULT_PRICING_CONFIG,
      ...dbSetting,
      ...override,
    };
  }

  /**
   * Canonical server-side pricing calculation in integer minor units (paise).
   */
  public calculate(
    input: CanonicalPricingInput,
    config: PricingConfigSnapshot = DEFAULT_PRICING_CONFIG
  ): CanonicalPricingResult {
    const shippingMethod = input.shippingMethod || "standard";

    if (shippingMethod === "express" && !config.enableExpress) {
      throw new BadRequestError(
        "Express shipping is currently disabled.",
        undefined,
        "SHIPPING_METHOD_DISABLED"
      );
    }

    let subtotalPaise = 0;
    for (const item of input.items) {
      if (!Number.isInteger(item.quantity) || item.quantity < 1 || item.quantity > 1000) {
        throw new BadRequestError(
          `Invalid item quantity (${item.quantity}).`,
          undefined,
          "INVALID_QUANTITY"
        );
      }
      if (!Number.isFinite(item.unitPrice) || item.unitPrice < 0) {
        throw new BadRequestError(
          `Invalid item unit price (${item.unitPrice}).`,
          undefined,
          "INVALID_PRICE"
        );
      }
      const unitPaise = toPaise(item.unitPrice);
      subtotalPaise += unitPaise * item.quantity;
    }

    // Clamp discount so it never exceeds subtotal and never becomes negative
    const requestedDiscountPaise = input.coupon
      ? Math.max(0, toPaise(input.coupon.discountAmount))
      : 0;
    const discountPaise = Math.min(subtotalPaise, requestedDiscountPaise);
    const discountedSubtotalPaise = Math.max(0, subtotalPaise - discountPaise);

    // Shipping calculation
    const thresholdPaise = Math.max(0, toPaise(config.freeShippingThreshold));
    let shippingPaise = 0;
    if (typeof input.shippingOverride === "number") {
      shippingPaise = Math.max(0, toPaise(input.shippingOverride));
    } else if (discountedSubtotalPaise === 0) {
      shippingPaise = 0;
    } else if (shippingMethod === "express") {
      shippingPaise = Math.max(0, toPaise(config.expressShippingFee));
    } else {
      shippingPaise =
        discountedSubtotalPaise >= thresholdPaise
          ? 0
          : Math.max(0, toPaise(config.standardShippingFee));
    }

    // Tax calculation (explicit inclusive vs exclusive)
    const taxRate = Math.max(0, Math.min(1, config.taxRate));
    let taxPaise = 0;
    if (discountedSubtotalPaise > 0 && taxRate > 0) {
      taxPaise = config.taxInclusive
        ? Math.round((discountedSubtotalPaise * taxRate) / (1 + taxRate))
        : Math.round(discountedSubtotalPaise * taxRate);
    }

    const totalPaise = config.taxInclusive
      ? Math.max(0, discountedSubtotalPaise + shippingPaise)
      : Math.max(0, discountedSubtotalPaise + shippingPaise + taxPaise);

    const amountToFreeShippingPaise = Math.max(0, thresholdPaise - discountedSubtotalPaise);

    const subtotal = fromPaise(subtotalPaise);
    const discount = fromPaise(discountPaise);
    const shippingCost = fromPaise(shippingPaise);
    const tax = fromPaise(taxPaise);
    const total = fromPaise(totalPaise);

    const snapshot: PricingSnapshotDto = {
      currency: config.currency,
      itemsSubtotal: subtotal,
      couponDiscount: discount,
      couponCode: input.coupon?.code,
      couponDiscountType: input.coupon?.discountType,
      shippingCost,
      freeShippingThreshold: config.freeShippingThreshold,
      taxRate,
      taxInclusive: config.taxInclusive,
      taxAmount: tax,
      totalPayable: total,
      computedAt: new Date().toISOString(),
    };

    return {
      currency: config.currency,
      subtotalPaise,
      discountPaise,
      shippingPaise,
      taxPaise,
      totalPaise,
      subtotal,
      discount,
      shippingCost,
      tax,
      total,
      freeShippingThreshold: config.freeShippingThreshold,
      amountToFreeShipping: fromPaise(amountToFreeShippingPaise),
      taxRate,
      taxInclusive: config.taxInclusive,
      snapshot,
    };
  }
}

export const pricingService = new PricingService();

import mongoose from "mongoose";
import { PricingSnapshotDto } from "@veyora/types";
import { AppError, BadRequestError } from "@veyora/utils";
import { env } from "../../config/env";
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
  constructor(private readonly injectedConfig?: PricingConfigSnapshot) {}

  /**
   * Loads persisted store pricing configuration from MongoDB `Setting`.
   * - Production/staging/development never substitute defaults when MongoDB is not connected (throws 503).
   * - Never substitutes defaults on database query failure (throws 503).
   * - Fails with 422 PRICING_CONFIGURATION_MISSING when MongoDB is connected and no valid Setting exists.
   * - Permits injected testConfig or isolated test-env defaults only in `NODE_ENV === "test"`.
   */
  public async getPricingConfig(
    override?: Partial<PricingConfigSnapshot>,
    options?: { enforceConnectedDb?: boolean }
  ): Promise<PricingConfigSnapshot> {
    if (this.injectedConfig) {
      return { ...this.injectedConfig, ...override };
    }

    if (mongoose.connection.readyState !== 1) {
      if (env.NODE_ENV === "test" && !options?.enforceConnectedDb) {
        return {
          ...DEFAULT_PRICING_CONFIG,
          ...override,
        };
      }

      throw new AppError({
        message: "Pricing configuration database is unavailable.",
        statusCode: 503,
        code: "PRICING_INFRASTRUCTURE_UNAVAILABLE",
      });
    }

    let doc;
    try {
      doc = await Setting.findOne({ key: "global_settings" });
    } catch (err) {
      throw new AppError({
        message: "Pricing configuration service is temporarily unavailable.",
        statusCode: 503,
        code: "PRICING_INFRASTRUCTURE_UNAVAILABLE",
        cause: err,
      });
    }

    if (
      !doc ||
      typeof doc.freeShippingThreshold !== "number" ||
      typeof doc.standardShippingFee !== "number" ||
      typeof doc.expressShippingFee !== "number" ||
      typeof doc.taxRate !== "number"
    ) {
      throw new AppError({
        message:
          "Store pricing, shipping, and tax configuration is missing or incomplete. Please configure Store Settings.",
        statusCode: 422,
        code: "PRICING_CONFIGURATION_MISSING",
      });
    }

    const currency = doc.currency?.toUpperCase().startsWith("INR") ? "INR" : doc.currency;
    if (
      !currency ||
      doc.taxRate < 0 ||
      doc.taxRate > 1 ||
      doc.freeShippingThreshold < 0 ||
      doc.standardShippingFee < 0 ||
      doc.expressShippingFee < 0 ||
      typeof doc.taxInclusive !== "boolean" ||
      typeof doc.enableExpress !== "boolean"
    ) {
      throw new AppError({
        message: "Store pricing configuration contains invalid bounds.",
        statusCode: 422,
        code: "PRICING_CONFIGURATION_INVALID",
      });
    }

    return {
      currency,
      freeShippingThreshold: doc.freeShippingThreshold,
      standardShippingFee: doc.standardShippingFee,
      expressShippingFee: doc.expressShippingFee,
      taxRate: doc.taxRate,
      taxInclusive: doc.taxInclusive,
      enableExpress: doc.enableExpress,
      ...override,
    };
  }

  /**
   * Canonical server-side pricing calculation in integer minor units (paise).
   */
  public calculate(
    input: CanonicalPricingInput,
    config: PricingConfigSnapshot
  ): CanonicalPricingResult {
    if (!config) {
      throw new AppError({
        message: "Explicit pricing configuration is required.",
        statusCode: 422,
        code: "PRICING_CONFIGURATION_MISSING",
      });
    }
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

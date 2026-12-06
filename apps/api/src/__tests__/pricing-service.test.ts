import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  PricingService,
  DEFAULT_PRICING_CONFIG,
  toPaise,
  fromPaise,
} from "../modules/pricing/pricing.service";
import { CouponService } from "../modules/coupon/services/coupon.service";
import { Coupon } from "../modules/coupon/models/coupon.model";
import { CouponUsage } from "../modules/coupon/models/coupon-usage.model";
import mongoose from "mongoose";

describe("PricingService — Canonical Server-Side Paise Arithmetic", () => {
  const pricing = new PricingService();

  it("converts between INR and integer paise deterministically", () => {
    expect(toPaise(19.99)).toBe(1999);
    expect(toPaise(0.1 + 0.2)).toBe(30);
    expect(fromPaise(1999)).toBe(19.99);
  });

  it("calculates exclusive tax, standard shipping below threshold, and free shipping above threshold", () => {
    const belowThreshold = pricing.calculate(
      {
        items: [{ productId: "p1", unitPrice: 100, quantity: 1 }],
        shippingMethod: "standard",
      },
      DEFAULT_PRICING_CONFIG
    );
    expect(belowThreshold.subtotal).toBe(100);
    expect(belowThreshold.shippingCost).toBe(15);
    expect(belowThreshold.tax).toBe(8);
    expect(belowThreshold.total).toBe(123);
    expect(belowThreshold.amountToFreeShipping).toBe(50);

    const aboveThreshold = pricing.calculate(
      {
        items: [{ productId: "p1", unitPrice: 200, quantity: 1 }],
        shippingMethod: "standard",
      },
      DEFAULT_PRICING_CONFIG
    );
    expect(aboveThreshold.shippingCost).toBe(0);
    expect(aboveThreshold.tax).toBe(16);
    expect(aboveThreshold.total).toBe(216);
    expect(aboveThreshold.amountToFreeShipping).toBe(0);
  });

  it("supports tax-inclusive pricing without double-adding tax to total", () => {
    const inclusive = pricing.calculate(
      {
        items: [{ productId: "p1", unitPrice: 108, quantity: 1 }],
        shippingMethod: "standard",
      },
      {
        ...DEFAULT_PRICING_CONFIG,
        freeShippingThreshold: 100,
        taxRate: 0.08,
        taxInclusive: true,
      }
    );

    expect(inclusive.subtotal).toBe(108);
    expect(inclusive.tax).toBe(8);
    expect(inclusive.shippingCost).toBe(0);
    expect(inclusive.total).toBe(108);
    expect(inclusive.snapshot.taxInclusive).toBe(true);
  });

  it("prevents negative totals when discount exceeds subtotal and handles zero-priced items", () => {
    const overDiscounted = pricing.calculate(
      {
        items: [{ productId: "p1", unitPrice: 100, quantity: 1 }],
        coupon: { code: "BIG150", discountType: "fixed", discountAmount: 150 },
      },
      DEFAULT_PRICING_CONFIG
    );
    expect(overDiscounted.discount).toBe(100);
    expect(overDiscounted.shippingCost).toBe(0);
    expect(overDiscounted.tax).toBe(0);
    expect(overDiscounted.total).toBe(0);

    const zeroPriced = pricing.calculate(
      {
        items: [{ productId: "p-gift", unitPrice: 0, quantity: 2 }],
      },
      DEFAULT_PRICING_CONFIG
    );
    expect(zeroPriced.subtotal).toBe(0);
    expect(zeroPriced.total).toBe(0);
  });

  it("rejects disabled express shipping, negative prices, and invalid quantities", () => {
    expect(() =>
      pricing.calculate(
        {
          items: [{ productId: "p1", unitPrice: 200, quantity: 1 }],
          shippingMethod: "express",
        },
        { ...DEFAULT_PRICING_CONFIG, enableExpress: false }
      )
    ).toThrow(/disabled/i);

    expect(() =>
      pricing.calculate(
        {
          items: [{ productId: "p1", unitPrice: -10, quantity: 1 }],
        },
        DEFAULT_PRICING_CONFIG
      )
    ).toThrow();

    expect(() =>
      pricing.calculate(
        {
          items: [{ productId: "p1", unitPrice: 100, quantity: 0 }],
        },
        DEFAULT_PRICING_CONFIG
      )
    ).toThrow();
  });
});

describe("CouponService — Exact Calculation & Atomic Concurrency", () => {
  const couponService = new CouponService();

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("computes percentage, fixed, capped percentage, and clamped fixed discounts accurately", async () => {
    vi.spyOn(Coupon, "findOne").mockResolvedValueOnce({
      code: "PCT10",
      isActive: true,
      discountType: "percentage",
      discountValue: 10,
      minimumOrderAmount: 0,
      startsAt: new Date(Date.now() - 10000),
      usageCount: 0,
      customerUsage: [],
    } as never);
    const pct = await couponService.validateAndCalculateDiscount("PCT10", 2000, undefined);
    expect(pct.discountAmount).toBe(200);

    vi.spyOn(Coupon, "findOne").mockResolvedValueOnce({
      code: "FIX150",
      isActive: true,
      discountType: "fixed",
      discountValue: 150,
      minimumOrderAmount: 0,
      startsAt: new Date(Date.now() - 10000),
      usageCount: 0,
      customerUsage: [],
    } as never);
    const fix = await couponService.validateAndCalculateDiscount("FIX150", 2000, undefined);
    expect(fix.discountAmount).toBe(150);

    vi.spyOn(Coupon, "findOne").mockResolvedValueOnce({
      code: "CAP100",
      isActive: true,
      discountType: "percentage",
      discountValue: 10,
      maxDiscountAmount: 100,
      minimumOrderAmount: 0,
      startsAt: new Date(Date.now() - 10000),
      usageCount: 0,
      customerUsage: [],
    } as never);
    const capped = await couponService.validateAndCalculateDiscount("CAP100", 2000, undefined);
    expect(capped.discountAmount).toBe(100);

    vi.spyOn(Coupon, "findOne").mockResolvedValueOnce({
      code: "FIX150",
      isActive: true,
      discountType: "fixed",
      discountValue: 150,
      minimumOrderAmount: 0,
      startsAt: new Date(Date.now() - 10000),
      usageCount: 0,
      customerUsage: [],
    } as never);
    const clamped = await couponService.validateAndCalculateDiscount("FIX150", 100, undefined);
    expect(clamped.discountAmount).toBe(100);
  });

  it("rejects concurrent redemption when atomic usageLimit update returns null", async () => {
    const couponId = new mongoose.Types.ObjectId();
    const orderId = new mongoose.Types.ObjectId().toString();

    vi.spyOn(CouponUsage, "findOne").mockReturnValue({
      session: vi.fn().mockResolvedValue(null),
    } as never);
    vi.spyOn(Coupon, "findOne").mockReturnValue({
      session: vi.fn().mockResolvedValue({
        _id: couponId,
        code: "LIMITED1",
        isActive: true,
        usageLimit: 1,
        usageCount: 0,
        customerUsage: [],
      }),
    } as never);
    vi.spyOn(Coupon, "findOneAndUpdate").mockResolvedValue(null as never);

    await expect(
      couponService.recordCouponUsage("LIMITED1", {
        orderId,
        customerEmail: "patron@veyora.test",
        discountAmount: 100,
        orderTotal: 1000,
      })
    ).rejects.toMatchObject({
      statusCode: 409,
      code: "COUPON_USAGE_LIMIT_EXCEEDED",
    });
  });
});

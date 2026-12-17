/* eslint-disable @typescript-eslint/no-explicit-any */
import { createHash, randomUUID } from "node:crypto";
import mongoose, { Types } from "mongoose";
import { Address, IAddress } from "../models/address.model";
import { Order, IOrder, IOrderItem } from "../models/order.model";
import { Payment } from "../../payment/models/payment.model";
import { cartService } from "../../cart/services/cart.service";
import { Product, IProduct } from "../../catalog/models/product.model";
import { Inventory } from "../../inventory/models/inventory.model";
import { StockMovement } from "../../inventory/models/stock-movement.model";
import { StockReservation } from "../../inventory/models/stock-reservation.model";
import { inventoryService } from "../../inventory/services/inventory.service";
import { couponService } from "../../coupon/services/coupon.service";
import { CouponUsage } from "../../coupon/models/coupon-usage.model";
import { pricingService } from "../../pricing/pricing.service";
import { notificationService } from "../../notification/services/notification.service";
import { emailService } from "../../email/email.service";
import { eventPublisher } from "../../../infrastructure/events/event-publisher";
import { guestOrderRecoveryService } from "./guest-order-recovery.service";
import {
  AddressDto,
  CreateAddressPayload,
  UpdateAddressPayload,
  OrderDto,
  OrderStatus,
  CheckoutValidationDto,
  ShippingMethodOption,
  AdminOrderListQuery,
  PaginatedOrdersDto,
  ApiCheckoutCode,
  ApiOrderCode,
} from "@veyora/types";
import { CreateOrderCheckoutInput } from "@veyora/validators";
import {
  AppError,
  BadRequestError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
  UnauthorizedError,
  logger,
} from "@veyora/utils";
import { env } from "../../../config/env";

/**
 * Strict Order Lifecycle State Machine
 */
export function computeStatus(
  onHand: number,
  reserved: number,
  lowStockThreshold: number
): "in_stock" | "low_stock" | "out_of_stock" {
  const available = Math.max(0, onHand - reserved);
  if (available <= 0) return "out_of_stock";
  if (available <= lowStockThreshold) return "low_stock";
  return "in_stock";
}

const VALID_STATUS_TRANSITIONS: Record<OrderStatus, OrderStatus[]> = {
  pending: ["confirmed", "cancelled"],
  confirmed: ["processing", "cancelled"],
  processing: ["shipped", "cancelled"],
  shipped: ["delivered", "refund_pending"],
  delivered: ["refund_pending"],
  refund_pending: ["refunded", "delivered"],
  cancelled: [], // Terminal
  refunded: [], // Terminal
};

export class CheckoutService {
  private async runInCheckoutTransaction<T>(
    operation: (session?: mongoose.ClientSession) => Promise<T>,
    onTransactionMode?: (usedTransaction: boolean) => void
  ): Promise<{ result: T; usedTransaction: boolean }> {
    const requiresTransaction = env.NODE_ENV === "production" || env.NODE_ENV === "staging";

    if (mongoose.connection.readyState === 1 && typeof mongoose.startSession === "function") {
      let txSession: mongoose.ClientSession | null = null;
      try {
        txSession = await mongoose.startSession();
        let result!: T;
        await txSession.withTransaction(async () => {
          onTransactionMode?.(true);
          result = await operation(txSession!);
        });
        return { result, usedTransaction: true };
      } catch (txErr) {
        const msg = txErr instanceof Error ? txErr.message : String(txErr);
        if (msg.includes("Transaction numbers are only allowed on a replica set")) {
          if (requiresTransaction) {
            throw new AppError({
              message:
                "MongoDB replica-set transactions are required for checkout financial writes.",
              statusCode: 503,
              code: "CHECKOUT_TRANSACTION_UNAVAILABLE",
              cause: txErr,
            });
          }
          logger.warn(
            "CHECKOUT",
            "MongoDB standalone topology detected in non-deployed environment; running checkout without multi-document transaction."
          );
          onTransactionMode?.(false);
          const result = await operation(undefined);
          return { result, usedTransaction: false };
        }
        throw txErr;
      } finally {
        if (txSession) {
          await txSession.endSession();
        }
      }
    }

    if (requiresTransaction) {
      throw new AppError({
        message: "Database connection unavailable for transactional checkout.",
        statusCode: 503,
        code: "CHECKOUT_TRANSACTION_UNAVAILABLE",
      });
    }

    onTransactionMode?.(false);
    const result = await operation(undefined);
    return { result, usedTransaction: false };
  }

  public toAddressDto(doc: IAddress): AddressDto {
    return {
      id: doc._id.toString(),
      userId: doc.userId ? doc.userId.toString() : undefined,
      guestId: doc.guestId || undefined,
      firstName: doc.firstName,
      lastName: doc.lastName,
      street: doc.street,
      apartment: doc.apartment,
      city: doc.city,
      state: doc.state,
      postalCode: doc.postalCode,
      country: doc.country,
      phone: doc.phone,
      isDefault: doc.isDefault,
      createdAt: doc.createdAt?.toISOString(),
      updatedAt: doc.updatedAt?.toISOString(),
    };
  }

  public toOrderDto(doc: IOrder): OrderDto {
    return {
      id: doc._id.toString(),
      orderNumber: doc.orderNumber,
      userId: doc.userId ? doc.userId.toString() : undefined,
      guestId: doc.guestId || undefined,
      customerEmail: doc.customerEmail,
      customerName: doc.customerName,
      items: doc.items.map((i) => ({
        id: i.id,
        productId: i.productId.toString(),
        variantId: i.variantId ? i.variantId.toString() : undefined,
        title: i.title,
        sku: i.sku,
        price: i.price,
        quantity: i.quantity,
        subtotal: i.subtotal,
        image: i.image,
        color: i.color,
        size: i.size,
      })),
      shippingAddress: {
        id: "shipping",
        firstName: doc.shippingAddress.firstName,
        lastName: doc.shippingAddress.lastName,
        street: doc.shippingAddress.street,
        apartment: doc.shippingAddress.apartment,
        city: doc.shippingAddress.city,
        state: doc.shippingAddress.state,
        postalCode: doc.shippingAddress.postalCode,
        country: doc.shippingAddress.country,
        phone: doc.shippingAddress.phone,
        isDefault: false,
      },
      billingAddress: {
        id: "billing",
        firstName: doc.billingAddress.firstName,
        lastName: doc.billingAddress.lastName,
        street: doc.billingAddress.street,
        apartment: doc.billingAddress.apartment,
        city: doc.billingAddress.city,
        state: doc.billingAddress.state,
        postalCode: doc.billingAddress.postalCode,
        country: doc.billingAddress.country,
        phone: doc.billingAddress.phone,
        isDefault: false,
      },
      shippingMethod: doc.shippingMethod,
      shippingCost: doc.shippingCost,
      subtotal: doc.subtotal,
      discount: doc.discount,
      tax: doc.tax,
      total: doc.total,
      couponCode: doc.couponCode || undefined,
      pricingSnapshot: doc.pricingSnapshot || undefined,
      status: doc.status,
      idempotencyKey: doc.idempotencyKey || undefined,
      customerNote: doc.customerNote || undefined,
      statusHistory: (doc.statusHistory || []).map((h) => ({
        fromStatus: h.fromStatus,
        toStatus: h.toStatus,
        changedBy: h.changedBy || undefined,
        role: h.role || undefined,
        reason: h.reason || undefined,
        timestamp: h.timestamp instanceof Date ? h.timestamp.toISOString() : String(h.timestamp),
      })),
      tracking: doc.tracking
        ? {
            carrier: doc.tracking.carrier || undefined,
            trackingNumber: doc.tracking.trackingNumber || undefined,
            trackingUrl: doc.tracking.trackingUrl || undefined,
            estimatedDeliveryDate: doc.tracking.estimatedDeliveryDate || undefined,
            shippedAt: doc.tracking.shippedAt ? doc.tracking.shippedAt.toISOString() : undefined,
            deliveredAt: doc.tracking.deliveredAt
              ? doc.tracking.deliveredAt.toISOString()
              : undefined,
          }
        : undefined,
      cancelReason: doc.cancelReason || undefined,
      cancelledAt: doc.cancelledAt ? doc.cancelledAt.toISOString() : undefined,
      createdAt: doc.createdAt
        ? doc.createdAt instanceof Date
          ? doc.createdAt.toISOString()
          : new Date(doc.createdAt).toISOString()
        : new Date().toISOString(),
      updatedAt: doc.updatedAt
        ? doc.updatedAt instanceof Date
          ? doc.updatedAt.toISOString()
          : new Date(doc.updatedAt).toISOString()
        : new Date().toISOString(),
    };
  }

  // ==========================================
  // 1. ADDRESS MANAGEMENT
  // ==========================================

  public async listAddresses(userId?: string, guestId?: string): Promise<AddressDto[]> {
    const query: Record<string, any> = {};
    if (userId && mongoose.Types.ObjectId.isValid(userId)) {
      query.userId = new Types.ObjectId(userId);
    } else if (guestId) {
      query.guestId = guestId;
    } else {
      return [];
    }

    const addresses = await Address.find(query).sort({ isDefault: -1, createdAt: -1 });
    return addresses.map((a) => this.toAddressDto(a));
  }

  public async createAddress(
    userId: string | undefined,
    guestId: string | undefined,
    payload: CreateAddressPayload
  ): Promise<AddressDto> {
    const isUser = Boolean(userId && mongoose.Types.ObjectId.isValid(userId));

    if (payload.isDefault) {
      const filter: Record<string, any> = {};
      if (isUser) {
        filter.userId = new Types.ObjectId(userId);
      } else {
        filter.guestId = guestId;
      }
      await Address.updateMany(filter, { $set: { isDefault: false } });
    } else {
      const filter: Record<string, any> = {};
      if (isUser) {
        filter.userId = new Types.ObjectId(userId);
      } else {
        filter.guestId = guestId;
      }
      const count = await Address.countDocuments(filter);
      if (count === 0) {
        payload.isDefault = true;
      }
    }

    const address = new Address({
      userId: isUser ? new Types.ObjectId(userId) : null,
      guestId: !isUser && guestId ? guestId : null,
      firstName: payload.firstName.trim(),
      lastName: payload.lastName.trim(),
      street: payload.street.trim(),
      apartment: payload.apartment?.trim() || null,
      city: payload.city.trim(),
      state: payload.state.trim(),
      postalCode: payload.postalCode.trim(),
      country: payload.country.trim(),
      phone: payload.phone?.trim() || null,
      isDefault: Boolean(payload.isDefault),
    });

    await address.save();
    return this.toAddressDto(address);
  }

  public async updateAddress(
    userId: string | undefined,
    guestId: string | undefined,
    addressId: string,
    payload: UpdateAddressPayload
  ): Promise<AddressDto> {
    if (!mongoose.Types.ObjectId.isValid(addressId)) {
      throw new NotFoundError("Address not found.", undefined, "CUSTOMER_ADDRESS_NOT_FOUND");
    }

    const address = await Address.findById(addressId);
    if (!address) {
      throw new NotFoundError("Address not found.", undefined, "CUSTOMER_ADDRESS_NOT_FOUND");
    }

    this.assertAddressOwnership(address, userId, guestId, "edit");

    if (payload.isDefault) {
      const filter: Record<string, any> = {};
      if (userId && mongoose.Types.ObjectId.isValid(userId)) {
        filter.userId = new Types.ObjectId(userId);
      } else {
        filter.guestId = guestId;
      }
      await Address.updateMany(filter, { $set: { isDefault: false } });
    }

    Object.assign(address, payload);
    await address.save();
    return this.toAddressDto(address);
  }

  public async deleteAddress(
    userId: string | undefined,
    guestId: string | undefined,
    addressId: string
  ): Promise<void> {
    if (!mongoose.Types.ObjectId.isValid(addressId)) {
      throw new NotFoundError("Address not found.", undefined, "CUSTOMER_ADDRESS_NOT_FOUND");
    }

    const address = await Address.findById(addressId);
    if (!address) {
      throw new NotFoundError("Address not found.", undefined, "CUSTOMER_ADDRESS_NOT_FOUND");
    }

    this.assertAddressOwnership(address, userId, guestId, "delete");

    await Address.deleteOne({ _id: address._id });
  }

  private assertAddressOwnership(
    address: { userId?: Types.ObjectId | null; guestId?: string | null },
    userId: string | undefined,
    guestId: string | undefined,
    action: "edit" | "delete"
  ): void {
    const isOwner = userId
      ? Boolean(address.userId && address.userId.toString() === userId)
      : Boolean(guestId && !address.userId && address.guestId === guestId);

    if (!isOwner) {
      throw new BadRequestError(
        `You are not authorized to ${action} this address.`,
        undefined,
        "CUSTOMER_ADDRESS_UNAUTHORIZED"
      );
    }
  }

  public async setDefaultAddress(
    userId: string | undefined,
    guestId: string | undefined,
    addressId: string
  ): Promise<AddressDto> {
    return this.updateAddress(userId, guestId, addressId, { isDefault: true });
  }

  // ==========================================
  // 2. CHECKOUT SUMMARY & VALIDATION
  // ==========================================

  public async validateCheckout(
    userId?: string,
    guestId?: string,
    shippingMethod: "standard" | "express" = "standard"
  ): Promise<CheckoutValidationDto> {
    const cart = await cartService.getCart(userId, guestId);
    const warnings: string[] = [...(cart.warnings || [])];

    let isValid = cart.items.length > 0;

    for (const item of cart.items) {
      if (!item.isAvailable) {
        isValid = false;
        warnings.push(`${item.title} is currently out of stock or unavailable.`);
      } else if (item.maxStock !== undefined && item.quantity > item.maxStock) {
        isValid = false;
        warnings.push(
          `${item.title} requested quantity (${item.quantity}) exceeds available stock (${item.maxStock}).`
        );
      }
    }

    const pricingConfig = await pricingService.getPricingConfig();
    const standardPricing = pricingService.calculate(
      {
        items: cart.items.map((i) => ({
          productId: i.productId,
          unitPrice: i.price,
          quantity: i.quantity,
        })),
        shippingMethod: "standard",
        coupon:
          cart.totals.discount > 0
            ? {
                code: cart.couponCode || "APPLIED",
                discountType: "fixed",
                discountAmount: cart.totals.discount,
              }
            : null,
      },
      pricingConfig
    );

    const activePricing =
      shippingMethod === "express" && pricingConfig.enableExpress
        ? pricingService.calculate(
            {
              items: cart.items.map((i) => ({
                productId: i.productId,
                unitPrice: i.price,
                quantity: i.quantity,
              })),
              shippingMethod: "express",
              coupon:
                cart.totals.discount > 0
                  ? {
                      code: cart.couponCode || "APPLIED",
                      discountType: "fixed",
                      discountAmount: cart.totals.discount,
                    }
                  : null,
            },
            pricingConfig
          )
        : standardPricing;

    const shippingOptions: ShippingMethodOption[] = [
      {
        id: "standard",
        name: "Standard Delivery",
        description:
          standardPricing.shippingCost === 0
            ? "Complimentary standard shipping"
            : "Standard shipping",
        price: standardPricing.shippingCost,
        estimatedDays: "",
      },
    ];

    if (pricingConfig.enableExpress) {
      shippingOptions.push({
        id: "express",
        name: "Express Delivery",
        description: "Priority express shipping",
        price: pricingConfig.expressShippingFee,
        estimatedDays: "",
      });
    }

    const adjustedTotals = {
      ...cart.totals,
      shipping: activePricing.shippingCost,
      estimatedTax: activePricing.tax,
      total: activePricing.total,
      currency: activePricing.currency,
      taxRate: activePricing.taxRate,
      taxInclusive: activePricing.taxInclusive,
    };

    return {
      isValid,
      items: cart.items,
      totals: adjustedTotals,
      shippingOptions,
      warnings,
    };
  }

  // ==========================================
  // 3. ORDER CREATION (CHECKOUT EXECUTION)
  // ==========================================

  public async createOrder(
    userId: string | undefined,
    guestId: string | undefined,
    input: CreateOrderCheckoutInput
  ): Promise<OrderDto> {
    const ownerKey =
      userId && mongoose.Types.ObjectId.isValid(userId)
        ? `user:${userId}`
        : guestId
          ? `guest:${guestId}`
          : null;
    const cleanIdempotencyKey = input.idempotencyKey ? input.idempotencyKey.trim() : null;

    // 1. Load authoritative server cart and compute canonical request fingerprint
    const cartDoc = await cartService.getOrCreateCart(userId, guestId);

    // 2. Scoped Idempotency Check (preliminary fast-path)
    if (cleanIdempotencyKey && ownerKey) {
      const existingOrder = await Order.findOne({
        ownerKey,
        idempotencyKey: cleanIdempotencyKey,
      });
      if (existingOrder) {
        if (cartDoc.items && cartDoc.items.length > 0) {
          const incomingFingerprint = this.buildCheckoutFingerprint(ownerKey, input, cartDoc);
          if (
            existingOrder.requestFingerprint &&
            existingOrder.requestFingerprint !== incomingFingerprint
          ) {
            throw new ConflictError(
              "Idempotency key has already been used with different checkout parameters.",
              undefined,
              "CHECKOUT_IDEMPOTENCY_CONFLICT"
            );
          }
        }
        if (
          mongoose.connection.readyState === 1 &&
          existingOrder.status === "pending" &&
          existingOrder.couponCode
        ) {
          const existingUsage = await CouponUsage.findOne({
            orderId: existingOrder._id,
            couponCode: existingOrder.couponCode,
            status: { $in: ["reserved", "applied"] },
          });
          if (!existingUsage) {
            await couponService.reserveCouponUsage(existingOrder.couponCode, {
              orderId: existingOrder._id.toString(),
              orderNumber: existingOrder.orderNumber,
              userId: existingOrder.userId?.toString(),
              customerEmail: existingOrder.customerEmail,
              discountAmount: existingOrder.discount,
              orderTotal: existingOrder.subtotal,
            });
          }
        }
        return this.toOrderDto(existingOrder);
      }
    }

    // 3. Cart verification: cannot checkout an empty cart
    if (!cartDoc.items || cartDoc.items.length === 0) {
      throw new BadRequestError(
        "Cannot place order with an empty shopping bag.",
        undefined,
        ApiCheckoutCode.CHECKOUT_CART_EMPTY
      );
    }

    // 3. Batch fetch products and inventory to strictly validate on backend
    const productIds = cartDoc.items.map((i) => i.productId);
    const products = await Product.find({ _id: { $in: productIds } });
    const productMap = new Map<string, IProduct>();
    for (const p of products) {
      productMap.set(p._id.toString(), p);
    }

    const orderItems: IOrderItem[] = [];
    const pricingLineItems: {
      productId: string;
      categoryId?: string;
      unitPrice: number;
      quantity: number;
    }[] = [];
    const pendingStockReservations: {
      productId: Types.ObjectId;
      variantId: Types.ObjectId | null;
      title: string;
      sku: string;
      quantity: number;
      trackQuantity: boolean;
      hasInventoryDoc: boolean;
    }[] = [];

    for (const item of cartDoc.items) {
      const product = productMap.get(item.productId.toString());
      if (!product || product.status !== "active") {
        throw new BadRequestError(
          `Product "${item.sku}" is no longer available.`,
          undefined,
          ApiCheckoutCode.CHECKOUT_PRODUCT_UNAVAILABLE
        );
      }

      let variant = null;
      if (item.variantId) {
        variant = product.variants.find(
          (v) => (v as any)._id?.toString() === item.variantId?.toString() || v.sku === item.sku
        );
        if (!variant) {
          throw new BadRequestError(
            `Garment variant "${item.sku}" is no longer available.`,
            undefined,
            ApiCheckoutCode.CHECKOUT_PRODUCT_UNAVAILABLE
          );
        }
      }

      // Live server unit price
      const livePrice = variant ? variant.price : product.price;

      // Available stock verification
      let availableStock = 0;
      let inventoryDoc: any = null;

      if (product.trackQuantity) {
        const invQuery: Record<string, any> = { productId: product._id };
        if (item.variantId) {
          invQuery.variantId = item.variantId;
        } else {
          invQuery.variantId = null;
        }

        inventoryDoc = await Inventory.findOne(invQuery);
        if (inventoryDoc) {
          availableStock = Math.max(0, inventoryDoc.onHand - inventoryDoc.reserved);
        } else {
          availableStock = variant ? variant.stock : product.stock;
        }

        if (item.quantity > availableStock) {
          if (availableStock <= 0) {
            throw new ConflictError(
              `Garment "${product.title}" (${item.sku}) is currently out of stock.`,
              undefined,
              ApiCheckoutCode.CHECKOUT_PRODUCT_UNAVAILABLE
            );
          }
          throw new ConflictError(
            `Insufficient stock for "${product.title}" (${item.sku}). Only ${availableStock} units remaining.`,
            undefined,
            ApiCheckoutCode.CHECKOUT_INSUFFICIENT_STOCK
          );
        }
      }

      const itemSubtotal = Math.round(livePrice * item.quantity * 100) / 100;
      pricingLineItems.push({
        productId: product._id.toString(),
        categoryId: product.categoryId ? product.categoryId.toString() : undefined,
        unitPrice: livePrice,
        quantity: item.quantity,
      });

      orderItems.push({
        id: randomUUID(),
        productId: product._id,
        variantId: variant && (variant as any)._id ? (variant as any)._id : null,
        title: product.title,
        sku: variant ? variant.sku : product.sku,
        price: livePrice,
        quantity: item.quantity,
        subtotal: itemSubtotal,
        image: variant?.image || product.images?.[0]?.url || "",
        color: variant?.color || "",
        size: variant?.size || "",
        stockAllocationSource: !product.trackQuantity
          ? ("untracked" as const)
          : inventoryDoc
            ? ("inventory" as const)
            : ("legacy_product" as const),
      });

      // 4. Queue atomic stock reservation to execute inside the checkout transaction
      if (product.trackQuantity) {
        pendingStockReservations.push({
          productId: product._id,
          variantId: variant && (variant as any)._id ? (variant as any)._id : null,
          title: product.title,
          sku: variant ? variant.sku : product.sku,
          quantity: item.quantity,
          trackQuantity: true,
          hasInventoryDoc: Boolean(inventoryDoc),
        });
      }
    }

    // 5. Re-validate coupon against live items and calculate canonical pricing via PricingService
    // Legacy discountPercent without a persisted couponCode is intentionally ignored.
    const pricingConfig = await pricingService.getPricingConfig();
    let couponInfo: {
      code: string;
      discountType: "percentage" | "fixed";
      discountAmount: number;
    } | null = null;

    if (cartDoc.couponCode) {
      const couponValidation = await couponService.validateAndCalculateDiscount(
        cartDoc.couponCode,
        undefined,
        pricingLineItems.map((li) => ({
          productId: li.productId,
          categoryId: li.categoryId,
          price: li.unitPrice,
          quantity: li.quantity,
        })),
        { userId, email: input.customerEmail }
      );
      couponInfo = {
        code: couponValidation.code,
        discountType: couponValidation.discountType,
        discountAmount: couponValidation.discountAmount,
      };
    }

    const pricing = pricingService.calculate(
      {
        items: pricingLineItems,
        shippingMethod: input.shippingMethod,
        coupon: couponInfo,
      },
      pricingConfig
    );

    const subtotal = pricing.subtotal;
    const discount = pricing.discount;
    const shippingCost = pricing.shippingCost;
    const tax = pricing.tax;
    const total = pricing.total;

    // 6. Generate Human-Friendly Order Number
    const randomDigits = Math.floor(100000 + Math.random() * 900000);
    const orderNumber = `VY-ORD-${randomDigits}`;

    // 7. Resolve Billing Address
    const shippingAddress = {
      firstName: (
        input.shippingAddress.firstName ||
        input.customerName.split(" ")[0] ||
        "Patron"
      ).trim(),
      lastName: (
        input.shippingAddress.lastName ||
        input.customerName.split(" ").slice(1).join(" ") ||
        ""
      ).trim(),
      street: input.shippingAddress.street.trim(),
      apartment: input.shippingAddress.apartment?.trim() || "",
      city: input.shippingAddress.city.trim(),
      state: input.shippingAddress.state.trim(),
      postalCode: input.shippingAddress.postalCode.trim(),
      country: input.shippingAddress.country.trim(),
      phone: input.shippingAddress.phone?.trim() || "",
    };

    const billingAddress =
      input.sameAsShipping || !input.billingAddress
        ? shippingAddress
        : {
            firstName: (input.billingAddress.firstName || shippingAddress.firstName).trim(),
            lastName: (input.billingAddress.lastName || shippingAddress.lastName).trim(),
            street: input.billingAddress.street.trim(),
            apartment: input.billingAddress.apartment?.trim() || "",
            city: input.billingAddress.city.trim(),
            state: input.billingAddress.state.trim(),
            postalCode: input.billingAddress.postalCode.trim(),
            country: input.billingAddress.country.trim(),
            phone: input.billingAddress.phone?.trim() || "",
          };

    const initialHistory = [
      {
        fromStatus: undefined,
        toStatus: "pending" as OrderStatus,
        changedBy: userId || guestId || "patron",
        role: "customer",
        reason: "Order successfully placed via atelier checkout",
        timestamp: new Date(),
      },
    ];

    const requestFingerprint = this.buildCheckoutFingerprint(ownerKey, input, cartDoc);

    const order = new Order({
      orderNumber,
      userId: userId && mongoose.Types.ObjectId.isValid(userId) ? new Types.ObjectId(userId) : null,
      guestId: !userId && guestId ? guestId : null,
      ownerKey,
      customerEmail: input.customerEmail.toLowerCase().trim(),
      customerName: input.customerName.trim(),
      items: orderItems,
      shippingAddress,
      billingAddress,
      shippingMethod: input.shippingMethod,
      shippingCost,
      subtotal,
      discount,
      tax,
      total,
      couponCode: cartDoc.couponCode || null,
      pricingSnapshot: pricing.snapshot,
      status: "pending",
      statusHistory: initialHistory,
      tracking: {},
      idempotencyKey: cleanIdempotencyKey,
      requestFingerprint,
      customerNote: input.customerNote || null,
    });

    const persistCheckoutTransaction = async (session?: mongoose.ClientSession): Promise<void> => {
      // Aggregate duplicate SKUs in cart and sort deterministically by SKU to prevent lock-order deadlocks
      const aggregatedReservations = Array.from(
        pendingStockReservations
          .reduce((map, item) => {
            if (!item.trackQuantity) return map;
            const key = `${item.productId.toString()}::${item.variantId?.toString() || "null"}::${item.sku.toUpperCase()}`;
            const existing = map.get(key);
            if (existing) {
              existing.quantity += item.quantity;
            } else {
              map.set(key, { ...item });
            }
            return map;
          }, new Map<string, (typeof pendingStockReservations)[number]>())
          .values()
      ).sort((a, b) => a.sku.localeCompare(b.sku));

      const useReservationLedger =
        mongoose.connection.readyState === 1 ||
        Boolean(
          (StockReservation.create as any)?.mock ||
          (StockReservation.create as any)?._isMockFunction
        );

      for (const stockItem of aggregatedReservations) {
        if (!stockItem.trackQuantity) continue;

        if (stockItem.hasInventoryDoc) {
          const updatedInv = await Inventory.findOneAndUpdate(
            {
              productId: stockItem.productId,
              variantId: stockItem.variantId ?? null,
              $expr: {
                $gte: [{ $subtract: ["$onHand", "$reserved"] }, stockItem.quantity],
              },
            },
            { $inc: { reserved: stockItem.quantity } },
            { new: true, session }
          );

          if (!updatedInv) {
            throw new ConflictError(
              `Insufficient stock for "${stockItem.title}" (${stockItem.sku}).`,
              undefined,
              ApiCheckoutCode.CHECKOUT_INSUFFICIENT_STOCK
            );
          }

          const computedStatus = computeStatus(
            updatedInv.onHand,
            updatedInv.reserved,
            updatedInv.lowStockThreshold ?? 5
          );
          if (updatedInv.status !== computedStatus && typeof Inventory.updateOne === "function") {
            await Inventory.updateOne(
              { _id: updatedInv._id },
              { $set: { status: computedStatus } },
              { session }
            );
          }

          const orderRef = order._id.toString();
          const normalizedSku = updatedInv.sku.toUpperCase();

          if (useReservationLedger) {
            await StockReservation.create(
              [
                {
                  inventoryId: updatedInv._id,
                  productId: stockItem.productId,
                  variantId: updatedInv.variantId || null,
                  sku: normalizedSku,
                  referenceId: orderRef,
                  quantity: stockItem.quantity,
                  status: "reserved",
                },
              ],
              { session }
            );
          }

          const newReserved = updatedInv.reserved;
          const prevReserved = Math.max(0, newReserved - stockItem.quantity);
          await StockMovement.create(
            [
              {
                inventoryId: updatedInv._id,
                productId: stockItem.productId,
                variantId: updatedInv.variantId || null,
                sku: normalizedSku,
                type: "reservation",
                quantity: stockItem.quantity,
                previousOnHand: updatedInv.onHand,
                newOnHand: updatedInv.onHand,
                previousReserved: prevReserved,
                newReserved,
                reason: `Customer Order Checkout (${input.customerEmail})`,
                referenceId: orderRef,
                operationKey: `reserve:${orderRef}:${normalizedSku}`,
                userId:
                  userId && mongoose.Types.ObjectId.isValid(userId)
                    ? new Types.ObjectId(userId)
                    : null,
                userName: input.customerName,
              },
            ],
            { session }
          );
        } else {
          const updatedProduct = stockItem.variantId
            ? await Product.findOneAndUpdate(
                {
                  _id: stockItem.productId,
                  variants: {
                    $elemMatch: {
                      _id: stockItem.variantId,
                      stock: { $gte: stockItem.quantity },
                    },
                  },
                },
                {
                  $inc: {
                    stock: -stockItem.quantity,
                    "variants.$.stock": -stockItem.quantity,
                  },
                },
                { new: true, session }
              )
            : await Product.findOneAndUpdate(
                {
                  _id: stockItem.productId,
                  stock: { $gte: stockItem.quantity },
                },
                { $inc: { stock: -stockItem.quantity } },
                { new: true, session }
              );

          if (!updatedProduct) {
            throw new ConflictError(
              `Insufficient stock for "${stockItem.title}" (${stockItem.sku}).`,
              undefined,
              ApiCheckoutCode.CHECKOUT_INSUFFICIENT_STOCK
            );
          }
        }
      }

      await order.save({ session });
      if (mongoose.connection.readyState === 1 && cartDoc.couponCode) {
        await couponService.reserveCouponUsage(
          cartDoc.couponCode,
          {
            orderId: order._id.toString(),
            orderNumber: order.orderNumber,
            userId,
            customerEmail: input.customerEmail,
            discountAmount: discount,
            orderTotal: subtotal,
          },
          session
        );
      }
    };

    let committedWithTransaction = false;
    try {
      const txResult = await this.runInCheckoutTransaction(persistCheckoutTransaction, (usedTx) => {
        committedWithTransaction = usedTx;
      });
      committedWithTransaction = txResult.usedTransaction;
    } catch (saveErr: any) {
      // Only run compensating cleanup if we executed outside a MongoDB transaction
      // (a failed transaction already rolled back inventory, movements, order, and coupon).
      if (!committedWithTransaction) {
        const msg = saveErr instanceof Error ? saveErr.message : String(saveErr);
        const isTxUnavailable =
          saveErr?.code === "CHECKOUT_TRANSACTION_UNAVAILABLE" ||
          msg.includes("Transaction numbers are only allowed on a replica set");
        if (!isTxUnavailable) {
          await this.releaseOrderStock(
            order,
            "Order/coupon reservation failure rollback",
            userId || guestId || "system"
          ).catch(() => undefined);
          await Order.deleteOne({ _id: order._id }).catch(() => undefined);
        }
      }

      // Handle concurrent duplicate-key race on { ownerKey, idempotencyKey }
      if (saveErr?.code === 11000 && cleanIdempotencyKey && ownerKey) {
        const racedOrder = await Order.findOne({
          ownerKey,
          idempotencyKey: cleanIdempotencyKey,
        });
        if (racedOrder) {
          if (
            racedOrder.requestFingerprint &&
            racedOrder.requestFingerprint !== requestFingerprint
          ) {
            throw new ConflictError(
              "Idempotency key has already been used with different checkout parameters.",
              undefined,
              "CHECKOUT_IDEMPOTENCY_CONFLICT"
            );
          }
          if (
            mongoose.connection.readyState === 1 &&
            racedOrder.status === "pending" &&
            racedOrder.couponCode
          ) {
            const existingUsage = await CouponUsage.findOne({
              orderId: racedOrder._id,
              couponCode: racedOrder.couponCode,
              status: { $in: ["reserved", "applied"] },
            });
            if (!existingUsage) {
              await couponService.reserveCouponUsage(racedOrder.couponCode, {
                orderId: racedOrder._id.toString(),
                orderNumber: racedOrder.orderNumber,
                userId: racedOrder.userId?.toString(),
                customerEmail: racedOrder.customerEmail,
                discountAmount: racedOrder.discount,
                orderTotal: racedOrder.subtotal,
              });
            }
          }
          return this.toOrderDto(racedOrder);
        }
      }

      throw saveErr;
    }

    // 9. Cart is intentionally preserved while order is pending payment;
    //    it is cleared only after authoritative payment confirmation.

    // 10. Real-time Notification & Background Jobs
    try {
      if (order.userId) {
        await notificationService.createNotification({
          userId: order.userId.toString(),
          type: "order",
          title: "Order Placed Successfully",
          message: `Your reservation #${order.orderNumber} has been received and is being prepared by the Atelier.`,
          actionUrl: `/orders/${order._id.toString()}`,
          idempotencyKey: `order-placed:${order._id.toString()}`,
        });
      }

      await emailService.sendOrderConfirmation(
        order._id.toString(),
        order.orderNumber,
        order.customerEmail,
        order.total,
        order.customerName
      );

      eventPublisher.publishOrderUpdate(
        {
          id: order._id.toString(),
          orderNumber: order.orderNumber,
          status: order.status,
          userId: order.userId?.toString(),
          total: order.total,
        },
        "created"
      );
    } catch {
      // Non-critical background event handling should not fail order placement
    }

    return this.toOrderDto(order);
  }

  // ==========================================
  // 4. ORDER QUERIES & ADMIN MANAGEMENT
  // ==========================================

  public async getOrderById(
    orderIdOrNumber: string,
    userId?: string,
    guestId?: string,
    isAdmin = false,
    recoveryToken?: string
  ): Promise<OrderDto> {
    const isObjectId = mongoose.Types.ObjectId.isValid(orderIdOrNumber);
    const query: Record<string, any> = isObjectId
      ? {
          $or: [
            { _id: new Types.ObjectId(orderIdOrNumber) },
            { orderNumber: orderIdOrNumber.toUpperCase() },
          ],
        }
      : { orderNumber: orderIdOrNumber.toUpperCase() };

    const order = await Order.findOne(query);
    if (!order) {
      throw new NotFoundError(
        "Order not found with specified identifier.",
        undefined,
        ApiOrderCode.ORDER_NOT_FOUND
      );
    }

    if (!isAdmin) {
      if (order.userId) {
        if (!userId || order.userId.toString() !== userId) {
          throw new NotFoundError("Order not found.", undefined, ApiOrderCode.ORDER_NOT_FOUND);
        }
      } else {
        const hasGuestMatch = Boolean(guestId && order.guestId && order.guestId === guestId);
        const recoveryClaims = recoveryToken
          ? guestOrderRecoveryService.verifyRecoveryToken(recoveryToken)
          : null;
        const hasRecoveryMatch = Boolean(
          recoveryClaims &&
          recoveryClaims.orderId === order._id.toString() &&
          recoveryClaims.email === order.customerEmail.toLowerCase()
        );

        if (!hasGuestMatch && !hasRecoveryMatch) {
          throw new NotFoundError("Order not found.", undefined, ApiOrderCode.ORDER_NOT_FOUND);
        }
      }
    }

    return this.toOrderDto(order);
  }

  /**
   * Idempotently claim eligible guest orders (userId === null) onto an authenticated
   * customer account based on verified email, active signed guest session, or recovery token.
   */
  public async claimGuestOrders(
    user: { id: string; email: string; isEmailVerified?: boolean },
    options?: { guestId?: string; orderNumber?: string; recoveryToken?: string }
  ): Promise<{ claimedCount: number; orders: OrderDto[] }> {
    if (!user.id || !mongoose.Types.ObjectId.isValid(user.id)) {
      throw new UnauthorizedError("Authentication required to claim orders.");
    }

    if (user.isEmailVerified === false) {
      throw new ForbiddenError(
        "Please verify your email address before claiming guest orders.",
        undefined,
        "EMAIL_NOT_VERIFIED"
      );
    }

    const cleanEmail = user.email.trim().toLowerCase();
    const ownershipMatchers: Record<string, any>[] = [{ customerEmail: cleanEmail }];

    if (options?.guestId) {
      ownershipMatchers.push({ guestId: options.guestId });
    }

    if (options?.recoveryToken) {
      const claims = guestOrderRecoveryService.verifyRecoveryToken(options.recoveryToken);
      if (
        claims &&
        claims.email === cleanEmail &&
        mongoose.Types.ObjectId.isValid(claims.orderId)
      ) {
        ownershipMatchers.push({ _id: new Types.ObjectId(claims.orderId) });
      }
    }

    const filter: Record<string, any> = {
      userId: null,
      $or: ownershipMatchers,
    };

    if (options?.orderNumber) {
      filter.orderNumber = options.orderNumber.trim().toUpperCase();
    }

    const eligibleOrders = await Order.find(filter);
    if (eligibleOrders.length === 0) {
      return { claimedCount: 0, orders: [] };
    }

    const eligibleIds = eligibleOrders.map((o) => o._id);
    const updateResult = await Order.updateMany(
      { _id: { $in: eligibleIds }, userId: null },
      { $set: { userId: new Types.ObjectId(user.id) } }
    );

    const claimedOrders = await Order.find({
      _id: { $in: eligibleIds },
      userId: new Types.ObjectId(user.id),
    }).sort({ createdAt: -1 });

    logger.info("ORDER_CLAIMED", "Guest orders claimed by authenticated customer", {
      userId: user.id,
      claimedCount: updateResult.modifiedCount ?? claimedOrders.length,
    });

    return {
      claimedCount: updateResult.modifiedCount ?? claimedOrders.length,
      orders: claimedOrders.map((o) => this.toOrderDto(o)),
    };
  }

  public async listOrders(userId?: string, guestId?: string): Promise<OrderDto[]> {
    const query: Record<string, any> = {};
    if (userId && mongoose.Types.ObjectId.isValid(userId)) {
      query.userId = new Types.ObjectId(userId);
    } else if (guestId) {
      query.guestId = guestId;
    } else {
      return [];
    }

    const orders = await Order.find(query).sort({ createdAt: -1 });
    return orders.map((o) => this.toOrderDto(o));
  }

  public async adminListOrders(query: AdminOrderListQuery): Promise<PaginatedOrdersDto> {
    const page = Math.max(1, query.page || 1);
    const limit = Math.min(100, Math.max(1, query.limit || 20));
    const skip = (page - 1) * limit;

    const filter: Record<string, any> = {};

    if (query.status) {
      filter.status = query.status;
    }

    if (query.search && query.search.trim()) {
      const searchRegex = new RegExp(query.search.trim(), "i");
      filter.$or = [
        { orderNumber: searchRegex },
        { customerEmail: searchRegex },
        { customerName: searchRegex },
      ];
    }

    if (query.startDate || query.endDate) {
      filter.createdAt = {};
      if (query.startDate) filter.createdAt.$gte = new Date(query.startDate);
      if (query.endDate) filter.createdAt.$lte = new Date(query.endDate);
    }

    const [orders, total] = await Promise.all([
      Order.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit),
      Order.countDocuments(filter),
    ]);

    return {
      items: orders.map((o) => this.toOrderDto(o)),
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit) || 1,
    };
  }

  // ==========================================
  // 5. STATUS TRANSITIONS & CANCELLATIONS
  // ==========================================

  public async updateOrderStatus(
    orderIdOrNumber: string,
    newStatus: OrderStatus,
    adminUser: { id: string; email?: string; role?: string },
    options?: {
      reason?: string;
      carrier?: string;
      trackingNumber?: string;
      trackingUrl?: string;
      estimatedDeliveryDate?: string;
    }
  ): Promise<OrderDto> {
    const isObjectId = mongoose.Types.ObjectId.isValid(orderIdOrNumber);
    const query: Record<string, any> = isObjectId
      ? {
          $or: [
            { _id: new Types.ObjectId(orderIdOrNumber) },
            { orderNumber: orderIdOrNumber.toUpperCase() },
          ],
        }
      : { orderNumber: orderIdOrNumber.toUpperCase() };

    const updatedOrder = await this.runInCheckoutTransaction(async (session) => {
      const order = await Order.findOne(query).session(session || null);
      if (!order) {
        throw new NotFoundError(
          "Order not found with specified identifier.",
          undefined,
          ApiOrderCode.ORDER_NOT_FOUND
        );
      }

      const currentStatus = order.status;
      if (currentStatus === newStatus) {
        return order;
      }

      const allowedNext = VALID_STATUS_TRANSITIONS[currentStatus] || [];
      if (!allowedNext.includes(newStatus)) {
        throw new BadRequestError(
          `Invalid status transition from "${currentStatus}" to "${newStatus}". Allowed transitions: [${allowedNext.join(", ")}].`,
          undefined,
          ApiOrderCode.ORDER_STATUS_INVALID
        );
      }

      const now = new Date();
      const setFields: Record<string, any> = { status: newStatus };

      if (newStatus === "cancelled") {
        setFields.cancelReason = options?.reason || "Cancelled by administrator";
        setFields.cancelledAt = now;
      }

      if (newStatus === "shipped") {
        const tracking = { ...(order.tracking || {}) };
        if (options?.carrier) tracking.carrier = options.carrier;
        if (options?.trackingNumber) tracking.trackingNumber = options.trackingNumber;
        if (options?.trackingUrl) tracking.trackingUrl = options.trackingUrl;
        if (options?.estimatedDeliveryDate)
          tracking.estimatedDeliveryDate = options.estimatedDeliveryDate;
        tracking.shippedAt = now;
        setFields.tracking = tracking;
      }

      if (newStatus === "delivered") {
        setFields.tracking = { ...(order.tracking || {}), deliveredAt: now };
      }

      const historyEntry = {
        fromStatus: currentStatus,
        toStatus: newStatus,
        changedBy: adminUser.email || adminUser.id,
        role: adminUser.role || "admin",
        reason: options?.reason || `Status updated to ${newStatus}`,
        timestamp: now,
      };

      const claimedOrder = await Order.findOneAndUpdate(
        { _id: order._id, status: currentStatus },
        {
          $set: setFields,
          $push: { statusHistory: historyEntry },
        },
        { new: true, session }
      );

      if (!claimedOrder) {
        const latest = await Order.findById(order._id).session(session || null);
        if (latest && latest.status === newStatus) {
          return latest;
        }
        throw new ConflictError(
          `Order status changed concurrently and can no longer transition to "${newStatus}".`,
          undefined,
          ApiOrderCode.ORDER_STATUS_INVALID
        );
      }

      if (newStatus === "shipped") {
        await this.commitOrderStock(claimedOrder, adminUser.id, session);
      }

      if (newStatus === "cancelled") {
        await this.releaseOrderStock(
          claimedOrder,
          options?.reason || "Admin cancelled order",
          adminUser.id,
          session
        );
      }

      if (
        mongoose.connection.readyState === 1 &&
        (newStatus === "refunded" || newStatus === "cancelled") &&
        claimedOrder.couponCode
      ) {
        await couponService.releaseCouponReservation(
          claimedOrder.couponCode,
          {
            orderId: claimedOrder._id.toString(),
            customerEmail: claimedOrder.customerEmail,
            reason: "cancelled",
          },
          session
        );
      }

      return claimedOrder;
    });

    return this.toOrderDto(updatedOrder.result);
  }

  public async cancelOrder(
    orderIdOrNumber: string,
    userId: string | undefined,
    guestId: string | undefined,
    reason?: string,
    isAdmin = false
  ): Promise<OrderDto> {
    const isObjectId = mongoose.Types.ObjectId.isValid(orderIdOrNumber);
    const query: Record<string, any> = isObjectId
      ? {
          $or: [
            { _id: new Types.ObjectId(orderIdOrNumber) },
            { orderNumber: orderIdOrNumber.toUpperCase() },
          ],
        }
      : { orderNumber: orderIdOrNumber.toUpperCase() };

    let didTransitionToCancelled = false;
    const txResult = await this.runInCheckoutTransaction(async (session) => {
      const order = await Order.findOne(query).session(session || null);
      if (!order) {
        throw new NotFoundError(
          "Order not found with specified identifier.",
          undefined,
          ApiOrderCode.ORDER_NOT_FOUND
        );
      }

      // Authorization checks
      if (!isAdmin) {
        if (order.userId) {
          if (!userId || order.userId.toString() !== userId) {
            throw new NotFoundError("Order not found.", undefined, ApiOrderCode.ORDER_NOT_FOUND);
          }
        } else if (order.guestId) {
          if (!guestId || order.guestId !== guestId) {
            throw new NotFoundError("Order not found.", undefined, ApiOrderCode.ORDER_NOT_FOUND);
          }
        } else {
          throw new NotFoundError("Order not found.", undefined, ApiOrderCode.ORDER_NOT_FOUND);
        }
      }

      // Idempotent if already cancelled
      if (order.status === "cancelled") {
        return order;
      }

      const cancellableStatuses: OrderStatus[] = isAdmin
        ? ["pending", "confirmed", "processing"]
        : ["pending", "confirmed"];

      if (!cancellableStatuses.includes(order.status)) {
        throw new BadRequestError(
          isAdmin
            ? `Cannot cancel order in terminal or unmodifiable "${order.status}" state.`
            : `Order cannot be cancelled in "${order.status}" status. Please contact atelier customer care.`,
          undefined,
          ApiOrderCode.ORDER_CANNOT_BE_CANCELLED
        );
      }

      if (!isAdmin && mongoose.connection.readyState === 1) {
        const settledPayment = await Payment.findOne({
          orderId: order._id,
          status: { $in: ["successful", "partially_refunded"] },
        }).session(session || null);

        if (settledPayment) {
          throw new ConflictError(
            "This order has already been paid. Please request a refund through support or the order refund workflow.",
            undefined,
            ApiOrderCode.ORDER_CANNOT_BE_CANCELLED
          );
        }
      }

      const now = new Date();
      const cancelReason =
        reason || (isAdmin ? "Cancelled by administrator" : "Cancelled by patron");
      const historyEntry = {
        fromStatus: order.status,
        toStatus: "cancelled" as OrderStatus,
        changedBy: userId || guestId || (isAdmin ? "administrator" : "patron"),
        role: isAdmin ? "admin" : "customer",
        reason: reason || "Order cancelled",
        timestamp: now,
      };

      const claimedOrder = await Order.findOneAndUpdate(
        { _id: order._id, status: { $in: cancellableStatuses } },
        {
          $set: {
            status: "cancelled",
            cancelReason,
            cancelledAt: now,
          },
          $push: { statusHistory: historyEntry },
        },
        { new: true, session }
      );

      if (!claimedOrder) {
        const latest = await Order.findById(order._id).session(session || null);
        if (latest && latest.status === "cancelled") {
          return latest;
        }
        throw new BadRequestError(
          `Order cannot be cancelled in "${latest?.status || order.status}" status.`,
          undefined,
          ApiOrderCode.ORDER_CANNOT_BE_CANCELLED
        );
      }

      await this.releaseOrderStock(
        claimedOrder,
        reason || "Order cancelled",
        userId || guestId || "user",
        session
      );

      if (mongoose.connection.readyState === 1 && claimedOrder.couponCode) {
        await couponService.releaseCouponReservation(
          claimedOrder.couponCode,
          {
            orderId: claimedOrder._id.toString(),
            customerEmail: claimedOrder.customerEmail,
            reason: "cancelled",
          },
          session
        );
      }

      didTransitionToCancelled = true;
      return claimedOrder;
    });

    const order = txResult.result;

    // Notify customer and publish real-time cancellation only for the request that won the transition
    if (didTransitionToCancelled) {
      try {
        if (order.userId) {
          await notificationService.createNotification({
            userId: order.userId.toString(),
            type: "order",
            title: "Order Cancelled",
            message: `Order #${order.orderNumber} has been cancelled.`,
            actionUrl: `/orders/${order._id.toString()}`,
            idempotencyKey: `order-cancelled:${order._id.toString()}:${Date.now()}`,
          });
        }

        await emailService.sendOrderCancellation(
          order._id.toString(),
          order.orderNumber,
          order.customerEmail,
          order.customerName
        );

        eventPublisher.publishOrderUpdate(
          {
            id: order._id.toString(),
            orderNumber: order.orderNumber,
            status: order.status,
            userId: order.userId?.toString(),
            total: order.total,
          },
          "cancelled"
        );
      } catch {
        // Non-critical background event
      }
    }

    return this.toOrderDto(order);
  }

  private buildCheckoutFingerprint(
    ownerKey: string | null,
    input: CreateOrderCheckoutInput,
    cartDoc?: {
      items?: { productId: any; variantId?: any; quantity: number }[];
      couponCode?: string | null;
    }
  ): string {
    const normalizedItems = (cartDoc?.items || [])
      .map((i) => ({
        productId: i.productId.toString(),
        variantId: i.variantId ? i.variantId.toString() : null,
        quantity: i.quantity,
      }))
      .sort((a, b) =>
        `${a.productId}:${a.variantId || ""}`.localeCompare(`${b.productId}:${b.variantId || ""}`)
      );

    const normalized = {
      ownerKey: ownerKey || null,
      customerEmail: input.customerEmail.toLowerCase().trim(),
      customerName: input.customerName.trim(),
      shippingMethod: input.shippingMethod,
      couponCode: cartDoc?.couponCode ? cartDoc.couponCode.trim().toUpperCase() : null,
      customerNote: input.customerNote ? input.customerNote.trim() : null,
      items: normalizedItems,
      shippingAddress: {
        firstName: (input.shippingAddress.firstName || "").trim(),
        lastName: (input.shippingAddress.lastName || "").trim(),
        street: input.shippingAddress.street.trim(),
        apartment: (input.shippingAddress.apartment || "").trim(),
        city: input.shippingAddress.city.trim(),
        state: input.shippingAddress.state.trim(),
        postalCode: input.shippingAddress.postalCode.trim(),
        country: input.shippingAddress.country.trim(),
        phone: (input.shippingAddress.phone || "").trim(),
      },
      billingAddress:
        input.sameAsShipping || !input.billingAddress
          ? { sameAsShipping: true }
          : {
              sameAsShipping: false,
              firstName: (input.billingAddress.firstName || "").trim(),
              lastName: (input.billingAddress.lastName || "").trim(),
              street: input.billingAddress.street.trim(),
              apartment: (input.billingAddress.apartment || "").trim(),
              city: input.billingAddress.city.trim(),
              state: input.billingAddress.state.trim(),
              postalCode: input.billingAddress.postalCode.trim(),
              country: input.billingAddress.country.trim(),
              phone: (input.billingAddress.phone || "").trim(),
            },
    };
    return createHash("sha256").update(JSON.stringify(normalized)).digest("hex");
  }

  private aggregateOrderItemsForStock(items: IOrderItem[]) {
    return Array.from(
      items
        .reduce(
          (map, item) => {
            const key = `${item.productId.toString()}::${item.variantId ? item.variantId.toString() : "null"}::${item.sku.toUpperCase()}`;
            const existing = map.get(key);
            if (existing) {
              existing.quantity += item.quantity;
            } else {
              map.set(key, {
                productId: item.productId,
                variantId: item.variantId || null,
                sku: item.sku.toUpperCase(),
                quantity: item.quantity,
                stockAllocationSource: item.stockAllocationSource,
              });
            }
            return map;
          },
          new Map<
            string,
            {
              productId: Types.ObjectId;
              variantId: Types.ObjectId | null;
              sku: string;
              quantity: number;
              stockAllocationSource?: "inventory" | "legacy_product" | "untracked";
            }
          >()
        )
        .values()
    ).sort((a, b) => a.sku.localeCompare(b.sku));
  }

  private assertReservationIdentity(
    reservation: {
      referenceId: string;
      sku: string;
      inventoryId: Types.ObjectId;
      productId: Types.ObjectId;
      variantId?: Types.ObjectId | null;
      quantity: number;
    },
    expected: {
      orderRef: string;
      orderNumber: string;
      sku: string;
      inventoryId: Types.ObjectId;
      productId: Types.ObjectId;
      variantId: Types.ObjectId | null;
      quantity: number;
    }
  ): void {
    const resVariantId = reservation.variantId ? reservation.variantId.toString() : null;
    const expVariantId = expected.variantId ? expected.variantId.toString() : null;

    if (
      reservation.referenceId !== expected.orderRef ||
      reservation.sku.toUpperCase() !== expected.sku.toUpperCase() ||
      reservation.inventoryId.toString() !== expected.inventoryId.toString() ||
      reservation.productId.toString() !== expected.productId.toString() ||
      resVariantId !== expVariantId ||
      reservation.quantity !== expected.quantity
    ) {
      throw new ConflictError(
        `StockReservation identity mismatch for SKU "${expected.sku}" on order "${expected.orderNumber}".`,
        undefined,
        ApiOrderCode.ORDER_STATUS_INVALID
      );
    }
  }

  private async commitOrderStock(
    order: IOrder,
    performerId: string,
    session?: mongoose.ClientSession
  ): Promise<void> {
    const orderRef = order._id.toString();
    const useReservationLedger =
      mongoose.connection.readyState === 1 ||
      Boolean(
        (StockReservation.findOne as any)?.mock ||
        (StockReservation.findOne as any)?._isMockFunction
      );

    for (const item of this.aggregateOrderItemsForStock(order.items)) {
      if (
        item.stockAllocationSource === "untracked" ||
        item.stockAllocationSource === "legacy_product"
      ) {
        // Legacy Product.stock fallback was already decremented at checkout; do not decrement again on shipment.
        continue;
      }

      if (!item.stockAllocationSource) {
        throw new ConflictError(
          `Cannot ship order "${order.orderNumber}": unknown historical stockAllocationSource for "${item.sku}". Reconcile historical order allocation before shipping.`,
          undefined,
          ApiOrderCode.ORDER_STATUS_INVALID
        );
      }

      const invQuery: Record<string, any> = {
        productId: item.productId,
        variantId: item.variantId ? item.variantId : null,
      };
      const invFind = Inventory.findOne(invQuery);
      const inventoryDoc =
        invFind && typeof (invFind as any).session === "function"
          ? await (invFind as any).session(session || null)
          : await invFind;
      if (!inventoryDoc) {
        if (useReservationLedger || item.stockAllocationSource === "inventory") {
          throw new ConflictError(
            `Cannot ship order "${order.orderNumber}": missing Inventory record for "${item.sku}".`,
            undefined,
            ApiOrderCode.ORDER_STATUS_INVALID
          );
        }
        continue;
      }

      const normalizedSku = (inventoryDoc.sku || item.sku).toUpperCase();
      if (useReservationLedger) {
        const resFind = StockReservation.findOne({ referenceId: orderRef, sku: normalizedSku });
        const existingRes =
          resFind && typeof (resFind as any).session === "function"
            ? await (resFind as any).session(session || null)
            : await resFind;

        if (!existingRes) {
          throw new ConflictError(
            `Cannot ship order "${order.orderNumber}": missing StockReservation ownership record for "${normalizedSku}".`,
            undefined,
            ApiOrderCode.ORDER_STATUS_INVALID
          );
        }
        this.assertReservationIdentity(existingRes, {
          orderRef,
          orderNumber: order.orderNumber,
          sku: normalizedSku,
          inventoryId: inventoryDoc._id,
          productId: item.productId,
          variantId: item.variantId,
          quantity: item.quantity,
        });
        if (existingRes.status === "committed") {
          continue;
        }
        if (existingRes.status === "released") {
          throw new ConflictError(
            `Cannot ship order "${order.orderNumber}": reservation for "${normalizedSku}" was already released.`,
            undefined,
            ApiOrderCode.ORDER_STATUS_INVALID
          );
        }
        const claimedRes = await StockReservation.findOneAndUpdate(
          { _id: existingRes._id, status: "reserved" },
          { $set: { status: "committed", committedAt: new Date() } },
          { new: true, session }
        );
        if (!claimedRes) {
          continue;
        }
      }

      const updatedInv = await Inventory.findOneAndUpdate(
        {
          _id: inventoryDoc._id,
          reserved: { $gte: item.quantity },
          onHand: { $gte: item.quantity },
        },
        {
          $inc: {
            onHand: -item.quantity,
            reserved: -item.quantity,
          },
        },
        { new: true, session }
      );

      if (!updatedInv) {
        throw new ConflictError(
          `Cannot commit stock for "${normalizedSku}" on order "${order.orderNumber}": insufficient reserved or on-hand stock.`,
          undefined,
          ApiOrderCode.ORDER_STATUS_INVALID
        );
      }

      const computedStatus = computeStatus(
        updatedInv.onHand,
        updatedInv.reserved,
        updatedInv.lowStockThreshold ?? 5
      );
      if (updatedInv.status !== computedStatus && typeof Inventory.updateOne === "function") {
        await Inventory.updateOne(
          { _id: updatedInv._id },
          { $set: { status: computedStatus } },
          { session }
        );
        updatedInv.status = computedStatus;
      }

      await StockMovement.create(
        [
          {
            inventoryId: updatedInv._id,
            productId: item.productId,
            variantId: updatedInv.variantId || null,
            sku: normalizedSku,
            type: "reservation_commit",
            quantity: -item.quantity,
            previousOnHand: updatedInv.onHand + item.quantity,
            newOnHand: updatedInv.onHand,
            previousReserved: updatedInv.reserved + item.quantity,
            newReserved: updatedInv.reserved,
            reason: `Order Shipped (${order.orderNumber})`,
            referenceId: orderRef,
            operationKey: `commit:${orderRef}:${normalizedSku}`,
            userId: mongoose.Types.ObjectId.isValid(performerId)
              ? new Types.ObjectId(performerId)
              : null,
            userName: order.customerName,
          },
        ],
        { session }
      );

      await inventoryService.syncProductStock(updatedInv, session);
    }

    if (typeof Order.updateOne === "function") {
      await Order.updateOne(
        { _id: order._id },
        { $set: { stockCommittedAt: new Date() } },
        { session }
      );
    }
  }

  private async restoreLegacyProductStock(
    item: {
      productId: Types.ObjectId;
      variantId: Types.ObjectId | null;
      sku: string;
      quantity: number;
    },
    order: IOrder,
    reason: string,
    performerId: string,
    session?: mongoose.ClientSession
  ): Promise<void> {
    // stockAllocationSource === "legacy_product" is authoritative: checkout already decremented
    // Product.stock / variant.stock, so cancellation must restore it even if trackQuantity was
    // disabled after checkout. If a legacy product was backfilled into Inventory after checkout,
    // restore Inventory.onHand + Product projection without touching Inventory.reserved.
    const invFind = Inventory.findOne({
      productId: item.productId,
      variantId: item.variantId ? item.variantId : null,
    });
    const backfilledInv =
      invFind && typeof (invFind as any).session === "function"
        ? await (invFind as any).session(session || null)
        : await invFind;

    if (backfilledInv) {
      const updatedInv = await Inventory.findOneAndUpdate(
        { _id: backfilledInv._id },
        { $inc: { onHand: item.quantity } },
        { new: true, session }
      );
      if (updatedInv) {
        const computedStatus = computeStatus(
          updatedInv.onHand,
          updatedInv.reserved,
          updatedInv.lowStockThreshold ?? 5
        );
        if (updatedInv.status !== computedStatus && typeof Inventory.updateOne === "function") {
          await Inventory.updateOne(
            { _id: updatedInv._id },
            { $set: { status: computedStatus } },
            { session }
          );
          updatedInv.status = computedStatus;
        }
        const orderRef = order._id.toString();
        const normalizedSku = (updatedInv.sku || item.sku).toUpperCase();
        await StockMovement.create(
          [
            {
              inventoryId: updatedInv._id,
              productId: item.productId,
              variantId: updatedInv.variantId || null,
              sku: normalizedSku,
              type: "restock",
              quantity: item.quantity,
              previousOnHand: Math.max(0, updatedInv.onHand - item.quantity),
              newOnHand: updatedInv.onHand,
              previousReserved: updatedInv.reserved,
              newReserved: updatedInv.reserved,
              reason: `Legacy Order Cancellation (${order.orderNumber}): ${reason}`,
              referenceId: orderRef,
              operationKey: `legacy-release:${orderRef}:${normalizedSku}`,
              userId: mongoose.Types.ObjectId.isValid(performerId)
                ? new Types.ObjectId(performerId)
                : null,
              userName: order.customerName,
            },
          ],
          { session }
        );
        await inventoryService.syncProductStock(updatedInv, session);
        return;
      }
    }

    if (item.variantId) {
      const updatedVariantProduct = await Product.findOneAndUpdate(
        { _id: item.productId, "variants._id": item.variantId },
        { $inc: { stock: item.quantity, "variants.$.stock": item.quantity } },
        { new: true, session }
      );
      if (!updatedVariantProduct) {
        throw new ConflictError(
          `Cannot restore legacy stock for order "${order.orderNumber}" (id=${order._id.toString()}): Product "${item.productId.toString()}" or variant "${item.variantId.toString()}" (SKU "${item.sku}") no longer exists.`,
          undefined,
          ApiOrderCode.ORDER_STATUS_INVALID
        );
      }
      return;
    }

    const updatedProduct = await Product.findOneAndUpdate(
      { _id: item.productId },
      { $inc: { stock: item.quantity } },
      { new: true, session }
    );
    if (!updatedProduct) {
      throw new ConflictError(
        `Cannot restore legacy stock for order "${order.orderNumber}" (id=${order._id.toString()}): Product "${item.productId.toString()}" (SKU "${item.sku}") no longer exists.`,
        undefined,
        ApiOrderCode.ORDER_STATUS_INVALID
      );
    }
  }

  private async releaseOrderStock(
    order: IOrder,
    reason: string,
    performerId: string,
    session?: mongoose.ClientSession
  ): Promise<void> {
    const orderRef = order._id.toString();
    const useReservationLedger =
      mongoose.connection.readyState === 1 ||
      Boolean(
        (StockReservation.findOne as any)?.mock ||
        (StockReservation.findOne as any)?._isMockFunction
      );

    for (const item of this.aggregateOrderItemsForStock(order.items)) {
      if (item.stockAllocationSource === "untracked") {
        continue;
      }

      if (item.stockAllocationSource === "legacy_product") {
        await this.restoreLegacyProductStock(item, order, reason, performerId, session);
        continue;
      }

      if (!item.stockAllocationSource) {
        throw new ConflictError(
          `Cannot release stock for order "${order.orderNumber}": unknown historical stockAllocationSource for "${item.sku}". Reconcile historical order allocation before releasing.`,
          undefined,
          ApiOrderCode.ORDER_STATUS_INVALID
        );
      }

      const invQuery: Record<string, any> = {
        productId: item.productId,
        variantId: item.variantId ? item.variantId : null,
      };
      const invFind = Inventory.findOne(invQuery);
      const inventoryDoc =
        invFind && typeof (invFind as any).session === "function"
          ? await (invFind as any).session(session || null)
          : await invFind;

      if (!inventoryDoc) {
        throw new ConflictError(
          `Cannot release stock for order "${order.orderNumber}": missing Inventory record for "${item.sku}".`,
          undefined,
          ApiOrderCode.ORDER_STATUS_INVALID
        );
      }

      const normalizedSku = (inventoryDoc.sku || item.sku).toUpperCase();
      if (useReservationLedger) {
        const resFind = StockReservation.findOne({ referenceId: orderRef, sku: normalizedSku });
        const existingRes =
          resFind && typeof (resFind as any).session === "function"
            ? await (resFind as any).session(session || null)
            : await resFind;

        if (!existingRes) {
          throw new ConflictError(
            `Cannot release stock for order "${order.orderNumber}": missing StockReservation ownership record for "${normalizedSku}".`,
            undefined,
            ApiOrderCode.ORDER_STATUS_INVALID
          );
        }
        this.assertReservationIdentity(existingRes, {
          orderRef,
          orderNumber: order.orderNumber,
          sku: normalizedSku,
          inventoryId: inventoryDoc._id,
          productId: item.productId,
          variantId: item.variantId,
          quantity: item.quantity,
        });
        if (existingRes.status === "released") {
          continue;
        }
        if (existingRes.status === "committed") {
          throw new ConflictError(
            `Cannot release stock for "${normalizedSku}": reservation already committed.`,
            undefined,
            ApiOrderCode.ORDER_STATUS_INVALID
          );
        }
        const claimedRes = await StockReservation.findOneAndUpdate(
          { _id: existingRes._id, status: "reserved" },
          { $set: { status: "released", releasedAt: new Date() } },
          { new: true, session }
        );
        if (!claimedRes) {
          continue;
        }
      }

      const updatedInv = await Inventory.findOneAndUpdate(
        { _id: inventoryDoc._id, reserved: { $gte: item.quantity } },
        { $inc: { reserved: -item.quantity } },
        { new: true, session }
      );
      if (!updatedInv) {
        throw new ConflictError(
          `Cannot release ${item.quantity} reserved units for "${normalizedSku}": insufficient reserved balance.`,
          undefined,
          ApiOrderCode.ORDER_STATUS_INVALID
        );
      }

      const computedStatus = computeStatus(
        updatedInv.onHand,
        updatedInv.reserved,
        updatedInv.lowStockThreshold ?? 5
      );
      if (updatedInv.status !== computedStatus && typeof Inventory.updateOne === "function") {
        await Inventory.updateOne(
          { _id: updatedInv._id },
          { $set: { status: computedStatus } },
          { session }
        );
      }

      await StockMovement.create(
        [
          {
            inventoryId: updatedInv._id,
            productId: item.productId,
            variantId: updatedInv.variantId || null,
            sku: normalizedSku,
            type: "reservation_release",
            quantity: -item.quantity,
            previousOnHand: updatedInv.onHand,
            newOnHand: updatedInv.onHand,
            previousReserved: updatedInv.reserved + item.quantity,
            newReserved: updatedInv.reserved,
            reason: `Order Cancellation (${order.orderNumber}): ${reason}`,
            referenceId: orderRef,
            operationKey: `release:${orderRef}:${normalizedSku}`,
            userId: mongoose.Types.ObjectId.isValid(performerId)
              ? new Types.ObjectId(performerId)
              : null,
            userName: order.customerName,
          },
        ],
        { session }
      );
    }

    if (typeof Order.updateOne === "function") {
      await Order.updateOne(
        { _id: order._id },
        { $set: { stockReleasedAt: new Date() } },
        { session }
      );
    }
  }
}

export const checkoutService = new CheckoutService();

/* eslint-disable @typescript-eslint/no-explicit-any */
import crypto, { randomBytes, randomUUID } from "node:crypto";
import mongoose, { ClientSession, Types } from "mongoose";
import { ShippingZoneModel } from "../models/shipping-zone.model";
import { ShippingMethodModel, IShippingMethodDoc } from "../models/shipping-method.model";
import { ShipmentModel, IShipmentDoc, IShipmentItem } from "../models/shipment.model";
import { Order, IOrder } from "../../checkout/models/order.model";
import { checkoutService } from "../../checkout/services/checkout.service";
import { providerRegistry } from "../providers/provider-registry";
import { isRtoStatus, mapShiprocketStatus } from "../providers/shiprocket/shiprocket-status-mapper";
import { env } from "../../../config/env";
import {
  ShipmentDto,
  PublicShipmentTrackingDto,
  ShipmentStatus,
  CalculateShippingPayload,
  CalculateShippingResult,
  ShippingRateQuote,
  CreateShipmentPayload,
  UpdateShipmentTrackingPayload,
  ShipmentListQuery,
  ShippingZoneDto,
  ShippingMethodDto,
  CreateShippingZonePayload,
  CreateShippingMethodPayload,
  ApiShippingCode,
} from "@veyora/types";
import {
  BadRequestError,
  NotFoundError,
  ConflictError,
  ForbiddenError,
  UnauthorizedError,
  logger,
} from "@veyora/utils";
import { notificationService } from "../../notification/services/notification.service";
import { emailService } from "../../email/email.service";
import { eventPublisher } from "../../../infrastructure/events/event-publisher";
import { hasPermission } from "../../rbac/permission-registry";

const VALID_SHIPMENT_TRANSITIONS: Record<ShipmentStatus, ShipmentStatus[]> = {
  pending: ["manifested", "cancelled"],
  manifested: ["picked_up", "in_transit", "cancelled"],
  picked_up: ["in_transit", "out_for_delivery", "failed_delivery", "returned"],
  in_transit: ["out_for_delivery", "delivered", "failed_delivery", "returned"],
  out_for_delivery: ["delivered", "failed_delivery", "returned"],
  failed_delivery: ["out_for_delivery", "in_transit", "returned", "cancelled"],
  delivered: ["returned"],
  returned: [],
  cancelled: [],
};

const ELIGIBLE_FULFILLMENT_ORDER_STATUSES = new Set(["confirmed", "processing", "shipped"]);
const WEBHOOK_REPLAY_WINDOW_SECONDS = 300;

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function isDuplicateKeyError(err: unknown): boolean {
  return Boolean(
    err &&
    typeof err === "object" &&
    ("code" in err ? (err as { code?: number }).code === 11000 : false)
  );
}

function buildRequestFingerprint(
  payload: CreateShipmentPayload,
  aggregatedItems: Array<{ orderItemId: string; quantity: number }>
): string {
  const canonical = {
    orderId: payload.orderId,
    carrier: (payload.carrier || "delhivery").toLowerCase().trim(),
    shippingMethod: (payload.shippingMethod || "standard").toLowerCase().trim(),
    trackingNumber: payload.trackingNumber || "",
    items: aggregatedItems,
    notes: payload.notes || "",
    markAsShipped: Boolean(payload.markAsShipped),
  };
  return crypto.createHash("sha256").update(JSON.stringify(canonical)).digest("hex");
}

function buildTrackingEventFingerprint(
  status: ShipmentStatus,
  timestamp: Date,
  location: string,
  description: string
): string {
  return crypto
    .createHash("sha256")
    .update(`${status}|${timestamp.toISOString()}|${location}|${description}`)
    .digest("hex");
}

export class ShippingService {
  private async runOptionalTransaction<T>(
    operation: (session?: ClientSession) => Promise<T>
  ): Promise<T> {
    if (mongoose.connection.readyState !== 1 || typeof mongoose.startSession !== "function") {
      return operation(undefined);
    }
    const session = await mongoose.startSession();
    try {
      let result!: T;
      await session.withTransaction(async () => {
        result = await operation(session);
      });
      return result;
    } finally {
      await session.endSession();
    }
  }

  /**
   * Idempotently seed default luxury shipping zones and methods (concurrency-safe).
   */
  public async seedDefaultShippingConfig(): Promise<void> {
    if (typeof ShippingZoneModel.findOneAndUpdate !== "function") {
      const existingZones = await ShippingZoneModel.countDocuments();
      if (existingZones > 0) return;

      const defaultMetro = await ShippingZoneModel.create({
        name: "Metro India",
        code: "IN_METRO",
        description: "Tier-1 Metro Hubs: Mumbai, Delhi NCR, Bengaluru, Hyderabad, Chennai, Kolkata",
        countries: ["IN"],
        states: ["Maharashtra", "Delhi", "Karnataka", "Tamil Nadu", "Telangana", "West Bengal"],
        postalCodes: ["400001", "110001", "560001", "500001", "600001", "700001"],
        isActive: true,
      });
      await ShippingMethodModel.create([
        {
          zoneId: defaultMetro._id,
          code: "standard",
          name: "Standard Atelier Courier",
          description: "Eco-conscious packaging with tracked ground delivery in 2-4 business days.",
          carrier: "delhivery",
          rate: 150,
          freeShippingThreshold: 1999,
          estimatedDaysMin: 2,
          estimatedDaysMax: 4,
          isActive: true,
        },
        {
          zoneId: defaultMetro._id,
          code: "express",
          name: "Express Priority Air",
          description: "Air freight dispatch directly to your doorstep in 1-2 business days.",
          carrier: "bluedart",
          rate: 350,
          freeShippingThreshold: null,
          estimatedDaysMin: 1,
          estimatedDaysMax: 2,
          isActive: true,
        },
      ]);
      return;
    }

    const metro = await ShippingZoneModel.findOneAndUpdate(
      { code: "IN_METRO" },
      {
        $setOnInsert: {
          name: "Metro India",
          code: "IN_METRO",
          description:
            "Tier-1 Metro Hubs: Mumbai, Delhi NCR, Bengaluru, Hyderabad, Chennai, Kolkata",
          countries: ["IN"],
          states: ["Maharashtra", "Delhi", "Karnataka", "Tamil Nadu", "Telangana", "West Bengal"],
          postalCodes: ["400001", "110001", "560001", "500001", "600001", "700001"],
          isActive: true,
        },
      },
      { upsert: true, new: true }
    );

    const restOfIndia = await ShippingZoneModel.findOneAndUpdate(
      { code: "IN_REST" },
      {
        $setOnInsert: {
          name: "Rest of India",
          code: "IN_REST",
          description: "All non-metro domestic postal zones and regional territories across India",
          countries: ["IN"],
          states: [],
          postalCodes: [],
          isActive: true,
        },
      },
      { upsert: true, new: true }
    );

    const intl = await ShippingZoneModel.findOneAndUpdate(
      { code: "INTERNATIONAL" },
      {
        $setOnInsert: {
          name: "International Priority",
          code: "INTERNATIONAL",
          description: "Global delivery to United States, United Kingdom, UAE, and Singapore",
          countries: ["US", "GB", "AE", "SG", "FR"],
          states: [],
          postalCodes: [],
          isActive: true,
        },
      },
      { upsert: true, new: true }
    );

    const defaultMethods = [
      {
        zoneId: metro._id,
        code: "standard",
        name: "Standard Atelier Courier",
        description: "Eco-conscious packaging with tracked ground delivery in 2-4 business days.",
        carrier: "delhivery",
        rate: 150,
        freeShippingThreshold: 1999,
        estimatedDaysMin: 2,
        estimatedDaysMax: 4,
        isActive: true,
      },
      {
        zoneId: metro._id,
        code: "express",
        name: "Express Priority Air",
        description: "Air freight dispatch directly to your doorstep in 1-2 business days.",
        carrier: "bluedart",
        rate: 350,
        freeShippingThreshold: null,
        estimatedDaysMin: 1,
        estimatedDaysMax: 2,
        isActive: true,
      },
      {
        zoneId: metro._id,
        code: "white_glove",
        name: "Veyora White-Glove Valet",
        description: "Hand-delivered by dedicated atelier concierge in luxury garment chest.",
        carrier: "custom",
        rate: 750,
        freeShippingThreshold: 15000,
        estimatedDaysMin: 1,
        estimatedDaysMax: 1,
        isActive: true,
      },
      {
        zoneId: restOfIndia._id,
        code: "standard",
        name: "National Ground Express",
        description: "Tracked national coverage across India within 3-6 business days.",
        carrier: "delhivery",
        rate: 200,
        freeShippingThreshold: 1999,
        estimatedDaysMin: 3,
        estimatedDaysMax: 6,
        isActive: true,
      },
      {
        zoneId: intl._id,
        code: "express",
        name: "DHL Worldwide Priority",
        description: "Insured international express courier with customs tracking.",
        carrier: "dhl",
        rate: 2500,
        freeShippingThreshold: 25000,
        estimatedDaysMin: 3,
        estimatedDaysMax: 7,
        isActive: true,
      },
    ];

    if (typeof ShippingMethodModel.findOneAndUpdate === "function") {
      await Promise.all(
        defaultMethods.map((m) =>
          ShippingMethodModel.findOneAndUpdate(
            { zoneId: m.zoneId, code: m.code },
            { $setOnInsert: m },
            { upsert: true, new: true }
          )
        )
      );
    }
  }

  /**
   * Calculate dynamic shipping quotes for a destination address and cart subtotal.
   * Never falls back to an unrelated country's zone for unsupported destinations.
   */
  public async calculateRates(payload: CalculateShippingPayload): Promise<CalculateShippingResult> {
    await this.seedDefaultShippingConfig();

    const country = (payload.destinationCountry || "IN").toUpperCase().trim();
    const postalCode = payload.destinationPostalCode?.trim();
    const state = payload.destinationState?.trim();

    let matchedZone = postalCode
      ? await ShippingZoneModel.findOne({
          isActive: true,
          countries: country,
          postalCodes: postalCode,
        })
      : null;

    if (!matchedZone && state) {
      matchedZone = await ShippingZoneModel.findOne({
        isActive: true,
        countries: country,
        states: new RegExp(`^${escapeRegex(state)}$`, "i"),
      });
    }

    if (!matchedZone) {
      matchedZone = await ShippingZoneModel.findOne({
        isActive: true,
        countries: country,
        states: { $size: 0 },
        postalCodes: { $size: 0 },
      });
    }

    if (!matchedZone) {
      matchedZone = await ShippingZoneModel.findOne({
        isActive: true,
        countries: country,
      });
    }

    if (!matchedZone) {
      throw new BadRequestError(
        `Shipping is not currently supported for destination country "${country}".`
      );
    }

    const methods: IShippingMethodDoc[] = await ShippingMethodModel.find({
      isActive: true,
      $or: [{ zoneId: matchedZone._id }, { zoneId: null }],
    });

    if (methods.length === 0) {
      throw new BadRequestError(
        `No active shipping methods are available for zone "${matchedZone.name}".`
      );
    }

    if (
      env.SHIPROCKET_ENABLED &&
      country === "IN" &&
      postalCode &&
      /^\d{6}$/.test(postalCode) &&
      env.SHIPROCKET_PICKUP_PINCODE
    ) {
      try {
        const provider = providerRegistry.getProvider("shiprocket") as {
          providerMode?: string;
          checkServiceability?: (req: {
            destinationPostalCode: string;
            destinationCountry: string;
            subtotal: number;
            weightGrams?: number;
          }) => Promise<
            Array<{
              courier_company_id: number;
              courier_name: string;
              rate: number;
              estimated_delivery_days?: string;
              etd?: string;
            }>
          >;
        };
        if (
          provider.providerMode === "live" &&
          typeof provider.checkServiceability === "function"
        ) {
          const totalWeight = payload.items?.reduce(
            (sum, i) => sum + Number(i.weightGrams || 0) * Number(i.quantity || 1),
            0
          );
          const couriers = await provider.checkServiceability({
            destinationPostalCode: postalCode,
            destinationCountry: country,
            subtotal: payload.subtotal,
            weightGrams: totalWeight && totalWeight > 0 ? totalWeight : undefined,
          });
          if (couriers.length > 0) {
            const topCouriers = [...couriers]
              .sort((a, b) => Number(a.rate) - Number(b.rate))
              .slice(0, 3);
            const quotes: ShippingRateQuote[] = topCouriers.map((c, idx) => {
              const daysMax = Math.max(2, Number(c.estimated_delivery_days || 5) || 5);
              const daysMin = Math.max(1, daysMax - 2);
              const estDate = new Date();
              estDate.setDate(estDate.getDate() + daysMax);
              const isFree = idx === 0 && payload.subtotal >= 2000;
              return {
                methodId: `sr_${c.courier_company_id}`,
                code: idx === 0 ? "standard" : "express",
                name: c.courier_name,
                description: `Live Shiprocket courier (${daysMin}-${daysMax} business days)`,
                carrier: "shiprocket",
                amount: isFree ? 0 : Math.round(Number(c.rate)),
                originalAmount: Math.round(Number(c.rate)),
                isFree,
                currency: "INR",
                estimatedDaysMin: daysMin,
                estimatedDaysMax: daysMax,
                estimatedDeliveryDate: c.etd
                  ? c.etd.split(" ")[0]!
                  : estDate.toISOString().split("T")[0]!,
              };
            });
            return {
              zoneName: matchedZone.name,
              zoneCode: matchedZone.code,
              quotes,
            };
          }
          return {
            zoneName: matchedZone.name,
            zoneCode: matchedZone.code,
            quotes: [],
          };
        }
      } catch (srErr) {
        logger.warn(
          "SHIPROCKET_SERVICEABILITY_FALLBACK",
          "Shiprocket serviceability failed, falling back to DB shipping methods",
          { error: srErr instanceof Error ? srErr.message : String(srErr), postalCode }
        );
      }
    }

    const quotes: ShippingRateQuote[] = methods.map((method: IShippingMethodDoc) => {
      const isFree =
        method.freeShippingThreshold !== null &&
        method.freeShippingThreshold !== undefined &&
        payload.subtotal >= method.freeShippingThreshold;

      const finalRate = isFree ? 0 : method.rate;
      const estDate = new Date();
      estDate.setDate(estDate.getDate() + method.estimatedDaysMax);

      return {
        methodId: method._id.toString(),
        code: method.code,
        name: method.name,
        description: method.description,
        carrier: method.carrier,
        amount: finalRate,
        originalAmount: method.rate,
        isFree,
        currency: "INR",
        estimatedDaysMin: method.estimatedDaysMin,
        estimatedDaysMax: method.estimatedDaysMax,
        estimatedDeliveryDate: estDate.toISOString().split("T")[0]!,
      };
    });

    return {
      zoneName: matchedZone.name,
      zoneCode: matchedZone.code,
      quotes,
    };
  }

  /**
   * Create a full or partial shipment with idempotency, concurrency protection,
   * durable provider operation state, and centralized Order/Inventory lifecycle integration.
   */
  public async createShipment(
    payload: CreateShipmentPayload,
    actor?: { id?: string; email?: string; role?: string }
  ): Promise<ShipmentDto> {
    if (!Types.ObjectId.isValid(payload.orderId)) {
      throw new BadRequestError(
        `Invalid order ID: ${payload.orderId}`,
        undefined,
        ApiShippingCode.SHIPMENT_ORDER_NOT_FOUND
      );
    }

    const carrierCode = (payload.carrier || "delhivery").toLowerCase().trim();
    const provider = providerRegistry.getProvider(carrierCode);

    if (payload.items !== undefined && payload.items.length === 0) {
      throw new BadRequestError("At least one item is required when specifying shipment items.");
    }

    // Aggregate duplicate orderItemId entries deterministically
    const requestedMap = new Map<string, number>();
    if (payload.items && payload.items.length > 0) {
      for (const entry of payload.items) {
        requestedMap.set(
          entry.orderItemId,
          (requestedMap.get(entry.orderItemId) || 0) + entry.quantity
        );
      }
    }
    const aggregatedRequests = Array.from(requestedMap.entries())
      .map(([orderItemId, quantity]) => ({ orderItemId, quantity }))
      .sort((a, b) => a.orderItemId.localeCompare(b.orderItemId));

    const requestFingerprint = buildRequestFingerprint(payload, aggregatedRequests);
    const idempotencyKey = payload.idempotencyKey?.trim() || undefined;

    if (idempotencyKey) {
      const existingByKey = await ShipmentModel.findOne({ idempotencyKey });
      if (existingByKey) {
        if (
          existingByKey.requestFingerprint &&
          existingByKey.requestFingerprint !== requestFingerprint
        ) {
          throw new ConflictError(
            "Idempotency key has already been used for a different shipment payload.",
            undefined,
            ApiShippingCode.SHIPMENT_ORDER_INVALID_STATUS
          );
        }
        if (
          existingByKey.operationState === "finalized" ||
          existingByKey.operationState === "manifested"
        ) {
          return this.toShipmentDto(existingByKey);
        }
        if (existingByKey.operationState === "creating") {
          throw new ConflictError(
            "Shipment creation for this idempotency key is already in progress.",
            undefined,
            ApiShippingCode.SHIPMENT_ORDER_INVALID_STATUS
          );
        }
      }
    }

    // Phase 1: Atomically validate remaining fulfillable quantities and create durable "creating" hold
    let holdResult: {
      order: IOrder;
      pendingShipment: IShipmentDoc;
      shipmentItems: IShipmentItem[];
    };
    try {
      holdResult = await this.runOptionalTransaction(async (session) => {
        const orderFind = Order.findById(payload.orderId);
        let order: IOrder | null =
          orderFind && typeof (orderFind as any).session === "function"
            ? await (orderFind as any).session(session || null)
            : await orderFind;

        if (!order) {
          throw new NotFoundError(
            `Order not found with ID: ${payload.orderId}`,
            undefined,
            ApiShippingCode.SHIPMENT_ORDER_NOT_FOUND
          );
        }

        if (!ELIGIBLE_FULFILLMENT_ORDER_STATUSES.has(order.status)) {
          throw new ConflictError(
            `Cannot fulfill order #${order.orderNumber} because its status is '${order.status}'`,
            undefined,
            ApiShippingCode.SHIPMENT_ORDER_INVALID_STATUS
          );
        }

        // Acquire a write lock on the Order document inside the transaction so concurrent
        // partial-fulfillment requests serialize before reading existing shipments.
        if (session && typeof Order.findOneAndUpdate === "function") {
          const lockedOrder = await Order.findOneAndUpdate(
            {
              _id: order._id,
              status: { $in: Array.from(ELIGIBLE_FULFILLMENT_ORDER_STATUSES) },
            },
            { $set: { updatedAt: new Date() } },
            { new: true, session }
          );
          if (!lockedOrder) {
            throw new ConflictError(
              `Order #${order.orderNumber} changed state concurrently and is no longer eligible for fulfillment.`,
              undefined,
              ApiShippingCode.SHIPMENT_ORDER_INVALID_STATUS
            );
          }
          order = lockedOrder;
        }

        const existingFind = ShipmentModel.find({
          orderId: order._id,
          status: { $ne: "cancelled" },
          operationState: { $ne: "failed" },
        });
        const existingShipments: IShipmentDoc[] =
          existingFind && typeof (existingFind as any).session === "function"
            ? await (existingFind as any).session(session || null)
            : await existingFind;

        const alreadyShippedQty = new Map<string, number>();
        for (const s of existingShipments) {
          for (const item of s.items || []) {
            alreadyShippedQty.set(
              item.orderItemId,
              (alreadyShippedQty.get(item.orderItemId) || 0) + Number(item.quantity || 0)
            );
          }
        }

        const shipmentItems: IShipmentItem[] = [];
        if (aggregatedRequests.length > 0) {
          for (const itemInput of aggregatedRequests) {
            const orderItem = order.items.find((i: any) => i.id === itemInput.orderItemId);
            if (!orderItem) {
              throw new BadRequestError(
                `Item ${itemInput.orderItemId} does not exist in order #${order.orderNumber}`
              );
            }
            const shipped = alreadyShippedQty.get(orderItem.id) || 0;
            const remaining = Math.max(0, orderItem.quantity - shipped);
            if (itemInput.quantity > remaining) {
              throw new ConflictError(
                `Quantity ${itemInput.quantity} exceeds remaining fulfillable quantity ${remaining} for item ${orderItem.sku} in order #${order.orderNumber}.`,
                undefined,
                ApiShippingCode.SHIPMENT_ORDER_INVALID_STATUS
              );
            }

            shipmentItems.push({
              orderItemId: orderItem.id,
              productId: orderItem.productId,
              variantId: orderItem.variantId,
              title: orderItem.title,
              sku: orderItem.sku,
              quantity: itemInput.quantity,
              price: orderItem.price,
              image: orderItem.image,
            });
          }
        } else {
          for (const orderItem of order.items) {
            const shipped = alreadyShippedQty.get(orderItem.id) || 0;
            const remaining = Math.max(0, orderItem.quantity - shipped);
            if (remaining > 0) {
              shipmentItems.push({
                orderItemId: orderItem.id,
                productId: orderItem.productId,
                variantId: orderItem.variantId,
                title: orderItem.title,
                sku: orderItem.sku,
                quantity: remaining,
                price: orderItem.price,
                image: orderItem.image,
              });
            }
          }
        }

        if (shipmentItems.length === 0) {
          throw new ConflictError(
            `Order #${order.orderNumber} has no remaining unfulfilled items.`,
            undefined,
            ApiShippingCode.SHIPMENT_ORDER_INVALID_STATUS
          );
        }

        const shipmentNumber = `SHP-${new Date().getFullYear()}-${randomBytes(4).toString("hex").toUpperCase()}`;
        const placeholderTracking = `PENDING-${randomUUID()}`;

        const createDoc = {
          shipmentNumber,
          orderId: order._id,
          orderNumber: order.orderNumber,
          trackingNumber: placeholderTracking,
          carrier: carrierCode,
          carrierName: payload.carrierName || provider.carrierName,
          shippingMethod: payload.shippingMethod || order.shippingMethod || "standard",
          status: "pending" as ShipmentStatus,
          operationState: "creating" as const,
          ...(idempotencyKey ? { idempotencyKey } : {}),
          requestFingerprint,
          items: shipmentItems,
          shippingAddress: {
            firstName: order.shippingAddress.firstName,
            lastName: order.shippingAddress.lastName,
            street: order.shippingAddress.street,
            apartment: order.shippingAddress.apartment || "",
            city: order.shippingAddress.city,
            state: order.shippingAddress.state,
            postalCode: order.shippingAddress.postalCode,
            country: order.shippingAddress.country,
            phone: order.shippingAddress.phone || "",
          },
          trackingEvents: [],
          notes: payload.notes || "",
        };

        let pendingShipment: IShipmentDoc;
        if (session) {
          const [created] = await ShipmentModel.create([createDoc], { session });
          pendingShipment = created!;
        } else {
          pendingShipment = await ShipmentModel.create(createDoc);
        }

        return { order, pendingShipment, shipmentItems };
      });
    } catch (holdErr: unknown) {
      if (isDuplicateKeyError(holdErr) && idempotencyKey) {
        for (let attempt = 0; attempt < 5; attempt++) {
          const raced = await ShipmentModel.findOne({ idempotencyKey });
          if (raced) {
            if (raced.requestFingerprint && raced.requestFingerprint !== requestFingerprint) {
              throw new ConflictError(
                "Idempotency key has already been used for a different shipment payload.",
                undefined,
                ApiShippingCode.SHIPMENT_ORDER_INVALID_STATUS
              );
            }
            if (raced.operationState === "finalized" || raced.operationState === "manifested") {
              return this.toShipmentDto(raced);
            }
            if (raced.operationState === "creating") {
              await new Promise((resolve) => setTimeout(resolve, 60));
              continue;
            }
          }
        }
        throw new ConflictError(
          "Shipment creation for this idempotency key is already in progress.",
          undefined,
          ApiShippingCode.SHIPMENT_ORDER_INVALID_STATUS
        );
      }
      throw holdErr;
    }

    const { order, pendingShipment, shipmentItems } = holdResult;

    // Phase 2: External carrier API call OUTSIDE database transaction
    let providerResult;
    try {
      providerResult = await provider.createShipment({
        orderId: order._id.toString(),
        orderNumber: order.orderNumber,
        shippingAddress: {
          firstName: order.shippingAddress.firstName,
          lastName: order.shippingAddress.lastName,
          street: order.shippingAddress.street,
          apartment: order.shippingAddress.apartment,
          city: order.shippingAddress.city,
          state: order.shippingAddress.state,
          postalCode: order.shippingAddress.postalCode,
          country: order.shippingAddress.country,
          phone: order.shippingAddress.phone,
        },
        items: shipmentItems.map((i) => ({
          orderItemId: i.orderItemId,
          productId: i.productId.toString(),
          sku: i.sku,
          title: i.title,
          quantity: i.quantity,
          price: i.price,
        })),
        carrier: carrierCode,
        shippingMethod: payload.shippingMethod || order.shippingMethod,
        customTrackingNumber: payload.trackingNumber,
        paymentMethod: "Prepaid",
        customerEmail: order.customerEmail,
        subtotal: shipmentItems.reduce((sum, i) => sum + Number(i.price) * Number(i.quantity), 0),
      });
    } catch (providerErr: unknown) {
      const errMsg = providerErr instanceof Error ? providerErr.message : "Carrier API error";
      pendingShipment.operationState = "failed";
      pendingShipment.status = "cancelled";
      pendingShipment.providerError = errMsg;
      await pendingShipment.save().catch((saveErr) => {
        logger.error("SHIPMENT_FAILURE_PERSIST_FAILED", "Failed to persist failed shipment hold", {
          shipmentId: pendingShipment._id.toString(),
          err: saveErr,
        });
      });
      throw providerErr;
    }

    // Phase 3: Finalize shipment + integrate centralized Order/Inventory transitions
    const finalTracking = payload.trackingNumber || providerResult.trackingNumber;
    const estimatedDeliveryAt = payload.estimatedDeliveryAt
      ? new Date(payload.estimatedDeliveryAt)
      : new Date(providerResult.estimatedDeliveryDate);

    try {
      await this.runOptionalTransaction(async (session) => {
        pendingShipment.trackingNumber = finalTracking;
        pendingShipment.carrierName = payload.carrierName || providerResult.carrierName;
        pendingShipment.trackingUrl = payload.trackingUrl || providerResult.trackingUrl;
        pendingShipment.labelUrl = providerResult.labelUrl || "";
        pendingShipment.manifestUrl = providerResult.manifestUrl || "";
        pendingShipment.providerReferenceId = providerResult.providerReferenceId;
        pendingShipment.providerOrderId = providerResult.providerOrderId;
        pendingShipment.providerShipmentId = providerResult.providerShipmentId;
        pendingShipment.providerCourierId = providerResult.providerCourierId;
        if (providerResult.pickupScheduledAt) {
          pendingShipment.pickupScheduledAt = new Date(providerResult.pickupScheduledAt);
        }
        pendingShipment.providerMode = providerResult.providerMode || provider.providerMode;
        pendingShipment.status = "manifested";
        pendingShipment.operationState = "manifested";
        pendingShipment.estimatedDeliveryAt = estimatedDeliveryAt;
        pendingShipment.trackingEvents = providerResult.initialEvents.map((e) => ({
          id: e.id,
          eventId: e.id,
          status: e.status,
          location: e.location || "",
          description: e.description,
          timestamp: new Date(e.timestamp),
        }));

        if (payload.markAsShipped) {
          pendingShipment.shippedAt = new Date();
        }

        if (typeof (pendingShipment as any).save === "function") {
          await (pendingShipment as any).save(session ? { session } : undefined);
        }
      });

      const adminActor = {
        id: actor?.id || "system-shipping",
        email: actor?.email || "admin",
        role: actor?.role || "admin",
      };

      const freshOrder = await Order.findById(order._id);
      if (freshOrder) {
        if (freshOrder.status === "confirmed") {
          await checkoutService.updateOrderStatus(
            freshOrder._id.toString(),
            "processing",
            adminActor,
            {
              reason: `Shipment #${pendingShipment.shipmentNumber} manifested via ${pendingShipment.carrierName}`,
              carrier: pendingShipment.carrierName,
              trackingNumber: pendingShipment.trackingNumber,
              trackingUrl: pendingShipment.trackingUrl,
              estimatedDeliveryDate: estimatedDeliveryAt.toISOString().split("T")[0],
            }
          );
        }

        if (payload.markAsShipped) {
          await checkoutService.updateOrderStatus(
            freshOrder._id.toString(),
            "shipped",
            adminActor,
            {
              reason: `Shipment #${pendingShipment.shipmentNumber} dispatched via ${pendingShipment.carrierName} (AWB: ${pendingShipment.trackingNumber})`,
              carrier: pendingShipment.carrierName,
              trackingNumber: pendingShipment.trackingNumber,
              trackingUrl: pendingShipment.trackingUrl,
              estimatedDeliveryDate: estimatedDeliveryAt.toISOString().split("T")[0],
            }
          );
        } else {
          // Manifested only: record tracking metadata without prematurely setting status="shipped"
          freshOrder.tracking = {
            ...(freshOrder.tracking || {}),
            carrier: pendingShipment.carrierName,
            trackingNumber: pendingShipment.trackingNumber,
            trackingUrl: pendingShipment.trackingUrl,
            estimatedDeliveryDate: estimatedDeliveryAt.toISOString().split("T")[0],
          };
          freshOrder.statusHistory.push({
            fromStatus: freshOrder.status,
            toStatus: freshOrder.status,
            changedBy: adminActor.email || adminActor.id,
            role: adminActor.role || "admin",
            reason: `Shipment #${pendingShipment.shipmentNumber} manifested via ${pendingShipment.carrierName} (AWB: ${pendingShipment.trackingNumber})`,
            timestamp: new Date(),
          });
          await freshOrder.save();
        }
      }

      pendingShipment.operationState = "finalized";
      if (typeof (pendingShipment as any).save === "function") {
        await (pendingShipment as any).save();
      }
    } catch (finalizeErr: unknown) {
      if (isDuplicateKeyError(finalizeErr)) {
        throw new ConflictError(
          `Tracking number "${finalTracking}" is already assigned to another shipment.`,
          undefined,
          ApiShippingCode.SHIPMENT_ORDER_INVALID_STATUS
        );
      }
      throw finalizeErr;
    }

    // Best-effort non-critical notifications (logged on failure)
    try {
      if (order.userId) {
        await notificationService.createNotification({
          userId: order.userId.toString(),
          type: "shipping",
          title: payload.markAsShipped ? "Order Dispatched" : "Shipment Manifested",
          message: `Order #${order.orderNumber} shipment #${pendingShipment.shipmentNumber} prepared via ${pendingShipment.carrierName} (AWB: ${pendingShipment.trackingNumber}).`,
          actionUrl: `/orders/${order._id.toString()}`,
          idempotencyKey: `shipping-created:${pendingShipment._id.toString()}`,
        });
      }

      await emailService.sendShippingNotification(
        pendingShipment._id.toString(),
        order.orderNumber,
        order.customerEmail,
        pendingShipment.trackingNumber,
        pendingShipment.carrierName,
        order.customerName
      );

      eventPublisher.publishShipmentUpdate({
        id: pendingShipment._id.toString(),
        trackingNumber: pendingShipment.trackingNumber,
        orderId: order._id.toString(),
        status: pendingShipment.status,
        userId: order.userId?.toString(),
      });
    } catch (notifyErr) {
      logger.warn("SHIPMENT_NOTIFICATION_FAILED", "Non-critical shipment notification failed", {
        shipmentId: pendingShipment._id.toString(),
        err: notifyErr,
      });
    }

    return this.toShipmentDto(pendingShipment);
  }

  /**
   * Update tracking status with state-machine validation, event deduplication,
   * out-of-order protection, and centralized Order/Inventory synchronization.
   */
  public async updateShipmentTracking(
    shipmentId: string,
    payload: UpdateShipmentTrackingPayload,
    actor?: { id?: string; email?: string; role?: string }
  ): Promise<ShipmentDto> {
    const shipment = await this.findShipmentByIdOrTracking(shipmentId);
    if (!shipment) {
      throw new NotFoundError(
        `Shipment not found with ID/AWB: ${shipmentId}`,
        undefined,
        ApiShippingCode.SHIPMENT_NOT_FOUND
      );
    }

    const eventTimestamp = payload.timestamp ? new Date(payload.timestamp) : new Date();
    const desc = payload.description || this.defaultTrackingDescription(payload.status);
    const eventKey =
      payload.eventId?.trim() ||
      buildTrackingEventFingerprint(payload.status, eventTimestamp, payload.location || "", desc);

    const isDuplicate = (shipment.trackingEvents || []).some(
      (e) => (e.eventId && e.eventId === eventKey) || e.id === eventKey
    );
    if (isDuplicate) {
      return this.toShipmentDto(shipment);
    }

    const latestEventTime = (shipment.trackingEvents || []).reduce(
      (max, e) => Math.max(max, new Date(e.timestamp).getTime()),
      0
    );
    const isOutOfOrder = latestEventTime > 0 && eventTimestamp.getTime() < latestEventTime;

    if (isOutOfOrder) {
      // Record historical event in chronological order without regressing current shipment status
      shipment.trackingEvents.push({
        id: eventKey,
        eventId: eventKey,
        status: payload.status,
        location: payload.location || "",
        description: desc,
        timestamp: eventTimestamp,
      });
      shipment.trackingEvents.sort(
        (a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime()
      );
      await shipment.save();
      return this.toShipmentDto(shipment);
    }

    const currentStatus = shipment.status as ShipmentStatus;
    if (payload.status !== currentStatus) {
      const allowed = VALID_SHIPMENT_TRANSITIONS[currentStatus] || [];
      if (!allowed.includes(payload.status)) {
        throw new ConflictError(
          `Invalid shipment status transition from "${currentStatus}" to "${payload.status}".`,
          undefined,
          ApiShippingCode.SHIPMENT_ORDER_INVALID_STATUS
        );
      }
    }

    shipment.trackingEvents.push({
      id: eventKey,
      eventId: eventKey,
      status: payload.status,
      location: payload.location || "",
      description: desc,
      timestamp: eventTimestamp,
    });
    shipment.status = payload.status;

    if (payload.trackingNumber) {
      shipment.trackingNumber = payload.trackingNumber;
    }
    if (payload.trackingUrl) {
      shipment.trackingUrl = payload.trackingUrl;
    }
    if (payload.carrier) {
      shipment.carrier = payload.carrier.toLowerCase().trim();
    }

    const adminActor = {
      id: actor?.id || "courier-webhook",
      email: actor?.email || "courier-webhook",
      role: actor?.role || "admin",
    };

    const linkedOrder = await Order.findById(shipment.orderId);

    // Physical dispatch statuses -> commit inventory & mark order shipped once via CheckoutService
    if (
      ["picked_up", "in_transit", "out_for_delivery"].includes(payload.status) &&
      !shipment.shippedAt
    ) {
      shipment.shippedAt = eventTimestamp;
    }

    if (
      linkedOrder &&
      ["picked_up", "in_transit", "out_for_delivery", "delivered"].includes(payload.status) &&
      (linkedOrder.status === "confirmed" || linkedOrder.status === "processing")
    ) {
      if (linkedOrder.status === "confirmed") {
        await checkoutService.updateOrderStatus(
          linkedOrder._id.toString(),
          "processing",
          adminActor,
          { reason: `Shipment #${shipment.shipmentNumber} active (${payload.status})` }
        );
      }
      await checkoutService.updateOrderStatus(linkedOrder._id.toString(), "shipped", adminActor, {
        carrier: shipment.carrierName,
        trackingNumber: shipment.trackingNumber,
        trackingUrl: shipment.trackingUrl,
        reason: `Shipment #${shipment.shipmentNumber} ${payload.status} (${shipment.trackingNumber})`,
      });
    }

    if (payload.status === "cancelled") {
      try {
        const provider = providerRegistry.getProvider(shipment.carrier);
        await provider.cancelShipment(shipment.trackingNumber);
      } catch (cancelErr) {
        logger.warn("CARRIER_CANCEL_FAILED", "Best-effort carrier cancellation failed", {
          shipmentId: shipment._id.toString(),
          err: cancelErr,
        });
      }
    }

    await shipment.save();

    if (payload.status === "delivered") {
      shipment.deliveredAt = eventTimestamp;
      await shipment.save();

      if (linkedOrder) {
        const allShipments = await ShipmentModel.find({
          orderId: linkedOrder._id,
          status: { $ne: "cancelled" },
        });
        const allDelivered =
          allShipments.length > 0 && allShipments.every((s) => s.status === "delivered");

        const deliveredQtyByItem = new Map<string, number>();
        for (const s of allShipments) {
          if (s.status === "delivered") {
            for (const item of s.items || []) {
              deliveredQtyByItem.set(
                item.orderItemId,
                (deliveredQtyByItem.get(item.orderItemId) || 0) + Number(item.quantity || 0)
              );
            }
          }
        }
        const allItemsDelivered = (linkedOrder.items || []).every(
          (item: any) => (deliveredQtyByItem.get(item.id) || 0) >= item.quantity
        );

        const refreshedOrder = await Order.findById(linkedOrder._id);
        if (allDelivered && allItemsDelivered && refreshedOrder?.status === "shipped") {
          await checkoutService.updateOrderStatus(
            refreshedOrder._id.toString(),
            "delivered",
            adminActor,
            {
              reason: `All shipments for order #${refreshedOrder.orderNumber} delivered (${shipment.shipmentNumber})`,
            }
          );

          try {
            if (refreshedOrder.userId) {
              await notificationService.createNotification({
                userId: refreshedOrder.userId.toString(),
                type: "shipping",
                title: "Shipment Delivered",
                message: `Your package #${shipment.shipmentNumber} has arrived and was delivered.`,
                actionUrl: `/orders/${refreshedOrder._id.toString()}`,
                idempotencyKey: `shipping-delivered:${shipment._id.toString()}`,
              });
            }

            await emailService.enqueueEmail({
              type: "delivery-confirmation",
              recipient: refreshedOrder.customerEmail,
              recipientName: refreshedOrder.customerName,
              data: {
                orderNumber: refreshedOrder.orderNumber,
                shipmentNumber: shipment.shipmentNumber,
              },
              idempotencyKey: `email:delivery:${shipment._id.toString()}`,
            });
          } catch (notifyErr) {
            logger.warn(
              "SHIPMENT_DELIVERY_NOTIFY_FAILED",
              "Failed to dispatch delivery notification/email",
              { shipmentId: shipment._id.toString(), err: notifyErr }
            );
          }
        }
      }
    }

    if ((payload.status === "failed_delivery" || payload.status === "returned") && linkedOrder) {
      if (payload.status === "returned") {
        linkedOrder.statusHistory.push({
          fromStatus: linkedOrder.status,
          toStatus: linkedOrder.status,
          changedBy: adminActor.email || adminActor.id,
          role: adminActor.role || "system",
          reason: `Shipment #${shipment.shipmentNumber} marked RTO/returned (${desc})`,
          timestamp: eventTimestamp,
        });
        await linkedOrder.save().catch(() => undefined);
      }

      if (linkedOrder.userId) {
        await notificationService
          .createNotification({
            userId: linkedOrder.userId.toString(),
            type: "shipping",
            title:
              payload.status === "returned"
                ? "Shipment Returning to Origin"
                : "Delivery Attempt Unsuccessful",
            message:
              payload.status === "returned"
                ? `Your package #${shipment.shipmentNumber} is being returned to our atelier (${desc}).`
                : `Delivery attempt for package #${shipment.shipmentNumber} was unsuccessful: ${desc}`,
            actionUrl: `/orders/${linkedOrder._id.toString()}`,
            idempotencyKey: `shipping-exception:${shipment._id.toString()}:${eventKey}`,
          })
          .catch(() => undefined);
      }
    }

    try {
      eventPublisher.publishShipmentUpdate({
        id: shipment._id.toString(),
        trackingNumber: shipment.trackingNumber,
        orderId: shipment.orderId.toString(),
        status: shipment.status,
        userId: linkedOrder?.userId?.toString(),
      });
    } catch (socketErr) {
      logger.warn("SHIPMENT_SOCKET_FAILED", "Failed to publish shipment socket update", {
        shipmentId: shipment._id.toString(),
        err: socketErr,
      });
    }

    return this.toShipmentDto(shipment);
  }

  /**
   * Verify signed carrier webhook requests with HMAC-SHA256 + replay-window enforcement.
   */
  public async handleCarrierWebhook(
    carrier: string,
    rawBody: string,
    signatureHeader: string | undefined,
    timestampHeader: string | undefined,
    payload: {
      trackingNumber: string;
      status: ShipmentStatus;
      eventId: string;
      timestamp?: string;
      location?: string;
      description?: string;
    }
  ): Promise<ShipmentDto> {
    const normalizedCarrier = carrier.toLowerCase().trim();
    const secret =
      process.env[`SHIPPING_WEBHOOK_SECRET_${normalizedCarrier.toUpperCase()}`] ||
      process.env["SHIPPING_WEBHOOK_SECRET"];

    if (!secret) {
      throw new UnauthorizedError(
        `Webhook secret is not configured for carrier "${normalizedCarrier}".`
      );
    }

    if (!signatureHeader || !timestampHeader) {
      throw new UnauthorizedError("Missing webhook signature or timestamp header.");
    }

    const parsedTs = Number(timestampHeader);
    if (!Number.isFinite(parsedTs)) {
      throw new UnauthorizedError("Invalid webhook timestamp header.");
    }
    const nowSec = Math.floor(Date.now() / 1000);
    if (Math.abs(nowSec - parsedTs) > WEBHOOK_REPLAY_WINDOW_SECONDS) {
      throw new UnauthorizedError("Webhook timestamp is outside the allowed replay window.");
    }

    const expectedSig = crypto
      .createHmac("sha256", secret)
      .update(`${timestampHeader}.${rawBody}`)
      .digest("hex");

    const sigBuf = Buffer.from(signatureHeader);
    const expBuf = Buffer.from(expectedSig);
    if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
      throw new UnauthorizedError("Invalid webhook signature.");
    }

    return this.updateShipmentTracking(
      payload.trackingNumber,
      {
        status: payload.status,
        eventId: payload.eventId,
        timestamp: payload.timestamp,
        location: payload.location,
        description: payload.description,
      },
      { id: `webhook:${normalizedCarrier}`, email: `webhook@${normalizedCarrier}`, role: "system" }
    );
  }

  public async handleShiprocketWebhook(
    apiKeyHeader: string | undefined,
    payload: {
      awb?: string;
      awb_code?: string;
      shipment_id?: string | number;
      current_status?: string;
      courier_name?: string;
      current_timestamp?: string;
      scans?: Array<{
        location?: string;
        activity?: string;
        date?: string;
        status?: string;
        "sr-status-label"?: string;
      }>;
    }
  ): Promise<{ ignored?: boolean; shipment?: ShipmentDto }> {
    const secret = env.SHIPROCKET_WEBHOOK_SECRET.trim();
    if (!secret) {
      throw new UnauthorizedError("Shiprocket webhook secret is not configured.");
    }

    if (!apiKeyHeader) {
      throw new UnauthorizedError("Missing x-api-key webhook header.");
    }

    const providedBuf = Buffer.from(apiKeyHeader);
    const expectedBuf = Buffer.from(secret);
    if (
      providedBuf.length !== expectedBuf.length ||
      !crypto.timingSafeEqual(providedBuf, expectedBuf)
    ) {
      throw new UnauthorizedError("Invalid webhook security token.");
    }

    const awb = (payload.awb || payload.awb_code || "").trim();
    const srShipmentId =
      payload.shipment_id !== undefined ? String(payload.shipment_id).trim() : "";

    let shipment: IShipmentDoc | null = null;
    if (awb) {
      shipment = await ShipmentModel.findOne({ trackingNumber: awb });
    }
    if (!shipment && srShipmentId) {
      shipment = await ShipmentModel.findOne({
        carrier: "shiprocket",
        providerShipmentId: srShipmentId,
      });
    }

    if (!shipment) {
      logger.warn("SHIPROCKET_WEBHOOK_UNKNOWN_SHIPMENT", "Ignoring webhook for unknown shipment", {
        awb,
        srShipmentId,
      });
      return { ignored: true };
    }

    const latestScan =
      payload.scans && payload.scans.length > 0
        ? payload.scans[payload.scans.length - 1]
        : undefined;
    const rawStatus =
      payload.current_status || latestScan?.["sr-status-label"] || latestScan?.status || "";
    const mappedStatus = mapShiprocketStatus(rawStatus);
    const eventTimeStr = payload.current_timestamp || latestScan?.date || new Date().toISOString();
    const parsedTime = new Date(eventTimeStr);
    const isoTime = Number.isNaN(parsedTime.getTime())
      ? new Date().toISOString()
      : parsedTime.toISOString();

    if (isRtoStatus(rawStatus) && !shipment.rtoInitiatedAt) {
      shipment.rtoInitiatedAt = new Date(isoTime);
      await shipment.save();
    } else if (mappedStatus === "failed_delivery" && latestScan?.activity) {
      shipment.ndrReason = latestScan.activity;
      await shipment.save();
    }

    const eventId = `shiprocket:${shipment.trackingNumber}:${mappedStatus}:${isoTime}`;
    const updated = await this.updateShipmentTracking(
      shipment._id.toString(),
      {
        status: mappedStatus,
        eventId,
        timestamp: isoTime,
        location: latestScan?.location || "",
        description:
          latestScan?.activity || rawStatus || this.defaultTrackingDescription(mappedStatus),
      },
      { id: "webhook:shiprocket", email: "webhook@shiprocket", role: "system" }
    );

    return { shipment: updated };
  }

  public async syncShipmentFromProvider(
    shipmentId: string,
    actor?: { id?: string; email?: string; role?: string }
  ): Promise<ShipmentDto> {
    const shipment = await this.findShipmentByIdOrTracking(shipmentId);
    if (!shipment) {
      throw new NotFoundError(
        `Shipment not found with ID/AWB: ${shipmentId}`,
        undefined,
        ApiShippingCode.SHIPMENT_NOT_FOUND
      );
    }

    const provider = providerRegistry.getProvider(shipment.carrier);
    const liveTrack = await provider.trackShipment(shipment.trackingNumber);
    const latestEvent = liveTrack.events?.[0];

    if (liveTrack.status === shipment.status && !latestEvent) {
      return this.toShipmentDto(shipment);
    }

    const eventTimestamp = latestEvent?.timestamp || new Date().toISOString();
    const eventId = `sync:${shipment.trackingNumber}:${liveTrack.status}:${eventTimestamp}`;

    return this.updateShipmentTracking(
      shipment._id.toString(),
      {
        status: liveTrack.status,
        eventId,
        timestamp: eventTimestamp,
        location: latestEvent?.location || "",
        description: latestEvent?.description || this.defaultTrackingDescription(liveTrack.status),
      },
      actor || { id: "admin-sync", email: "admin-sync", role: "admin" }
    );
  }

  public async getShipment(identifier: string): Promise<ShipmentDto> {
    const shipment = await this.findShipmentByIdOrTracking(identifier);
    if (!shipment) {
      throw new NotFoundError(
        `Shipment not found with identifier: ${identifier}`,
        undefined,
        ApiShippingCode.SHIPMENT_NOT_FOUND
      );
    }
    return this.toShipmentDto(shipment);
  }

  public async getPublicTracking(identifier: string): Promise<PublicShipmentTrackingDto> {
    const shipment = await this.findShipmentByIdOrTracking(identifier);
    if (!shipment) {
      throw new NotFoundError(
        `Shipment not found with identifier: ${identifier}`,
        undefined,
        ApiShippingCode.SHIPMENT_NOT_FOUND
      );
    }
    return this.toPublicTrackingDto(shipment);
  }

  public async getShipmentsByOrderId(
    orderId: string,
    actor?: { id: string; role: string; permissions?: string[] },
    guestId?: string
  ): Promise<ShipmentDto[]> {
    if (!actor && !guestId) {
      throw new UnauthorizedError("Authentication is required to view order shipments.");
    }

    if (!Types.ObjectId.isValid(orderId)) {
      throw new BadRequestError(`Invalid order ID format: ${orderId}`);
    }

    const order = await Order.findById(orderId);
    if (!order) {
      throw new NotFoundError(
        `Order not found with ID: ${orderId}`,
        undefined,
        ApiShippingCode.SHIPMENT_ORDER_NOT_FOUND
      );
    }

    const isSuperAdmin = actor?.role === "superadmin";
    const isAuthorizedAdmin =
      actor?.role === "admin" && hasPermission(actor.permissions || [], "shipping:read");
    const isOrderOwner = actor
      ? Boolean(order.userId && order.userId.toString() === actor.id)
      : Boolean(guestId && !order.userId && order.guestId === guestId);

    if (!isSuperAdmin && !isAuthorizedAdmin && !isOrderOwner) {
      throw new ForbiddenError(
        "You are not authorized to view shipments for this order.",
        undefined,
        "FORBIDDEN"
      );
    }

    const shipments: IShipmentDoc[] = await ShipmentModel.find({ orderId }).sort({ createdAt: -1 });
    return shipments.map((s: IShipmentDoc) => this.toShipmentDto(s));
  }

  public async listShipments(query: ShipmentListQuery): Promise<{
    shipments: ShipmentDto[];
    total: number;
    page: number;
    limit: number;
    pages: number;
  }> {
    const page = Math.max(1, query.page || 1);
    const limit = Math.max(1, Math.min(100, query.limit || 20));
    const skip = (page - 1) * limit;

    const filter: any = {};

    if (query.status) {
      filter.status = query.status;
    }

    if (query.carrier) {
      filter.carrier = query.carrier.toLowerCase();
    }

    if (query.orderId) {
      if (!Types.ObjectId.isValid(query.orderId)) {
        throw new BadRequestError(`Invalid orderId filter format: ${query.orderId}`);
      }
      filter.orderId = query.orderId;
    }

    if (query.search) {
      const searchRegex = new RegExp(escapeRegex(query.search.trim()), "i");
      filter.$or = [
        { trackingNumber: searchRegex },
        { shipmentNumber: searchRegex },
        { orderNumber: searchRegex },
        { "shippingAddress.firstName": searchRegex },
        { "shippingAddress.lastName": searchRegex },
      ];
    }

    const [shipments, total] = await Promise.all([
      ShipmentModel.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit),
      ShipmentModel.countDocuments(filter),
    ]);

    return {
      shipments: (shipments as IShipmentDoc[]).map((s) => this.toShipmentDto(s)),
      total,
      page,
      limit,
      pages: Math.ceil(total / limit) || 1,
    };
  }

  public async listZones(): Promise<ShippingZoneDto[]> {
    await this.seedDefaultShippingConfig();
    const zones = await ShippingZoneModel.find().sort({ createdAt: -1 });
    return zones.map((z: any) => ({
      id: z._id.toString(),
      name: z.name,
      code: z.code,
      description: z.description,
      countries: z.countries,
      states: z.states,
      postalCodes: z.postalCodes,
      isActive: z.isActive,
      createdAt: z.createdAt.toISOString(),
      updatedAt: z.updatedAt.toISOString(),
    }));
  }

  public async createZone(payload: CreateShippingZonePayload): Promise<ShippingZoneDto> {
    const existing = await ShippingZoneModel.findOne({ code: payload.code.toUpperCase() });
    if (existing) {
      throw new ConflictError(
        `Shipping zone with code '${payload.code}' already exists`,
        undefined,
        ApiShippingCode.SHIPPING_ZONE_CONFLICT
      );
    }

    const zone = await ShippingZoneModel.create({
      name: payload.name,
      code: payload.code.toUpperCase(),
      description: payload.description || "",
      countries: payload.countries.map((c) => c.toUpperCase()),
      states: payload.states || [],
      postalCodes: payload.postalCodes || [],
      isActive: payload.isActive !== undefined ? payload.isActive : true,
    });

    return {
      id: zone._id.toString(),
      name: zone.name,
      code: zone.code,
      description: zone.description,
      countries: zone.countries,
      states: zone.states,
      postalCodes: zone.postalCodes,
      isActive: zone.isActive,
      createdAt: zone.createdAt.toISOString(),
      updatedAt: zone.updatedAt.toISOString(),
    };
  }

  public async listMethods(zoneId?: string): Promise<ShippingMethodDto[]> {
    await this.seedDefaultShippingConfig();
    const filter: any = {};
    if (zoneId) {
      if (!Types.ObjectId.isValid(zoneId)) {
        throw new BadRequestError(`Invalid zoneId format: ${zoneId}`);
      }
      filter.zoneId = zoneId;
    }
    const methods = await ShippingMethodModel.find(filter).sort({ rate: 1 });
    return methods.map((m: any) => ({
      id: m._id.toString(),
      zoneId: m.zoneId ? m.zoneId.toString() : undefined,
      code: m.code,
      name: m.name,
      description: m.description,
      carrier: m.carrier,
      rate: m.rate,
      freeShippingThreshold: m.freeShippingThreshold,
      estimatedDaysMin: m.estimatedDaysMin,
      estimatedDaysMax: m.estimatedDaysMax,
      isActive: m.isActive,
      createdAt: m.createdAt.toISOString(),
      updatedAt: m.updatedAt.toISOString(),
    }));
  }

  public async createMethod(payload: CreateShippingMethodPayload): Promise<ShippingMethodDto> {
    if (payload.zoneId) {
      if (!Types.ObjectId.isValid(payload.zoneId)) {
        throw new BadRequestError(`Invalid zoneId format: ${payload.zoneId}`);
      }
      const zone = await ShippingZoneModel.findById(payload.zoneId);
      if (!zone) {
        throw new NotFoundError(`Shipping zone not found with ID: ${payload.zoneId}`);
      }
    }

    const method = await ShippingMethodModel.create({
      zoneId: payload.zoneId ? new Types.ObjectId(payload.zoneId) : null,
      code: payload.code.toLowerCase(),
      name: payload.name,
      description: payload.description || "",
      carrier: payload.carrier.toLowerCase(),
      rate: payload.rate,
      freeShippingThreshold: payload.freeShippingThreshold ?? null,
      estimatedDaysMin: payload.estimatedDaysMin,
      estimatedDaysMax: payload.estimatedDaysMax,
      isActive: payload.isActive !== undefined ? payload.isActive : true,
    });

    return {
      id: method._id.toString(),
      zoneId: method.zoneId ? method.zoneId.toString() : undefined,
      code: method.code,
      name: method.name,
      description: method.description,
      carrier: method.carrier,
      rate: method.rate,
      freeShippingThreshold: method.freeShippingThreshold,
      estimatedDaysMin: method.estimatedDaysMin,
      estimatedDaysMax: method.estimatedDaysMax,
      isActive: method.isActive,
      createdAt: method.createdAt.toISOString(),
      updatedAt: method.updatedAt.toISOString(),
    };
  }

  public toPublicTrackingDto(doc: IShipmentDoc): PublicShipmentTrackingDto {
    return {
      shipmentNumber: doc.shipmentNumber,
      orderNumber: doc.orderNumber,
      trackingNumber: doc.trackingNumber,
      carrier: doc.carrier,
      carrierName: doc.carrierName,
      shippingMethod: doc.shippingMethod,
      status: doc.status as ShipmentStatus,
      trackingUrl: doc.trackingUrl,
      trackingEvents: (doc.trackingEvents || []).map((e) => ({
        id: e.id,
        eventId: e.eventId,
        status: e.status,
        location: e.location,
        description: e.description,
        timestamp: e.timestamp?.toISOString?.() || new Date().toISOString(),
      })),
      shippedAt: doc.shippedAt ? doc.shippedAt.toISOString() : undefined,
      deliveredAt: doc.deliveredAt ? doc.deliveredAt.toISOString() : undefined,
      estimatedDeliveryAt: doc.estimatedDeliveryAt
        ? doc.estimatedDeliveryAt.toISOString()
        : undefined,
      destination: doc.shippingAddress
        ? {
            city: doc.shippingAddress.city,
            state: doc.shippingAddress.state,
            country: doc.shippingAddress.country,
          }
        : undefined,
    };
  }

  public toShipmentDto(doc: IShipmentDoc): ShipmentDto {
    return {
      id: doc._id.toString(),
      shipmentNumber: doc.shipmentNumber,
      orderId: doc.orderId.toString(),
      orderNumber: doc.orderNumber,
      trackingNumber: doc.trackingNumber,
      carrier: doc.carrier,
      carrierName: doc.carrierName,
      shippingMethod: doc.shippingMethod,
      status: doc.status as ShipmentStatus,
      operationState: doc.operationState,
      providerReferenceId: doc.providerReferenceId,
      providerOrderId: doc.providerOrderId,
      providerShipmentId: doc.providerShipmentId,
      providerCourierId: doc.providerCourierId,
      providerMode: doc.providerMode,
      providerError: doc.providerError,
      idempotencyKey: doc.idempotencyKey,
      items: doc.items.map((item) => ({
        orderItemId: item.orderItemId,
        productId: item.productId.toString(),
        variantId: item.variantId ? item.variantId.toString() : undefined,
        title: item.title,
        sku: item.sku,
        quantity: item.quantity,
        price: item.price,
        image: item.image,
      })),
      shippingAddress: {
        id: "addr_shipment",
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
      trackingUrl: doc.trackingUrl,
      labelUrl: doc.labelUrl,
      manifestUrl: doc.manifestUrl,
      pickupScheduledAt: doc.pickupScheduledAt ? doc.pickupScheduledAt.toISOString() : undefined,
      ndrReason: doc.ndrReason || undefined,
      rtoInitiatedAt: doc.rtoInitiatedAt ? doc.rtoInitiatedAt.toISOString() : undefined,
      trackingEvents: (doc.trackingEvents || []).map((e) => ({
        id: e.id,
        eventId: e.eventId,
        status: e.status,
        location: e.location,
        description: e.description,
        timestamp: e.timestamp?.toISOString?.() || new Date().toISOString(),
      })),
      shippedAt: doc.shippedAt ? doc.shippedAt.toISOString() : undefined,
      deliveredAt: doc.deliveredAt ? doc.deliveredAt.toISOString() : undefined,
      estimatedDeliveryAt: doc.estimatedDeliveryAt
        ? doc.estimatedDeliveryAt.toISOString()
        : undefined,
      notes: doc.notes || undefined,
      createdAt: doc.createdAt?.toISOString?.() || new Date().toISOString(),
      updatedAt: doc.updatedAt?.toISOString?.() || new Date().toISOString(),
    };
  }

  private defaultTrackingDescription(status: ShipmentStatus): string {
    switch (status) {
      case "manifested":
        return "Electronic shipping label generated.";
      case "picked_up":
        return "Courier has picked up parcel from atelier.";
      case "in_transit":
        return "Package is in transit between logistics distribution hubs.";
      case "out_for_delivery":
        return "Package is out for delivery with local courier.";
      case "delivered":
        return "Package successfully delivered and signed.";
      case "failed_delivery":
        return "Delivery attempt unsuccessful. Customer unavailable.";
      case "returned":
        return "Package returned to sender.";
      case "cancelled":
        return "Shipment cancelled.";
      default:
        return `Status updated to ${status}`;
    }
  }

  private async findShipmentByIdOrTracking(identifier: string): Promise<IShipmentDoc | null> {
    if (Types.ObjectId.isValid(identifier)) {
      const byId = await ShipmentModel.findById(identifier);
      if (byId) return byId;
    }
    return ShipmentModel.findOne({
      $or: [{ trackingNumber: identifier }, { shipmentNumber: identifier }],
    });
  }
}

export const shippingService = new ShippingService();

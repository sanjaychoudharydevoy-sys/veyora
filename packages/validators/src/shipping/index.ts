import { z } from "zod";

const httpUrlSchema = z
  .string()
  .url("Must be a valid HTTP or HTTPS URL.")
  .refine((val) => /^https?:\/\//i.test(val), {
    message: "URL must use http:// or https://.",
  });

export const calculateShippingSchema = z.object({
  destinationPostalCode: z.string().min(3).max(12),
  destinationCountry: z.string().min(2).max(60).default("IN"),
  destinationState: z.string().max(60).optional(),
  subtotal: z.number().min(0),
  items: z
    .array(
      z.object({
        productId: z.string().min(1),
        quantity: z.number().int().positive(),
        weightGrams: z.number().nonnegative().optional(),
      })
    )
    .optional(),
});

export const shipmentItemSchema = z.object({
  orderItemId: z.string().min(1),
  quantity: z.number().int().positive(),
});

export const createShipmentSchema = z.object({
  orderId: z.string().min(1, "Order ID is required"),
  carrier: z.string().min(2).max(50).optional().default("delhivery"),
  carrierName: z.string().max(100).optional(),
  shippingMethod: z.string().max(50).optional().default("standard"),
  trackingNumber: z.string().min(3).max(100).optional(),
  trackingUrl: httpUrlSchema.optional().or(z.literal("")),
  items: z.array(shipmentItemSchema).min(1, "At least one item is required").optional(),
  estimatedDeliveryAt: z.string().datetime().optional(),
  notes: z.string().max(500).optional(),
  idempotencyKey: z.string().min(4).max(128).optional(),
  markAsShipped: z.boolean().optional(),
});

export const shipmentStatusEnum = z.enum([
  "pending",
  "manifested",
  "picked_up",
  "in_transit",
  "out_for_delivery",
  "delivered",
  "failed_delivery",
  "returned",
  "cancelled",
]);

export const updateShipmentTrackingSchema = z.object({
  status: shipmentStatusEnum,
  location: z.string().max(150).optional(),
  description: z.string().max(500).optional(),
  trackingNumber: z.string().min(3).max(100).optional(),
  trackingUrl: httpUrlSchema.optional().or(z.literal("")),
  carrier: z.string().min(2).max(50).optional(),
  eventId: z.string().min(1).max(128).optional(),
  timestamp: z.string().datetime().optional(),
});

export const carrierWebhookSchema = z.object({
  trackingNumber: z.string().min(3).max(100),
  status: shipmentStatusEnum,
  eventId: z.string().min(1).max(128),
  timestamp: z.string().datetime().optional(),
  location: z.string().max(150).optional(),
  description: z.string().max(500).optional(),
});

export const logisticsCallbackSchema = z
  .object({
    awb: z.string().optional(),
    awb_code: z.string().optional(),
    shipment_id: z.union([z.string(), z.number()]).optional(),
    order_id: z.union([z.string(), z.number()]).optional(),
    current_status: z.string().optional(),
    current_status_id: z.union([z.string(), z.number()]).optional(),
    courier_name: z.string().optional(),
    current_timestamp: z.string().optional(),
    etd: z.string().optional(),
    scans: z
      .array(
        z
          .object({
            location: z.string().optional(),
            activity: z.string().optional(),
            date: z.string().optional(),
            status: z.string().optional(),
            "sr-status-label": z.string().optional(),
          })
          .passthrough()
      )
      .optional(),
  })
  .passthrough();

export const shipmentListQuerySchema = z.object({
  page: z.coerce.number().int().positive().default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  status: shipmentStatusEnum.optional(),
  carrier: z.string().max(50).optional(),
  orderId: z.string().optional(),
  search: z.string().max(100).optional(),
});

export const createShippingZoneSchema = z.object({
  name: z.string().min(2).max(100),
  code: z.string().min(2).max(50),
  description: z.string().max(300).optional(),
  countries: z.array(z.string().min(2).max(10)).min(1),
  states: z.array(z.string().max(50)).optional().default([]),
  postalCodes: z.array(z.string().max(20)).optional().default([]),
  isActive: z.boolean().optional().default(true),
});

export const createShippingMethodSchema = z
  .object({
    zoneId: z.string().optional(),
    code: z.string().min(2).max(50),
    name: z.string().min(2).max(100),
    description: z.string().max(300).default(""),
    carrier: z.string().min(2).max(50).default("delhivery"),
    rate: z.number().min(0),
    freeShippingThreshold: z.number().min(0).nullable().optional(),
    estimatedDaysMin: z.number().int().min(0).default(2),
    estimatedDaysMax: z.number().int().min(1).default(5),
    isActive: z.boolean().optional().default(true),
  })
  .refine((data) => data.estimatedDaysMin <= data.estimatedDaysMax, {
    message: "estimatedDaysMin must be less than or equal to estimatedDaysMax.",
    path: ["estimatedDaysMax"],
  });

export const trackingIdentifierParamSchema = z.object({
  identifier: z.string().min(3).max(120),
});

export const objectIdParamSchema = z.object({
  id: z.string().regex(/^[a-f\d]{24}$/i, "Invalid ID format."),
});

export const orderIdParamSchema = z.object({
  orderId: z.string().regex(/^[a-f\d]{24}$/i, "Invalid Order ID format."),
});

export const listShippingMethodsQuerySchema = z.object({
  zoneId: z
    .string()
    .regex(/^[a-f\d]{24}$/i, "Invalid zoneId format.")
    .optional(),
});

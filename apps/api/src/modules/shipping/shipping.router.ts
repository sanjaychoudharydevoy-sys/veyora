import { Router } from "express";
import { shippingController } from "./controllers/shipping.controller";
import { requireAuth, requireRole, requirePermission } from "../../middleware/auth";
import { validate } from "../../middleware/validate-request";
import { trackingRateLimiter } from "../../middleware/rate-limiter";
import {
  calculateShippingSchema,
  createShipmentSchema,
  updateShipmentTrackingSchema,
  carrierWebhookSchema,
  logisticsCallbackSchema,
  shipmentListQuerySchema,
  createShippingZoneSchema,
  createShippingMethodSchema,
  trackingIdentifierParamSchema,
  orderIdParamSchema,
  listShippingMethodsQuerySchema,
} from "@veyora/validators";

const router = Router();

// ==========================================
// STOREFRONT & PUBLIC SHIPPING ROUTES
// ==========================================

// 1. Calculate live shipping rates based on postal code & subtotal
router.post(
  "/shipping/calculate-rates",
  validate({ body: calculateShippingSchema }),
  shippingController.calculateRates.bind(shippingController)
);

// 2. Public Tracking lookup by tracking number, shipment number, or shipment ID
router.get(
  "/shipping/track/:identifier",
  trackingRateLimiter,
  validate({ params: trackingIdentifierParamSchema }),
  shippingController.trackShipment.bind(shippingController)
);

// 3. Order Shipments lookup (Requires authentication or verified guest session + ownership, or admin shipping:read)
router.get(
  "/shipping/orders/:orderId",
  validate({ params: orderIdParamSchema }),
  shippingController.getOrderShipments.bind(shippingController)
);

// 3b. Signed Carrier Tracking Webhook (Requires HMAC signature + replay timestamp)
router.post(
  "/shipping/webhooks/:carrier",
  validate({ body: carrierWebhookSchema }),
  shippingController.carrierWebhook.bind(shippingController)
);

// 3c. Neutral Logistics Callback (Shiprocket-compatible: no restricted substrings, x-api-key auth)
router.post(
  "/shipping/callbacks/logistics",
  validate({ body: logisticsCallbackSchema }),
  shippingController.logisticsCallback.bind(shippingController)
);

// ==========================================
// ADMINISTRATOR SHIPPING & FULFILLMENT ROUTES
// ==========================================
router.use("/admin/shipping", requireAuth, requireRole("admin", "superadmin"));
router.use("/admin/shipments", requireAuth, requireRole("admin", "superadmin"));

// 4. Admin List Shipments
router.get(
  "/admin/shipments",
  requirePermission("shipping:read"),
  validate({ query: shipmentListQuerySchema }),
  shippingController.adminListShipments.bind(shippingController)
);

// 5. Admin Get Single Shipment Detail
router.get(
  "/admin/shipments/:id",
  requirePermission("shipping:read"),
  shippingController.adminGetShipment.bind(shippingController)
);

// 6. Admin Create Shipment / Fulfill Order
router.post(
  "/admin/shipments",
  requirePermission("shipping:write"),
  validate({ body: createShipmentSchema }),
  shippingController.adminCreateShipment.bind(shippingController)
);

// 7. Admin Advance Shipment Tracking Status
router.patch(
  "/admin/shipments/:id/tracking",
  requirePermission("shipping:write"),
  validate({ body: updateShipmentTrackingSchema }),
  shippingController.adminUpdateTracking.bind(shippingController)
);

// 7b. Admin Sync Live Tracking From Carrier
router.post(
  "/admin/shipments/:id/sync",
  requirePermission("shipping:write"),
  shippingController.adminSyncTracking.bind(shippingController)
);

// 8. Admin Shipping Zones
router.get(
  "/admin/shipping/zones",
  requirePermission("shipping:read"),
  shippingController.adminListZones.bind(shippingController)
);
router.post(
  "/admin/shipping/zones",
  requirePermission("shipping:write"),
  validate({ body: createShippingZoneSchema }),
  shippingController.adminCreateZone.bind(shippingController)
);

// 9. Admin Shipping Methods
router.get(
  "/admin/shipping/methods",
  requirePermission("shipping:read"),
  validate({ query: listShippingMethodsQuerySchema }),
  shippingController.adminListMethods.bind(shippingController)
);
router.post(
  "/admin/shipping/methods",
  requirePermission("shipping:write"),
  validate({ body: createShippingMethodSchema }),
  shippingController.adminCreateMethod.bind(shippingController)
);

export const shippingRouter = router;

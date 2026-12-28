import { Request, Response, NextFunction } from "express";
import { shippingService } from "../services/shipping.service";
import { ShipmentListQuery, ApiShippingCode } from "@veyora/types";
import { sendSuccess } from "../../../utils/response";
import {
  GUEST_COOKIE_NAME,
  verifySignedGuestToken,
} from "../../auth/services/guest-session.service";
import { UnauthorizedError } from "@veyora/utils";
import { tokenService } from "../../auth/services/token.service";
import { Session } from "../../auth/models/session.model";
import { User } from "../../auth/models/user.model";

export class ShippingController {
  /**
   * POST /shipping/calculate-rates
   */
  public async calculateRates(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const result = await shippingService.calculateRates(req.body);
      sendSuccess(res, {
        statusCode: 200,
        code: ApiShippingCode.SHIPPING_RATES_CALCULATED,
        message: "Shipping rates calculated successfully.",
        data: result,
      });
    } catch (error) {
      next(error);
    }
  }

  /**
   * GET /shipping/track/:identifier
   */
  public async trackShipment(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const { identifier } = req.params;
      const shipment = await shippingService.getPublicTracking(identifier as string);
      sendSuccess(res, {
        statusCode: 200,
        code: ApiShippingCode.SHIPMENT_TRACKED,
        message: "Shipment tracking details retrieved successfully.",
        data: shipment,
      });
    } catch (error) {
      next(error);
    }
  }

  /**
   * GET /shipping/orders/:orderId
   * Supports authenticated customers/admins (Bearer token) and verified guest sessions (signed guest_id).
   */
  public async getOrderShipments(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const { orderId } = req.params;
      let actor = req.user;
      let guestId = req.guestId;

      if (!actor) {
        const authHeader = req.headers.authorization;
        if (authHeader && authHeader.startsWith("Bearer ")) {
          const token = authHeader.substring(7).trim();
          if (token) {
            try {
              const payload = tokenService.verifyAccessToken(token);
              const session = await Session.findById(payload.sessionId);
              if (session && !session.isRevoked && session.expiresAt.getTime() >= Date.now()) {
                const currentUser = await User.findById(payload.sub);
                if (currentUser && currentUser.isActive) {
                  actor = {
                    id: payload.sub,
                    email: payload.email,
                    firstName: "",
                    lastName: "",
                    role: currentUser.role,
                    permissions: currentUser.permissions || [],
                    isEmailVerified: true,
                  };
                }
              }
            } catch {
              // Invalid/expired bearer token
            }
          }
        }
      }

      if (!actor && !guestId) {
        const cookieToken = req.cookies
          ? (req.cookies as Record<string, string>)[GUEST_COOKIE_NAME]
          : undefined;
        const headerToken = req.headers["x-guest-id"] as string | undefined;
        guestId =
          verifySignedGuestToken(cookieToken) || verifySignedGuestToken(headerToken) || undefined;
      }

      if (!actor && !guestId) {
        throw new UnauthorizedError("Authentication is required to view order shipments.");
      }

      const shipments = await shippingService.getShipmentsByOrderId(
        orderId as string,
        actor,
        guestId
      );
      sendSuccess(res, {
        statusCode: 200,
        code: ApiShippingCode.ORDER_SHIPMENTS_FETCHED,
        message: "Order shipments retrieved successfully.",
        data: shipments,
      });
    } catch (error) {
      next(error);
    }
  }

  /**
   * GET /admin/shipments
   */
  public async adminListShipments(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const result = await shippingService.listShipments(req.query as unknown as ShipmentListQuery);
      sendSuccess(res, {
        statusCode: 200,
        code: ApiShippingCode.SHIPMENTS_FETCHED,
        message: "Shipments retrieved successfully.",
        data: result.shipments,
        meta: {
          pagination: {
            page: result.page,
            limit: result.limit,
            total: result.total,
            totalPages: result.pages,
            hasNextPage: result.page < result.pages,
            hasPrevPage: result.page > 1,
          },
        },
        extra: {
          pagination: {
            total: result.total,
            page: result.page,
            limit: result.limit,
            pages: result.pages,
          },
        },
      });
    } catch (error) {
      next(error);
    }
  }

  /**
   * GET /admin/shipments/:id
   */
  public async adminGetShipment(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const { id } = req.params;
      const shipment = await shippingService.getShipment(id as string);
      sendSuccess(res, {
        statusCode: 200,
        code: ApiShippingCode.SHIPMENT_FETCHED,
        message: "Shipment details retrieved successfully.",
        data: shipment,
      });
    } catch (error) {
      next(error);
    }
  }

  /**
   * POST /admin/shipments (Fulfill Order)
   */
  public async adminCreateShipment(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const actor = req.user
        ? { id: req.user.id, email: req.user.email, role: req.user.role }
        : undefined;
      const shipment = await shippingService.createShipment(req.body, actor);
      sendSuccess(res, {
        statusCode: 201,
        code: ApiShippingCode.SHIPMENT_CREATED,
        message: "Shipment manifested successfully",
        data: shipment,
      });
    } catch (error) {
      next(error);
    }
  }

  /**
   * PATCH /admin/shipments/:id/tracking
   */
  public async adminUpdateTracking(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const { id } = req.params;
      const actor = req.user
        ? { id: req.user.id, email: req.user.email, role: req.user.role }
        : undefined;
      const shipment = await shippingService.updateShipmentTracking(id as string, req.body, actor);
      sendSuccess(res, {
        statusCode: 200,
        code: ApiShippingCode.SHIPMENT_TRACKING_UPDATED,
        message: "Shipment tracking updated successfully",
        data: shipment,
      });
    } catch (error) {
      next(error);
    }
  }

  /**
   * POST /admin/shipments/:id/sync
   */
  public async adminSyncTracking(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const { id } = req.params;
      const actor = req.user
        ? { id: req.user.id, email: req.user.email, role: req.user.role }
        : undefined;
      const shipment = await shippingService.syncShipmentFromProvider(id as string, actor);
      sendSuccess(res, {
        statusCode: 200,
        code: ApiShippingCode.SHIPMENT_TRACKING_UPDATED,
        message: "Shipment tracking synced from carrier.",
        data: shipment,
      });
    } catch (error) {
      next(error);
    }
  }

  /**
   * GET /admin/shipping/zones
   */
  public async adminListZones(_req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const zones = await shippingService.listZones();
      sendSuccess(res, {
        statusCode: 200,
        code: ApiShippingCode.SHIPPING_ZONES_FETCHED,
        message: "Shipping zones retrieved successfully.",
        data: zones,
      });
    } catch (error) {
      next(error);
    }
  }

  /**
   * POST /admin/shipping/zones
   */
  public async adminCreateZone(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const zone = await shippingService.createZone(req.body);
      sendSuccess(res, {
        statusCode: 201,
        code: ApiShippingCode.SHIPPING_ZONE_CREATED,
        message: "Shipping zone created successfully",
        data: zone,
      });
    } catch (error) {
      next(error);
    }
  }

  /**
   * GET /admin/shipping/methods
   */
  public async adminListMethods(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const { zoneId } = req.query;
      const methods = await shippingService.listMethods(zoneId as string | undefined);
      sendSuccess(res, {
        statusCode: 200,
        code: ApiShippingCode.SHIPPING_METHODS_FETCHED,
        message: "Shipping methods retrieved successfully.",
        data: methods,
      });
    } catch (error) {
      next(error);
    }
  }

  /**
   * POST /admin/shipping/methods
   */
  public async adminCreateMethod(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const method = await shippingService.createMethod(req.body);
      sendSuccess(res, {
        statusCode: 201,
        code: ApiShippingCode.SHIPPING_METHOD_CREATED,
        message: "Shipping method created successfully",
        data: method,
      });
    } catch (error) {
      next(error);
    }
  }

  /**
   * POST /shipping/webhooks/:carrier
   */
  public async carrierWebhook(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const carrier = String(req.params.carrier || "");
      const rawBody =
        typeof (req as Request & { rawBody?: string }).rawBody === "string"
          ? (req as Request & { rawBody?: string }).rawBody!
          : JSON.stringify(req.body);
      const signature = req.header("x-webhook-signature");
      const timestamp = req.header("x-webhook-timestamp");

      const shipment = await shippingService.handleCarrierWebhook(
        carrier,
        rawBody,
        signature,
        timestamp,
        req.body
      );

      sendSuccess(res, {
        statusCode: 200,
        code: ApiShippingCode.SHIPMENT_TRACKING_UPDATED,
        message: "Carrier webhook processed successfully.",
        data: shipment,
      });
    } catch (error) {
      next(error);
    }
  }

  /**
   * POST /shipping/callbacks/logistics
   * Neutral webhook URL compatible with Shiprocket URL restrictions.
   */
  public async logisticsCallback(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const apiKey = req.header("x-api-key");
      const result = await shippingService.handleShiprocketWebhook(apiKey, req.body);

      sendSuccess(res, {
        statusCode: 200,
        code: ApiShippingCode.SHIPMENT_TRACKING_UPDATED,
        message: result.ignored
          ? "Webhook acknowledged (shipment not found)."
          : "Logistics callback processed successfully.",
        data: result.shipment || { ignored: true },
      });
    } catch (error) {
      next(error);
    }
  }
}

export const shippingController = new ShippingController();

import { randomUUID } from "node:crypto";
import { CarrierType, ShipmentStatus, TrackingEventDto } from "@veyora/types";
import { AppError, logger } from "@veyora/utils";
import { env } from "../../../../config/env";
import {
  IShippingProvider,
  ProviderCreateShipmentParams,
  ProviderRateRequest,
  ProviderShipmentResult,
} from "../shipping-provider.interface";
import { ShiprocketClient, ShiprocketCourierOption } from "./shiprocket-client";
import { mapShiprocketStatus } from "./shiprocket-status-mapper";

function formatShiprocketDate(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(
    date.getHours()
  )}:${pad(date.getMinutes())}`;
}

export class ShiprocketProvider implements IShippingProvider {
  public readonly carrierCode: CarrierType = "shiprocket";
  public readonly carrierName = "Shiprocket";
  public readonly providerMode = "live" as const;

  constructor(private readonly client: ShiprocketClient = new ShiprocketClient()) {}

  public async createShipment(
    params: ProviderCreateShipmentParams
  ): Promise<ProviderShipmentResult> {
    const subtotal =
      params.subtotal ??
      params.items.reduce((sum, item) => sum + Number(item.price) * Number(item.quantity), 0);

    const weightKg = params.weightGrams
      ? Math.max(0.05, Number((params.weightGrams / 1000).toFixed(3)))
      : env.SHIPROCKET_DEFAULT_WEIGHT_KG;

    const length = params.dimensionsCm?.length ?? env.SHIPROCKET_DEFAULT_LENGTH_CM;
    const breadth = params.dimensionsCm?.breadth ?? env.SHIPROCKET_DEFAULT_BREADTH_CM;
    const height = params.dimensionsCm?.height ?? env.SHIPROCKET_DEFAULT_HEIGHT_CM;

    const streetLine = [params.shippingAddress.street, params.shippingAddress.apartment]
      .filter(Boolean)
      .join(", ");

    const orderRes = await this.client.createAdhocOrder({
      order_id: params.orderNumber,
      order_date: formatShiprocketDate(new Date()),
      pickup_location: env.SHIPROCKET_PICKUP_LOCATION,
      billing_customer_name: params.shippingAddress.firstName,
      billing_last_name: params.shippingAddress.lastName || ".",
      billing_address: streetLine,
      billing_city: params.shippingAddress.city,
      billing_pincode: params.shippingAddress.postalCode,
      billing_state: params.shippingAddress.state,
      billing_country: params.shippingAddress.country || "India",
      billing_email: params.customerEmail || "orders@veyora.luxury",
      billing_phone: (params.shippingAddress.phone || "9999999999").replace(/\D/g, "").slice(-10),
      shipping_is_billing: true,
      order_items: params.items.map((item) => ({
        name: item.title,
        sku: item.sku,
        units: item.quantity,
        selling_price: item.price,
      })),
      payment_method: params.paymentMethod || "Prepaid",
      sub_total: subtotal,
      length,
      breadth,
      height,
      weight: weightKg,
    });

    if (!orderRes.shipment_id) {
      throw new AppError(
        "Shiprocket did not return a shipment_id when creating the order.",
        502,
        "SHIPROCKET_CREATE_FAILED"
      );
    }

    let awbCode = orderRes.awb_code || params.customTrackingNumber || "";
    let courierName = orderRes.courier_name || "Shiprocket Courier";
    let courierId = orderRes.courier_company_id ? Number(orderRes.courier_company_id) : undefined;

    if (!awbCode) {
      const awbRes = await this.client.assignAwb({
        shipment_id: orderRes.shipment_id,
        courier_id: params.courierId,
      });
      const awbData = awbRes.response?.data;
      if (!awbData?.awb_code) {
        throw new AppError(
          `Shiprocket failed to assign AWB for shipment ${orderRes.shipment_id}.`,
          502,
          "SHIPROCKET_AWB_FAILED"
        );
      }
      awbCode = awbData.awb_code;
      courierName = awbData.courier_name || courierName;
      courierId = awbData.courier_company_id ?? courierId;
    }

    // Best-effort pickup scheduling and label generation (non-fatal if delayed)
    let pickupScheduledAt: string | undefined;
    try {
      const pickupRes = await this.client.generatePickup([orderRes.shipment_id]);
      if (pickupRes.response?.pickup_scheduled_date) {
        pickupScheduledAt = pickupRes.response.pickup_scheduled_date;
      }
    } catch (err) {
      logger.warn("SHIPROCKET_PICKUP_WARN", "Pickup generation deferred", {
        shipmentId: orderRes.shipment_id,
        error: err instanceof Error ? err.message : String(err),
      });
    }

    let labelUrl = "";
    try {
      const labelRes = await this.client.generateLabel([orderRes.shipment_id]);
      labelUrl = labelRes.label_url || "";
    } catch (err) {
      logger.warn("SHIPROCKET_LABEL_WARN", "Label generation deferred", {
        shipmentId: orderRes.shipment_id,
        error: err instanceof Error ? err.message : String(err),
      });
    }

    const estDays = params.shippingMethod === "express" ? 3 : 5;
    const estDelivery = new Date(Date.now() + estDays * 24 * 60 * 60 * 1000).toISOString();

    return {
      trackingNumber: awbCode,
      trackingUrl: `https://shiprocket.co/tracking/${encodeURIComponent(awbCode)}`,
      carrier: "shiprocket",
      carrierName: courierName,
      providerReferenceId: String(orderRes.shipment_id),
      providerOrderId: String(orderRes.order_id),
      providerShipmentId: String(orderRes.shipment_id),
      providerCourierId: courierId,
      providerMode: "live",
      labelUrl,
      pickupScheduledAt,
      estimatedDeliveryDate: estDelivery,
      initialEvents: [
        {
          id: randomUUID(),
          status: "manifested",
          location: env.SHIPROCKET_PICKUP_LOCATION,
          description: `Shiprocket order #${orderRes.order_id} created and AWB ${awbCode} assigned (${courierName}).`,
          timestamp: new Date().toISOString(),
        },
      ],
    };
  }

  public async trackShipment(trackingNumber: string): Promise<{
    status: ShipmentStatus;
    events: TrackingEventDto[];
  }> {
    const res = await this.client.trackByAwb(trackingNumber);
    const track = res.tracking_data;
    const currentStatusRaw = track?.shipment_track?.[0]?.current_status;
    const activities = track?.shipment_track_activities || [];

    const events: TrackingEventDto[] = activities.map((act) => ({
      id: randomUUID(),
      status: mapShiprocketStatus(act["sr-status-label"] || act.status || act.activity),
      location: act.location || "",
      description: act.activity || act["sr-status-label"] || act.status || "Tracking update",
      timestamp: act.date ? new Date(act.date).toISOString() : new Date().toISOString(),
    }));

    const status = currentStatusRaw
      ? mapShiprocketStatus(currentStatusRaw)
      : events[0]?.status || "in_transit";

    return { status, events };
  }

  public async cancelShipment(trackingNumber: string): Promise<{
    success: boolean;
    message?: string;
  }> {
    await this.client.cancelShipmentByAwbs([trackingNumber]);
    return {
      success: true,
      message: `Shiprocket shipment ${trackingNumber} cancelled.`,
    };
  }

  public async checkServiceability(
    request: ProviderRateRequest & { cod?: boolean }
  ): Promise<ShiprocketCourierOption[]> {
    const pickupPostcode = env.SHIPROCKET_PICKUP_PINCODE.trim();
    if (!pickupPostcode) {
      return [];
    }

    const weightKg = request.weightGrams
      ? Math.max(0.05, Number((request.weightGrams / 1000).toFixed(3)))
      : env.SHIPROCKET_DEFAULT_WEIGHT_KG;

    const res = await this.client.checkServiceability({
      pickupPostcode,
      deliveryPostcode: request.destinationPostalCode,
      weightKg,
      cod: request.cod ? 1 : 0,
    });

    return res.data?.available_courier_companies || [];
  }
}

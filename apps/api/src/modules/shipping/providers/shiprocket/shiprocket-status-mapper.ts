import { ShipmentStatus } from "@veyora/types";

const SHIPROCKET_STATUS_MAP: Record<string, ShipmentStatus> = {
  "AWB ASSIGNED": "manifested",
  "LABEL GENERATED": "manifested",
  "PICKUP SCHEDULED": "manifested",
  "PICKUP QUEUED": "manifested",
  "MANIFEST GENERATED": "manifested",
  "PICKED UP": "picked_up",
  SHIPPED: "picked_up",
  "IN TRANSIT": "in_transit",
  "REACHED AT DESTINATION HUB": "in_transit",
  "OUT FOR DELIVERY": "out_for_delivery",
  DELIVERED: "delivered",
  UNDELIVERED: "failed_delivery",
  NDR: "failed_delivery",
  "FAILED DELIVERY": "failed_delivery",
  "DELIVERY ATTEMPTED": "failed_delivery",
  "RTO INITIATED": "returned",
  "RTO IN TRANSIT": "returned",
  "RTO DELIVERED": "returned",
  "RTO ACKNOWLEDGED": "returned",
  CANCELLED: "cancelled",
  CANCELED: "cancelled",
  "PICKUP CANCELLED": "cancelled",
};

/**
 * Maps Shiprocket textual status labels or numeric status codes to Veyora's canonical ShipmentStatus.
 */
export function mapShiprocketStatus(rawStatus?: string | number | null): ShipmentStatus {
  if (rawStatus === undefined || rawStatus === null) {
    return "in_transit";
  }

  const normalized = String(rawStatus).trim().toUpperCase();
  if (SHIPROCKET_STATUS_MAP[normalized]) {
    return SHIPROCKET_STATUS_MAP[normalized];
  }

  if (normalized.includes("RTO") || normalized.includes("RETURN")) {
    return "returned";
  }
  if (normalized.includes("CANCEL")) {
    return "cancelled";
  }
  if (normalized.includes("DELIVERED") && !normalized.includes("UNDELIVERED")) {
    return "delivered";
  }
  if (normalized.includes("OUT FOR DELIVERY")) {
    return "out_for_delivery";
  }
  if (
    normalized.includes("UNDELIVERED") ||
    normalized.includes("NDR") ||
    normalized.includes("FAIL")
  ) {
    return "failed_delivery";
  }
  if (normalized.includes("PICKED UP") || normalized === "SHIPPED") {
    return "picked_up";
  }
  if (
    normalized.includes("MANIFEST") ||
    normalized.includes("AWB") ||
    normalized.includes("PICKUP SCHEDULED")
  ) {
    return "manifested";
  }

  return "in_transit";
}

export function isRtoStatus(rawStatus?: string | number | null): boolean {
  if (!rawStatus) return false;
  return String(rawStatus).trim().toUpperCase().includes("RTO");
}

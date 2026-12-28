import { describe, it, expect, vi } from "vitest";
import { ShiprocketProvider } from "../shiprocket.provider";
import { mapShiprocketStatus } from "../shiprocket-status-mapper";
import { ShiprocketClient } from "../shiprocket-client";

describe("mapShiprocketStatus", () => {
  it("maps Shiprocket forward, NDR, and RTO statuses accurately", () => {
    expect(mapShiprocketStatus("AWB ASSIGNED")).toBe("manifested");
    expect(mapShiprocketStatus("PICKED UP")).toBe("picked_up");
    expect(mapShiprocketStatus("IN TRANSIT")).toBe("in_transit");
    expect(mapShiprocketStatus("OUT FOR DELIVERY")).toBe("out_for_delivery");
    expect(mapShiprocketStatus("DELIVERED")).toBe("delivered");
    expect(mapShiprocketStatus("UNDELIVERED")).toBe("failed_delivery");
    expect(mapShiprocketStatus("NDR")).toBe("failed_delivery");
    expect(mapShiprocketStatus("RTO INITIATED")).toBe("returned");
    expect(mapShiprocketStatus("RTO DELIVERED")).toBe("returned");
    expect(mapShiprocketStatus("CANCELLED")).toBe("cancelled");
  });
});

describe("ShiprocketProvider", () => {
  it("orchestrates adhoc order, AWB assignment, pickup, and label generation", async () => {
    const clientMock = {
      createAdhocOrder: vi.fn().mockResolvedValue({
        order_id: 9001,
        shipment_id: 8001,
      }),
      assignAwb: vi.fn().mockResolvedValue({
        awb_assign_status: 1,
        response: {
          data: {
            awb_code: "SR123456789",
            courier_company_id: 24,
            courier_name: "Delhivery Surface",
          },
        },
      }),
      generatePickup: vi.fn().mockResolvedValue({
        pickup_status: 1,
        response: { pickup_scheduled_date: "2026-12-29T10:00:00.000Z" },
      }),
      generateLabel: vi.fn().mockResolvedValue({
        label_created: 1,
        label_url: "https://shiprocket.s3.amazonaws.com/label-8001.pdf",
      }),
      trackByAwb: vi.fn(),
      cancelShipmentByAwbs: vi.fn(),
      checkServiceability: vi.fn(),
    } as unknown as ShiprocketClient;

    const provider = new ShiprocketProvider(clientMock);
    const result = await provider.createShipment({
      orderId: "ord_1",
      orderNumber: "VEY-2026-1001",
      shippingAddress: {
        firstName: "Aarav",
        lastName: "Mehta",
        street: "12 MG Road",
        city: "Mumbai",
        state: "Maharashtra",
        postalCode: "400001",
        country: "India",
        phone: "+919876543210",
      },
      items: [
        {
          orderItemId: "item_1",
          productId: "prod_1",
          sku: "V-KURTI-01",
          title: "Ivory Silk Kurti",
          quantity: 1,
          price: 2499,
        },
      ],
      paymentMethod: "Prepaid",
      subtotal: 2499,
    });

    expect(result.trackingNumber).toBe("SR123456789");
    expect(result.carrier).toBe("shiprocket");
    expect(result.carrierName).toBe("Delhivery Surface");
    expect(result.providerOrderId).toBe("9001");
    expect(result.providerShipmentId).toBe("8001");
    expect(result.providerCourierId).toBe(24);
    expect(result.labelUrl).toBe("https://shiprocket.s3.amazonaws.com/label-8001.pdf");
    expect(result.providerMode).toBe("live");
    expect(result.initialEvents[0]?.status).toBe("manifested");
  });

  it("cancels shipment via Shiprocket AWB cancellation API", async () => {
    const clientMock = {
      cancelShipmentByAwbs: vi.fn().mockResolvedValue({ message: "Cancelled" }),
    } as unknown as ShiprocketClient;

    const provider = new ShiprocketProvider(clientMock);
    const res = await provider.cancelShipment("SR123456789");
    expect(res.success).toBe(true);
    expect(clientMock.cancelShipmentByAwbs).toHaveBeenCalledWith(["SR123456789"]);
  });
});

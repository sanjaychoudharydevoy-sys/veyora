import { describe, it, expect, vi, beforeEach } from "vitest";
import { ShippingService } from "../../../services/shipping.service";
import { ShipmentModel } from "../../../models/shipment.model";
import { env } from "../../../../../config/env";

describe("ShippingService.handleShiprocketWebhook", () => {
  const service = new ShippingService();

  beforeEach(() => {
    vi.restoreAllMocks();
    (env as { SHIPROCKET_WEBHOOK_SECRET: string }).SHIPROCKET_WEBHOOK_SECRET =
      "sr_test_webhook_secret_key";
  });

  it("rejects missing or invalid x-api-key header with 401", async () => {
    await expect(
      service.handleShiprocketWebhook(undefined, { awb: "SR123", current_status: "IN TRANSIT" })
    ).rejects.toThrow(/Missing x-api-key/);

    await expect(
      service.handleShiprocketWebhook("wrong_secret", {
        awb: "SR123",
        current_status: "IN TRANSIT",
      })
    ).rejects.toThrow(/Invalid webhook security token/);
  });

  it("returns ignored=true cleanly when shipment is not found", async () => {
    vi.spyOn(ShipmentModel, "findOne").mockResolvedValue(null);

    const res = await service.handleShiprocketWebhook("sr_test_webhook_secret_key", {
      awb: "UNKNOWN_AWB",
      current_status: "IN TRANSIT",
    });

    expect(res).toEqual({ ignored: true });
  });

  it("maps Shiprocket RTO/NDR payloads and delegates to updateShipmentTracking", async () => {
    const mockShipment = {
      _id: "ship_1",
      trackingNumber: "SR999",
      rtoInitiatedAt: null,
      ndrReason: null,
      save: vi.fn().mockResolvedValue(undefined),
    };
    vi.spyOn(ShipmentModel, "findOne").mockResolvedValue(mockShipment as never);
    const updateSpy = vi
      .spyOn(service, "updateShipmentTracking")
      .mockResolvedValue({ id: "ship_1", status: "returned" } as never);

    const res = await service.handleShiprocketWebhook("sr_test_webhook_secret_key", {
      awb: "SR999",
      current_status: "RTO INITIATED",
      current_timestamp: "2026-12-28T10:00:00.000Z",
      scans: [
        {
          location: "Mumbai Hub",
          activity: "Customer refused delivery - RTO initiated",
          date: "2026-12-28T10:00:00.000Z",
        },
      ],
    });

    expect(mockShipment.rtoInitiatedAt).toBeInstanceOf(Date);
    expect(mockShipment.save).toHaveBeenCalled();
    expect(updateSpy).toHaveBeenCalledWith(
      "ship_1",
      expect.objectContaining({
        status: "returned",
        location: "Mumbai Hub",
        description: "Customer refused delivery - RTO initiated",
      }),
      expect.objectContaining({ id: "webhook:shiprocket" })
    );
    expect(res.shipment?.status).toBe("returned");
  });
});

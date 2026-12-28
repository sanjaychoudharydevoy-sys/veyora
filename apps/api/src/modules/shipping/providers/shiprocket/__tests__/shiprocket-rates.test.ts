import { describe, it, expect, vi, beforeEach } from "vitest";
import { ShippingService } from "../../../services/shipping.service";
import { ShippingZoneModel } from "../../../models/shipping-zone.model";
import { ShippingMethodModel } from "../../../models/shipping-method.model";
import { providerRegistry } from "../../provider-registry";
import { env } from "../../../../../config/env";

describe("ShippingService.calculateRates — Shiprocket Live Serviceability & Fallback", () => {
  const service = new ShippingService();

  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(service, "seedDefaultShippingConfig").mockResolvedValue(undefined);
    vi.spyOn(ShippingZoneModel, "findOne").mockResolvedValue({
      _id: "zone_in",
      name: "India National",
      code: "IN_STD",
    } as never);
    vi.spyOn(ShippingMethodModel, "find").mockResolvedValue([
      {
        _id: "m_1",
        code: "standard",
        name: "DB Standard",
        description: "Fallback rate",
        carrier: "delhivery",
        rate: 150,
        freeShippingThreshold: 2000,
        estimatedDaysMin: 3,
        estimatedDaysMax: 5,
      },
    ] as never);
  });

  it("uses live Shiprocket serviceability quotes when enabled and falls back to DB on error", async () => {
    (env as { SHIPROCKET_ENABLED: boolean }).SHIPROCKET_ENABLED = true;
    (env as { SHIPROCKET_PICKUP_PINCODE: string }).SHIPROCKET_PICKUP_PINCODE = "400001";

    vi.spyOn(providerRegistry, "getProvider").mockReturnValue({
      providerMode: "live",
      checkServiceability: vi.fn().mockResolvedValue([
        {
          courier_company_id: 10,
          courier_name: "Blue Dart Air",
          rate: 95,
          estimated_delivery_days: "3",
        },
      ]),
    } as never);

    const liveResult = await service.calculateRates({
      destinationPostalCode: "560001",
      destinationCountry: "IN",
      subtotal: 1200,
    });

    expect(liveResult.quotes).toHaveLength(1);
    expect(liveResult.quotes[0]?.carrier).toBe("shiprocket");
    expect(liveResult.quotes[0]?.name).toBe("Blue Dart Air");
    expect(liveResult.quotes[0]?.amount).toBe(95);

    // Now test fallback when Shiprocket throws
    vi.spyOn(providerRegistry, "getProvider").mockReturnValue({
      providerMode: "live",
      checkServiceability: vi.fn().mockRejectedValue(new Error("Shiprocket timeout")),
    } as never);

    const fallbackResult = await service.calculateRates({
      destinationPostalCode: "560001",
      destinationCountry: "IN",
      subtotal: 1200,
    });

    expect(fallbackResult.quotes).toHaveLength(1);
    expect(fallbackResult.quotes[0]?.name).toBe("DB Standard");
    expect(fallbackResult.quotes[0]?.amount).toBe(150);
  });
});

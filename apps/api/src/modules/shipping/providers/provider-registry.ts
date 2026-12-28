import { CarrierType } from "@veyora/types";
import { AppError, BadRequestError } from "@veyora/utils";
import { env } from "../../../config/env";
import { IShippingProvider } from "./shipping-provider.interface";
import { MockLogisticsProvider } from "./mock-logistics.provider";
import { ShiprocketProvider } from "./shiprocket/shiprocket.provider";

const SUPPORTED_CARRIERS: ReadonlyArray<{ code: CarrierType; name: string }> = [
  { code: "delhivery", name: "Delhivery Express" },
  { code: "shiprocket", name: "Shiprocket Air" },
  { code: "bluedart", name: "Blue Dart Apex" },
  { code: "fedex", name: "FedEx Priority" },
  { code: "dhl", name: "DHL Express" },
  { code: "custom", name: "Veyora White-Glove Valet" },
];

export class ShippingProviderRegistry {
  private static instance: ShippingProviderRegistry;
  private liveProviders: Map<string, IShippingProvider> = new Map();
  private mockProviders: Map<string, IShippingProvider> = new Map();

  private constructor() {
    for (const carrier of SUPPORTED_CARRIERS) {
      this.mockProviders.set(carrier.code, new MockLogisticsProvider(carrier.code, carrier.name));
    }

    if (env.SHIPROCKET_ENABLED) {
      this.register(new ShiprocketProvider());
    }
  }

  public static getInstance(): ShippingProviderRegistry {
    if (!ShippingProviderRegistry.instance) {
      ShippingProviderRegistry.instance = new ShippingProviderRegistry();
    }
    return ShippingProviderRegistry.instance;
  }

  public register(provider: IShippingProvider): void {
    const key = provider.carrierCode.toLowerCase();
    if (provider.providerMode === "live") {
      this.liveProviders.set(key, provider);
    } else {
      this.mockProviders.set(key, provider);
    }
  }

  public isMockModeEnabled(): boolean {
    const nodeEnv = process.env["NODE_ENV"] || "development";
    if (nodeEnv === "production") {
      return false;
    }
    const flag = process.env["ALLOW_MOCK_SHIPPING"];
    if (nodeEnv === "test") {
      return flag !== "false";
    }
    return flag === "true";
  }

  public getProvider(carrierCode?: CarrierType | string): IShippingProvider {
    const normalized = (carrierCode || "delhivery").toLowerCase().trim();
    const isKnown =
      SUPPORTED_CARRIERS.some((c) => c.code === normalized) || this.liveProviders.has(normalized);
    if (!isKnown) {
      throw new BadRequestError(`Unsupported shipping carrier "${carrierCode}".`);
    }

    const live = this.liveProviders.get(normalized);
    if (live) {
      return live;
    }

    if (!this.isMockModeEnabled()) {
      throw new AppError(
        `No live shipping carrier integration configured for "${normalized}" and mock shipping is disabled (NODE_ENV=${process.env["NODE_ENV"] || "development"}).`,
        503,
        "SHIPPING_PROVIDER_UNAVAILABLE"
      );
    }

    const mock = this.mockProviders.get(normalized);
    if (!mock) {
      throw new BadRequestError(`Unsupported shipping carrier "${carrierCode}".`);
    }
    return mock;
  }
}

export const providerRegistry = ShippingProviderRegistry.getInstance();

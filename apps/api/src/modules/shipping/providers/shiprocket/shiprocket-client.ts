import { AppError, logger } from "@veyora/utils";
import { env } from "../../../../config/env";
import { createRedisClient } from "../../../../infrastructure/redis/redis-client";

const REDIS_TOKEN_KEY = "veyora:shiprocket:auth_token";
// Shiprocket JWTs are valid for 240 hours (10 days). Cache for 9 days to refresh proactively.
const TOKEN_TTL_SECONDS = 9 * 24 * 60 * 60;

export interface ShiprocketClientConfig {
  baseUrl: string;
  email: string;
  password: string;
  timeoutMs: number;
}

export interface ShiprocketServiceabilityParams {
  pickupPostcode: string;
  deliveryPostcode: string;
  weightKg: number;
  cod: 0 | 1;
}

export interface ShiprocketCourierOption {
  courier_company_id: number;
  courier_name: string;
  rate: number;
  cod_charges?: number;
  freight_charge?: number;
  estimated_delivery_days?: string;
  etd?: string;
  rating?: number;
  is_surface?: boolean;
  suppression_dates?: unknown;
}

export interface ShiprocketServiceabilityResponse {
  status: number;
  data?: {
    available_courier_companies?: ShiprocketCourierOption[];
    recommended_courier_company_id?: number;
  };
}

export interface ShiprocketCreateOrderPayload {
  order_id: string;
  order_date: string;
  pickup_location: string;
  billing_customer_name: string;
  billing_last_name: string;
  billing_address: string;
  billing_address_2?: string;
  billing_city: string;
  billing_pincode: string;
  billing_state: string;
  billing_country: string;
  billing_email: string;
  billing_phone: string;
  shipping_is_billing: boolean;
  order_items: Array<{
    name: string;
    sku: string;
    units: number;
    selling_price: number;
    discount?: number;
    tax?: number;
    hsn?: string | number;
  }>;
  payment_method: "Prepaid" | "COD";
  sub_total: number;
  length: number;
  breadth: number;
  height: number;
  weight: number;
}

export interface ShiprocketCreateOrderResponse {
  order_id: number;
  shipment_id: number;
  status?: string;
  status_code?: number;
  onboarding_completed_now?: number;
  awb_code?: string;
  courier_company_id?: string | number;
  courier_name?: string;
}

export interface ShiprocketAssignAwbResponse {
  awb_assign_status?: number;
  response?: {
    data?: {
      awb_code?: string;
      courier_company_id?: number;
      courier_name?: string;
      assigned_date_time?: { date?: string };
    };
  };
}

export interface ShiprocketLabelResponse {
  label_created?: number;
  label_url?: string;
  response?: string;
}

export interface ShiprocketManifestResponse {
  status?: number;
  manifest_url?: string;
}

export interface ShiprocketPickupResponse {
  pickup_status?: number;
  response?: {
    pickup_scheduled_date?: string;
    pickup_token_number?: string;
    data?: string;
  };
}

export interface ShiprocketTrackResponse {
  tracking_data?: {
    track_status?: number;
    shipment_status?: number;
    shipment_track?: Array<{
      awb_code?: string;
      courier_name?: string;
      current_status?: string;
      edd?: string;
      delivered_date?: string;
      pickup_date?: string;
    }>;
    shipment_track_activities?: Array<{
      date?: string;
      status?: string;
      activity?: string;
      location?: string;
      "sr-status"?: string;
      "sr-status-label"?: string;
    }>;
  };
}

interface RedisLike {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, mode: "EX", duration: number): Promise<unknown>;
  del(key: string): Promise<unknown>;
}

/**
 * Manages Shiprocket 240-hour JWT Bearer tokens with in-memory + Redis caching
 * and singleflight login deduplication.
 */
export class ShiprocketTokenManager {
  private cachedToken: string | null = null;
  private expiresAtMs = 0;
  private inFlightLogin: Promise<string> | null = null;
  private redis: RedisLike | null;

  constructor(
    private readonly config: ShiprocketClientConfig,
    private readonly fetchImpl: typeof fetch = fetch,
    redisClient?: RedisLike | null
  ) {
    if (redisClient !== undefined) {
      this.redis = redisClient;
    } else {
      try {
        this.redis = createRedisClient() as unknown as RedisLike;
      } catch {
        this.redis = null;
      }
    }
  }

  public async getToken(): Promise<string> {
    if (this.cachedToken && Date.now() < this.expiresAtMs) {
      return this.cachedToken;
    }

    if (this.redis) {
      try {
        const stored = await this.redis.get(REDIS_TOKEN_KEY);
        if (stored) {
          this.cachedToken = stored;
          this.expiresAtMs = Date.now() + 60 * 60 * 1000;
          return stored;
        }
      } catch (err) {
        logger.warn("SHIPROCKET_REDIS_GET_FAILED", "Unable to read cached Shiprocket token", {
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    return this.loginWithSingleflight();
  }

  public async invalidateToken(): Promise<void> {
    this.cachedToken = null;
    this.expiresAtMs = 0;
    if (this.redis) {
      await this.redis.del(REDIS_TOKEN_KEY).catch(() => undefined);
    }
  }

  private async loginWithSingleflight(): Promise<string> {
    if (this.inFlightLogin) {
      return this.inFlightLogin;
    }

    this.inFlightLogin = this.performLogin().finally(() => {
      this.inFlightLogin = null;
    });

    return this.inFlightLogin;
  }

  private async performLogin(): Promise<string> {
    if (!this.config.email || !this.config.password) {
      throw new AppError(
        "Shiprocket API credentials are not configured.",
        503,
        "SHIPPING_PROVIDER_UNAVAILABLE"
      );
    }

    const url = `${this.config.baseUrl.replace(/\/+$/, "")}/auth/login`;
    let res: Response;
    try {
      res = await this.fetchImpl(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: this.config.email,
          password: this.config.password,
        }),
        signal: AbortSignal.timeout(this.config.timeoutMs),
      });
    } catch (err) {
      throw new AppError(
        `Shiprocket authentication request failed: ${err instanceof Error ? err.message : "Network error"}`,
        502,
        "SHIPROCKET_AUTH_FAILED"
      );
    }

    if (!res.ok) {
      throw new AppError(
        `Shiprocket authentication rejected with status ${res.status}.`,
        502,
        "SHIPROCKET_AUTH_FAILED"
      );
    }

    const data = (await res.json()) as { token?: string };
    if (!data?.token) {
      throw new AppError(
        "Shiprocket authentication response did not include a token.",
        502,
        "SHIPROCKET_AUTH_FAILED"
      );
    }

    this.cachedToken = data.token;
    this.expiresAtMs = Date.now() + TOKEN_TTL_SECONDS * 1000;

    if (this.redis) {
      await this.redis
        .set(REDIS_TOKEN_KEY, data.token, "EX", TOKEN_TTL_SECONDS)
        .catch(() => undefined);
    }

    return data.token;
  }
}

/**
 * Low-level HTTP client for Shiprocket REST API v2 (`/v1/external`).
 * Handles Bearer injection, automatic 401 token refresh, and timeouts.
 */
export class ShiprocketClient {
  private readonly baseUrl: string;
  private readonly timeoutMs: number;
  private readonly tokenManager: ShiprocketTokenManager;

  constructor(
    config?: Partial<ShiprocketClientConfig>,
    private readonly fetchImpl: typeof fetch = fetch,
    tokenManager?: ShiprocketTokenManager
  ) {
    const resolvedConfig: ShiprocketClientConfig = {
      baseUrl: (config?.baseUrl || env.SHIPROCKET_BASE_URL).replace(/\/+$/, ""),
      email: config?.email ?? env.SHIPROCKET_API_EMAIL,
      password: config?.password ?? env.SHIPROCKET_API_PASSWORD,
      timeoutMs: config?.timeoutMs ?? env.SHIPROCKET_TIMEOUT_MS,
    };
    this.baseUrl = resolvedConfig.baseUrl;
    this.timeoutMs = resolvedConfig.timeoutMs;
    this.tokenManager = tokenManager || new ShiprocketTokenManager(resolvedConfig, fetchImpl);
  }

  public async checkServiceability(
    params: ShiprocketServiceabilityParams
  ): Promise<ShiprocketServiceabilityResponse> {
    const qs = new URLSearchParams({
      pickup_postcode: params.pickupPostcode,
      delivery_postcode: params.deliveryPostcode,
      weight: String(params.weightKg),
      cod: String(params.cod),
    });
    return this.request<ShiprocketServiceabilityResponse>(
      "GET",
      `/courier/serviceability/?${qs.toString()}`
    );
  }

  public async createAdhocOrder(
    payload: ShiprocketCreateOrderPayload
  ): Promise<ShiprocketCreateOrderResponse> {
    return this.request<ShiprocketCreateOrderResponse>("POST", "/orders/create/adhoc", payload);
  }

  public async assignAwb(payload: {
    shipment_id: number;
    courier_id?: number;
  }): Promise<ShiprocketAssignAwbResponse> {
    return this.request<ShiprocketAssignAwbResponse>("POST", "/courier/assign/awb", payload);
  }

  public async generatePickup(shipmentIds: number[]): Promise<ShiprocketPickupResponse> {
    return this.request<ShiprocketPickupResponse>("POST", "/courier/generate/pickup", {
      shipment_id: shipmentIds,
    });
  }

  public async generateLabel(shipmentIds: number[]): Promise<ShiprocketLabelResponse> {
    return this.request<ShiprocketLabelResponse>("POST", "/courier/generate/label", {
      shipment_id: shipmentIds,
    });
  }

  public async generateManifest(shipmentIds: number[]): Promise<ShiprocketManifestResponse> {
    return this.request<ShiprocketManifestResponse>("POST", "/manifests/generate", {
      shipment_id: shipmentIds,
    });
  }

  public async cancelOrder(orderIds: number[]): Promise<Record<string, unknown>> {
    return this.request<Record<string, unknown>>("POST", "/orders/cancel", {
      order_ids: orderIds,
    });
  }

  public async cancelShipmentByAwbs(awbs: string[]): Promise<Record<string, unknown>> {
    return this.request<Record<string, unknown>>("POST", "/orders/cancel/shipment/awbs", {
      awbs,
    });
  }

  public async trackByAwb(awb: string): Promise<ShiprocketTrackResponse> {
    return this.request<ShiprocketTrackResponse>(
      "GET",
      `/courier/track/awb/${encodeURIComponent(awb)}`
    );
  }

  private async request<T>(
    method: "GET" | "POST",
    path: string,
    body?: unknown,
    attempt = 0
  ): Promise<T> {
    const token = await this.tokenManager.getToken();
    const url = `${this.baseUrl}${path}`;

    let res: Response;
    try {
      res = await this.fetchImpl(url, {
        method,
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (err) {
      if (method === "GET" && attempt === 0) {
        return this.request<T>(method, path, body, attempt + 1);
      }
      throw new AppError(
        `Shiprocket API network error (${method} ${path}): ${err instanceof Error ? err.message : "Unknown error"}`,
        502,
        "SHIPROCKET_API_ERROR"
      );
    }

    if (res.status === 401 && attempt === 0) {
      await this.tokenManager.invalidateToken();
      return this.request<T>(method, path, body, attempt + 1);
    }

    if (res.status >= 500 && method === "GET" && attempt === 0) {
      return this.request<T>(method, path, body, attempt + 1);
    }

    const text = await res.text();
    let parsed: Record<string, unknown> = {};
    if (text) {
      try {
        parsed = JSON.parse(text) as Record<string, unknown>;
      } catch {
        parsed = { raw: text };
      }
    }

    if (!res.ok) {
      const remoteMessage =
        (typeof parsed["message"] === "string" && parsed["message"]) ||
        `Shiprocket API failed with HTTP ${res.status}`;
      throw new AppError(remoteMessage, res.status >= 500 ? 502 : 400, "SHIPROCKET_API_ERROR");
    }

    return parsed as T;
  }
}

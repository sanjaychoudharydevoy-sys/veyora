import express, { Application } from "express";
import helmet from "helmet";
import cors from "cors";
import compression from "compression";
import cookieParser from "cookie-parser";
import swaggerUi from "swagger-ui-express";
import { env } from "./config/env";
import { requestId } from "./middleware/request-id";
import { requestLogger } from "./middleware/request-logger";
import { apiRateLimiter } from "./middleware/rate-limiter";
import { errorHandler } from "./middleware/error-handler";
import { notFoundHandler } from "./middleware/not-found";
import { healthRouter } from "./modules/health/health.router";
import { systemRouter } from "./modules/system/system.router";
import { SystemController } from "./modules/system/system.controller";
import { authRouter } from "./modules/auth/auth.router";
import { catalogRouter } from "./modules/catalog/catalog.router";
import { inventoryRouter } from "./modules/inventory/inventory.router";
import { cartRouter } from "./modules/cart/cart.router";
import { wishlistRouter } from "./modules/wishlist/wishlist.router";
import { addressRouter } from "./modules/checkout/address.router";
import { checkoutRouter } from "./modules/checkout/checkout.router";
import { paymentRouter } from "./modules/payment/payment.router";
import { couponRouter } from "./modules/coupon/coupon.router";
import { customerRouter } from "./modules/customer/customer.router";
import { reviewRouter } from "./modules/review/review.router";
import { shippingRouter } from "./modules/shipping/shipping.router";
import { notificationRouter } from "./modules/notification/notification.router";
import { analyticsRouter } from "./modules/analytics/analytics.router";
import { rbacRouter } from "./modules/rbac/rbac.router";
import { searchRouter } from "./modules/search/search.router";
import { profileRouter } from "./modules/profile/profile.router";
import { newsletterRouter } from "./modules/newsletter/newsletter.router";
import { storefrontRouter } from "./modules/storefront/storefront.router";
import { emailRouter } from "./modules/email/email.router";
import { adminMediaRouter } from "./modules/media/admin-media.router";
import { openApiSpec } from "./docs/openapi";

export function createApp(): Application {
  const app = express();

  // 1. Trust proxy in deployed environments (production & staging) behind reverse proxy
  if (env.NODE_ENV === "production" || env.NODE_ENV === "staging") {
    app.set("trust proxy", 1);
  }

  // 2. Request Identification & Tracking
  app.use(requestId);

  // 3. Security Headers
  app.use(
    helmet({
      contentSecurityPolicy: env.NODE_ENV === "production" ? undefined : false,
      crossOriginResourcePolicy: { policy: "cross-origin" },
    })
  );

  // 4. CORS Configuration
  const configuredOrigins =
    env.CORS_ORIGIN === "*" ? ["*"] : env.CORS_ORIGIN.split(",").map((o) => o.trim());

  app.use(
    cors({
      origin: (origin, callback) => {
        // Allow requests with no origin (e.g. mobile apps, curl, server-to-server)
        if (!origin) {
          return callback(null, true);
        }
        if (configuredOrigins.includes("*") || configuredOrigins.includes(origin)) {
          return callback(null, true);
        }
        // In development, automatically allow any port on localhost, 127.0.0.1, or ngrok tunnels
        if (env.NODE_ENV !== "production") {
          const isLocalhostOrTunnel =
            /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin) ||
            origin.endsWith(".ngrok-free.dev") ||
            origin.endsWith(".ngrok.io") ||
            origin.endsWith(".ngrok-free.app");
          if (isLocalhostOrTunnel) {
            return callback(null, true);
          }
        }
        return callback(null, false);
      },
      credentials: true,
      methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
      exposedHeaders: ["X-Request-Id", "RateLimit-Limit", "RateLimit-Remaining", "RateLimit-Reset"],
    })
  );

  // 5. Cookie Parsing with secret
  app.use(cookieParser(env.COOKIE_SECRET));

  // 5b. HTTP Response Compression (Gzip/Deflate with 1024-byte threshold)
  app.use(compression({ threshold: 1024 }));

  // 6. Request Body Parsers with configurable size limits
  app.use(
    express.json({
      limit: env.BODY_LIMIT,
      verify: (req: express.Request & { rawBody?: string }, _res, buf) => {
        req.rawBody = buf.toString("utf8");
      },
    })
  );
  app.use(express.urlencoded({ extended: true, limit: env.BODY_LIMIT }));

  // 7. Structured Pino Request Logging
  if (env.NODE_ENV !== "test") {
    app.use(requestLogger);
  }

  // 8. Top-level Liveness/Readiness Health Probes & Prometheus Metrics
  app.use("/health", healthRouter);
  app.get("/metrics", SystemController.getMetrics);

  // 9. OpenAPI Documentation UI
  app.use("/api/docs", swaggerUi.serve, swaggerUi.setup(openApiSpec));
  app.use("/docs", swaggerUi.serve, swaggerUi.setup(openApiSpec));

  // 10. Rate Limiting & Cache-Control Policy for API routes
  app.use(env.API_PREFIX, apiRateLimiter);
  app.use(env.API_PREFIX, (req, res, next) => {
    const publicCacheablePaths = [
      "/storefront/homepage",
      "/storefront/hero-slides",
      "/storefront/categories",
      "/storefront/banners",
      "/products",
      "/products/facets",
      "/categories",
      "/brands",
      "/collections",
    ];
    const isPublicGet =
      req.method === "GET" &&
      !req.headers.authorization &&
      publicCacheablePaths.some((p) => req.path === p || req.path.startsWith(`${p}/`));

    if (isPublicGet) {
      res.setHeader("Cache-Control", "public, s-maxage=60, stale-while-revalidate=300");
      res.vary("Origin, Authorization");
    } else {
      res.setHeader("Cache-Control", "private, no-store");
    }
    next();
  });

  // 11. API V1 Routes
  const apiV1Router = express.Router();
  apiV1Router.use("/health", healthRouter);
  apiV1Router.use("/system", systemRouter);
  apiV1Router.use("/", systemRouter);
  apiV1Router.use("/auth", authRouter);
  apiV1Router.use("/", catalogRouter);
  apiV1Router.use("/", inventoryRouter);
  apiV1Router.use("/", cartRouter);
  apiV1Router.use("/", wishlistRouter);
  apiV1Router.use("/", addressRouter);
  apiV1Router.use("/", checkoutRouter);
  apiV1Router.use("/", paymentRouter);
  apiV1Router.use("/", couponRouter);
  apiV1Router.use("/", customerRouter);
  apiV1Router.use("/", reviewRouter);
  apiV1Router.use("/", shippingRouter);
  apiV1Router.use("/", notificationRouter);
  apiV1Router.use("/", analyticsRouter);
  apiV1Router.use("/", rbacRouter);
  apiV1Router.use("/", profileRouter);
  apiV1Router.use("/search", searchRouter);
  apiV1Router.use("/", newsletterRouter);
  apiV1Router.use("/", storefrontRouter);
  apiV1Router.use("/", emailRouter);
  apiV1Router.use("/", adminMediaRouter);

  app.use(env.API_PREFIX, apiV1Router);

  // 12. 404 & Centralized Error Handling
  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}

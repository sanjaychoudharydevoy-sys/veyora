# Authentication & Session Architecture

This document describes Veyora's hardened authentication, guest identity, refresh-token rotation, RBAC, and cookie/CSRF architecture implemented in Task 03 (`fix/task-03-auth-security`).

---

## 1. Guest Identity Lifecycle (R-06)

- **Issuance:** Unauthenticated requests hitting `optionalAuth` (`apps/api/src/middleware/auth.ts`) without a valid signed `guest_id` cookie receive a server-generated UUID (`crypto.randomUUID()`) signed with HMAC-SHA256 (`createSignedGuestToken` in `apps/api/src/modules/auth/services/guest-session.service.ts`) using `COOKIE_SECRET` and a 30-day TTL.
- **Transport:** Stored in an `HttpOnly` cookie (`guest_id`, `path: "/"`, `sameSite: COOKIE_SAME_SITE`, `secure: isProduction || sameSite === "none"`). `apps/web` `ApiClient` no longer generates or stores `veyora_guest_id` in `localStorage` and relies on `credentials: "include"`.
- **Verification:** `verifySignedGuestToken` checks UUID format, expiration, and constant-time HMAC signature (`timingSafeEqual`). Arbitrary unsigned `x-guest-id` headers or tampered cookies are rejected and replaced with a fresh server-issued identity.
- **Guest-to-User Transition:** On `login` and `verifyEmail` (`apps/api/src/modules/auth/auth.controller.ts`), if a valid signed `guest_id` cookie is present, its cart is associated with the authenticated user and the `guest_id` cookie is immediately cleared (`clearGuestCookie`).

---

## 2. Authenticated Identity & Session Revocation (R-09)

- **Access Tokens:** Short-lived JWTs (`15m`) kept strictly in client Zustand memory (`useAuthStore` / `useAdminAuthStore`), never in `localStorage`.
- **Middleware Verification (`requireAuth` & `optionalAuth`):**
  1. Verifies JWT signature and expiration.
  2. Queries `Session.findById(payload.sessionId)` to confirm `!isRevoked` and `!expired`.
  3. Queries `User.findById(payload.sub)` to verify `user.isActive === true` and loads **fresh** `user.role` and `user.permissions` from MongoDB (never trusting stale JWT permission claims).
- **Immediate Revocation on Staff / Role Changes:**
  - `staffService.updateStaffStatus(..., false)`, `staffService.updateStaff(...)` (deactivation/role/permission changes), and `staffService.deleteStaff(...)` revoke all active `Session`s for the affected user.
  - `roleService.updateRole(...)` recomputes effective `permissions` for all assigned staff and revokes their active `Session`s.

---

## 3. Refresh Token Rotation & Replay Detection (R-07)

Implemented in `AuthService.refreshTokens` (`apps/api/src/modules/auth/services/auth.service.ts`):

- **Hashed Storage:** Only SHA-256 hashes (`tokenService.hashToken`) are stored in `Session.refreshTokenHash`.
- **Atomic Compare-and-Swap:** Rotation claims the active session atomically via `Session.findOneAndUpdate({ _id, refreshTokenHash, isRevoked: false, expiresAt: { $gt: now } }, { $set: { isRevoked: true } })`, then creates a new `Session` in the same `familyId`.
- **Concurrent Multi-Tab Safety:** Simultaneous requests with the same valid refresh token are coalesced via an in-flight promise map (`inFlightRefreshes`) and a 5-second read-only idempotent cache (`recentRotations`) that verifies the target `newSession` has not been rotated or revoked — **never** overwriting `newSession.refreshTokenHash`.
- **Replay Detection:** Any reuse of a revoked or already-rotated refresh token immediately revokes all sessions in `familyId` (`Session.updateMany({ familyId }, { isRevoked: true })`) and returns `401 SESSION_REVOKED`.
- **Logout:** `POST /api/v1/auth/logout` uses `optionalAuth` so both `refreshToken` and `req.sessionId` are revoked, and clears the `HttpOnly` refresh cookie.

---

## 4. Granular RBAC (R-08)

- All admin routes enforce `requireAuth`, `requireRole("admin", "superadmin")`, and granular `requirePermission(...)` (e.g., `settings:read` / `settings:write` on `/admin/settings`, `customers:read` on `/admin/customers/:id/activity`).
- `superadmin` intentionally bypasses individual permission checks per RBAC policy.

---

## 5. Internal Cache Revalidation Secret (R-05)

- Removed `"veyora_internal_revalidation_secret_dev"` fallback from `apps/web/src/app/api/internal/cache/revalidate/route.ts` and `apps/worker/src/infrastructure/cache/cache-revalidator.ts`.
- Both fail closed (`401 Unauthorized` / skipped revalidation) if `INTERNAL_CACHE_SECRET` is missing, `< 16` chars, or matches the legacy dev secret.

---

## 6. Cookie, CORS & CSRF Strategy Across Topologies

| Environment                    | Topology                                                 | `COOKIE_SAME_SITE` | `COOKIE_DOMAIN` | `COOKIE_SECURE` | Notes                                                                                  |
| :----------------------------- | :------------------------------------------------------- | :----------------- | :-------------- | :-------------- | :------------------------------------------------------------------------------------- |
| **Local Development**          | `localhost:3000` / `:3001` -> `localhost:4000`           | `lax`              | _(unset)_       | `false` (HTTP)  | Same-site (`localhost`), cookies sent on `credentials: "include"`.                     |
| **Vercel Preview**             | `*.vercel.app` -> `*.onrender.com`                       | `none`             | _(unset)_       | `true` (HTTPS)  | Cross-site; requires `SameSite=None; Secure` and explicit `CORS_ORIGIN` allowlist.     |
| **Staging (Custom Domain)**    | `staging.veyora.com` -> `staging-api.veyora.com`         | `lax`              | `.veyora.com`   | `true` (HTTPS)  | Same eTLD+1; `Lax` blocks cross-site CSRF while allowing subdomain API calls.          |
| **Production (Custom Domain)** | `www.veyora.com`, `admin.veyora.com` -> `api.veyora.com` | `lax`              | `.veyora.com`   | `true` (HTTPS)  | Preferred topology: shared `.veyora.com` eTLD+1 with `SameSite=Lax; HttpOnly; Secure`. |

---

## 7. Security Test Coverage

- `apps/api/src/__tests__/security-hardening-task03.test.ts`: R-06 signed guest tokens & spoofing rejection, R-07 concurrent refresh & replay family revocation, R-08 granular RBAC on `/admin/settings` & `/admin/customers/:id/activity`, R-09 staff deactivation & role-update session revocation.
- `apps/web/src/test/cache-revalidation-security.test.ts`: R-05 fail-closed cache revalidation route.
- `apps/worker/src/__tests__/worker-processors.test.ts`: R-05 fail-closed worker cache revalidator.
- `apps/api/src/__tests__/auth.test.ts`, `cart.test.ts`, `checkout.test.ts`: Updated for atomic CAS and signed guest tokens.

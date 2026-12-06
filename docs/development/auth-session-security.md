# Veyora Authentication, Session & Distributed Security Architecture

This document describes the production authentication, session rotation, guest identity, cart migration, and authorization architecture implemented in `@veyora/api`.

---

## 1. Access-Token Lifecycle

- **Signing & Expiry:** Issued as JWTs signed with `JWT_ACCESS_SECRET` (`JWT_ACCESS_EXPIRES_IN`, default `15m`).
- **Verification:** `requireAuth` and `optionalAuth` (`apps/api/src/middleware/auth.ts`) verify the JWT signature and expiration, then **authoritatively validate both the `Session` and `User` records in MongoDB** on every request.
- **Fail-Closed Policy:** If `Session.findById` or `User.findById` fails due to database or model unavailability, `requireAuth` and `optionalAuth` (when a valid Bearer token is presented) fail closed with `503 AUTH_INFRASTRUCTURE_UNAVAILABLE`. Stale JWT role/permission claims are **never** trusted as a fallback.

## 2. Refresh-Token Lifecycle & Rotation Algorithm

- **Storage:** Only SHA-256 hashes (`tokenService.hashToken`) of refresh tokens are stored in MongoDB (`Session.refreshTokenHash`). Raw refresh tokens are never persisted in MongoDB or Redis and are never logged.
- **Rotation Protocol (`AuthService.refreshTokens`):**
  1. Verify JWT signature/expiry and compute `hashedToken`.
  2. Check Redis (`RedisRefreshCoordinator.getIdempotentResult`) for a short-lived (`5000ms` TTL) AES-256-GCM encrypted rotation result. If found, verify via MongoDB that the replacement session and user are still active before returning it.
  3. Acquire a distributed Redis lock (`SET auth:refresh:lock:<hash> <ownerId> PX 5000 NX`).
  4. If another instance holds the lock, poll the encrypted idempotent result (up to `3000ms` at `40ms` intervals).
  5. The lock owner performs atomic session replacement in MongoDB (`persistAtomicSessionReplacement`), stores the encrypted idempotent result in Redis (`5000ms` TTL), and releases the lock via an atomic Lua compare-and-delete script.

## 3. Multi-Instance Coordination, Replay Detection & Retry Behavior

- **No In-Memory Security Fallback:** `RedisRefreshCoordinator` (`apps/api/src/modules/auth/services/refresh-coordinator.service.ts`) requires a ready shared Redis client. If Redis is unavailable or times out, it fails closed with `503 AUTH_INFRASTRUCTURE_UNAVAILABLE` rather than falling back to process-local Maps.
- **Concurrent Retries:** Legitimate concurrent requests or response-loss retries within the `5000ms` window receive the encrypted cached rotation result (after confirming the replacement session is active) without revoking the session family.
- **Replay Detection:** Presenting a rotated/revoked refresh token after the `5000ms` idempotency window expires (or after the replacement session is revoked) triggers immediate revocation of the entire `familyId` in MongoDB and returns `401 SESSION_REVOKED`.

## 4. MongoDB Transaction & Compensating Rollback

- **Replica-Set Transactions:** When MongoDB supports transactions, `persistAtomicSessionReplacement` executes old-session claim (`findOneAndUpdate` with `isRevoked: false`) and replacement-session creation inside `mongoSession.withTransaction(...)`.
- **Standalone MongoDB Handling:** If MongoDB reports `"Transaction numbers are only allowed on a replica set"`, `AuthService` logs a warning and uses compensating rollback: it creates the replacement session first, atomically claims the old session, and deletes the replacement session if claiming fails or write errors occur.
- **Running Replica-Set Integration Tests:**
  Start a local single-node replica set (e.g., `mongod --replSet rs0` + `rs.initiate()`) and Redis (`127.0.0.1:6379`), then run:
  ```powershell
  $env:RUN_REAL_INFRA_TESTS="true"
  npx vitest run src/__tests__/distributed-refresh.integration.test.ts --workspace=@veyora/api
  ```

## 5. Session Revocation & RBAC Authorization

- **Staff & Account Changes:** Deactivating a user, deleting an account, or changing staff roles/permissions revokes active sessions. Because `requireAuth` loads `currentUser.role` and `currentUser.permissions` from MongoDB on every request, permission/role changes take effect immediately.
- **Server-Side RBAC:** `requireRole` and `requirePermission` enforce authorization on the API server (`settings:read`, `settings:write`, `customer_activity:read`, etc.).

## 6. Guest Identity & `COOKIE_SECRET` Requirements

- **HMAC-Signed Guest Cookie:** `guest-session.service.ts` issues an `HttpOnly`, `SameSite` (`COOKIE_SAME_SITE`), `Secure` (in production) `guest_id` cookie containing `<uuid>.<expiresAt>.<hmacSha256>`. Signatures are verified with `crypto.timingSafeEqual`.
- **`COOKIE_SECRET` Validation:** `apiEnvSchema` requires `COOKIE_SECRET` >= 32 characters, rejects template placeholders outside `test`, and rejects the legacy dev default in `staging` and `production`.
- **Generating Independent Secrets (Windows PowerShell):**
  ```powershell
  -join ((1..48) | ForEach-Object { "{0:x2}" -f (Get-Random -Maximum 256) })
  ```
  Generate separate values for local development, staging, and production.

## 7. Guest-Cart Migration

- **Login & Email Verification (`auth.controller.ts`):** Reads the server-signed `guest_id` cookie (`verifySignedGuestToken`), calls `await cartService.mergeGuestCartToUser(user.id, verifiedGuestId)`, and calls `clearGuestCookie(res)` **only after** migration succeeds.
- **Concurrency & Idempotency (`cart.service.ts`):** `mergeGuestCartToUser` atomically claims the guest cart (`guestId -> merging:<guestId>`), merges items idempotently (`Math.max` quantity per product/variant), and restores `guestId` if persistence fails so the client can safely retry without losing cart items.

## 8. Operational Troubleshooting

- **`503 AUTH_INFRASTRUCTURE_UNAVAILABLE`:** Check MongoDB and Redis connectivity (`RedisService.checkHealth()` and MongoDB connection state).
- **`401 SESSION_REVOKED` during normal usage:** Verify all API instances share the same Redis instance and `JWT_REFRESH_SECRET`.
- **Replica-set transaction warnings in logs:** Expected on standalone local MongoDB; production and staging should run MongoDB as a replica set (or Atlas cluster) so multi-document transactions are active.

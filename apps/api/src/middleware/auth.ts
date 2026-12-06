import { Request, Response, NextFunction } from "express";
import { UserRole, UserPermission } from "@veyora/types";
import { AppError, UnauthorizedError, ForbiddenError } from "@veyora/utils";
import { tokenService } from "../modules/auth/services/token.service";
import { Session } from "../modules/auth/models/session.model";
import { User } from "../modules/auth/models/user.model";
import { hasPermission } from "../modules/rbac/permission-registry";
import {
  GUEST_COOKIE_NAME,
  createSignedGuestToken,
  setGuestCookie,
  verifySignedGuestToken,
} from "../modules/auth/services/guest-session.service";

/**
 * Enforce valid Bearer Access Token and active, unrevoked session
 */
export async function requireAuth(req: Request, _res: Response, next: NextFunction): Promise<void> {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith("Bearer ")) {
      throw new UnauthorizedError("Authentication token is required.");
    }

    const token = authHeader.substring(7).trim();
    if (!token) {
      throw new UnauthorizedError("Malformed authentication token.");
    }

    let payload;
    try {
      payload = tokenService.verifyAccessToken(token);
    } catch {
      throw new UnauthorizedError("Invalid or expired authentication token.");
    }

    if (typeof Session?.findById !== "function" || typeof User?.findById !== "function") {
      throw new AppError({
        message: "Authentication verification service is unavailable.",
        statusCode: 503,
        code: "AUTH_INFRASTRUCTURE_UNAVAILABLE",
      });
    }

    // Check if session is active and not revoked
    let session;
    try {
      session = await Session.findById(payload.sessionId);
    } catch (err) {
      throw new AppError({
        message: "Authentication verification service is unavailable.",
        statusCode: 503,
        code: "AUTH_INFRASTRUCTURE_UNAVAILABLE",
        cause: err,
      });
    }
    if (!session || session.isRevoked || session.expiresAt.getTime() < Date.now()) {
      throw new UnauthorizedError("Session has expired or was revoked. Please log in again.");
    }

    let currentUser;
    try {
      currentUser = await User.findById(payload.sub);
    } catch (err) {
      throw new AppError({
        message: "Authentication verification service is unavailable.",
        statusCode: 503,
        code: "AUTH_INFRASTRUCTURE_UNAVAILABLE",
        cause: err,
      });
    }

    if (!currentUser || !currentUser.isActive) {
      throw new UnauthorizedError(
        "User account is inactive or not found.",
        undefined,
        "ACCOUNT_INACTIVE"
      );
    }

    req.user = {
      id: payload.sub,
      email: payload.email,
      firstName: "",
      lastName: "",
      role: currentUser.role,
      permissions: currentUser.permissions || [],
      isEmailVerified: true,
    };
    req.sessionId = payload.sessionId;

    next();
  } catch (error) {
    next(error);
  }
}

/**
 * Optional Authentication: identifies authenticated user if valid token present,
 * otherwise resolves or assigns a guest identifier (x-guest-id or cookie).
 */
export async function optionalAuth(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const authHeader = req.headers.authorization;
    if (authHeader && authHeader.startsWith("Bearer ")) {
      const token = authHeader.substring(7).trim();
      if (token) {
        try {
          const payload = tokenService.verifyAccessToken(token);
          if (typeof Session?.findById !== "function" || typeof User?.findById !== "function") {
            throw new AppError({
              message: "Authentication verification service is unavailable.",
              statusCode: 503,
              code: "AUTH_INFRASTRUCTURE_UNAVAILABLE",
            });
          }

          let session;
          try {
            session = await Session.findById(payload.sessionId);
          } catch (dbErr) {
            throw new AppError({
              message: "Authentication verification service is unavailable.",
              statusCode: 503,
              code: "AUTH_INFRASTRUCTURE_UNAVAILABLE",
              cause: dbErr,
            });
          }
          if (session && !session.isRevoked && session.expiresAt.getTime() >= Date.now()) {
            let currentUser;
            try {
              currentUser = await User.findById(payload.sub);
            } catch (dbErr) {
              throw new AppError({
                message: "Authentication verification service is unavailable.",
                statusCode: 503,
                code: "AUTH_INFRASTRUCTURE_UNAVAILABLE",
                cause: dbErr,
              });
            }

            if (currentUser && currentUser.isActive) {
              req.user = {
                id: payload.sub,
                email: payload.email,
                firstName: "",
                lastName: "",
                role: currentUser.role,
                permissions: currentUser.permissions || [],
                isEmailVerified: true,
              };
              req.sessionId = payload.sessionId;
            }
          }
        } catch (err) {
          if (err instanceof AppError && err.statusCode === 503) {
            throw err;
          }
          // Token expired or invalid - ignore for optional auth, fallback to guest
        }
      }
    }

    // Resolve or issue a cryptographically signed guest identity if unauthenticated
    if (!req.user) {
      const cookieToken = req.cookies
        ? (req.cookies as Record<string, string>)[GUEST_COOKIE_NAME]
        : undefined;
      const headerToken = req.headers["x-guest-id"] as string | undefined;

      const verifiedGuestId =
        verifySignedGuestToken(cookieToken) || verifySignedGuestToken(headerToken);

      if (verifiedGuestId) {
        req.guestId = verifiedGuestId;
      } else {
        const { guestId, signedToken } = createSignedGuestToken();
        req.guestId = guestId;
        setGuestCookie(res, signedToken);
      }
    }

    next();
  } catch (error) {
    next(error);
  }
}

/**
 * Role-Based Access Control (RBAC) middleware
 */
export function requireRole(...allowedRoles: UserRole[]) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    if (!req.user) {
      return next(new UnauthorizedError("Authentication required."));
    }

    if (!allowedRoles.includes(req.user.role)) {
      return next(
        new ForbiddenError(
          `Access forbidden. Requires one of the following roles: [${allowedRoles.join(", ")}].`
        )
      );
    }

    next();
  };
}

/**
 * Permission-Based Access Control (PBAC) middleware
 */
export function requirePermission(...requiredPermissions: UserPermission[]) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    if (!req.user) {
      return next(new UnauthorizedError("Authentication required."));
    }

    // Superadmin bypasses specific permission checks
    if (req.user.role === "superadmin") {
      return next();
    }

    const userPermissions = req.user.permissions || [];
    const hasAllPermissions = requiredPermissions.every((perm) =>
      hasPermission(userPermissions, perm)
    );

    if (!hasAllPermissions) {
      return next(
        new ForbiddenError(
          `Access forbidden. Missing required permissions: [${requiredPermissions.join(", ")}].`
        )
      );
    }

    next();
  };
}

/**
 * Check if the user has AT LEAST ONE of the specified permissions
 */
export function requireAnyPermission(...permissions: UserPermission[]) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    if (!req.user) {
      return next(new UnauthorizedError("Authentication required."));
    }

    if (req.user.role === "superadmin") {
      return next();
    }

    const userPermissions = req.user.permissions || [];
    const hasAny = permissions.some((perm) => hasPermission(userPermissions, perm));

    if (!hasAny) {
      return next(
        new ForbiddenError(
          `Access forbidden. Requires at least one of permissions: [${permissions.join(", ")}].`
        )
      );
    }

    next();
  };
}

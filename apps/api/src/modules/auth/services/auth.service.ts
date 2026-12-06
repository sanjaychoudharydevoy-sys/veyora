import crypto from "crypto";
import { User, IUser } from "../models/user.model";
import { Session } from "../models/session.model";
import { passwordService } from "./password.service";
import { tokenService } from "./token.service";
import { otpService } from "./otp.service";
import { emailService } from "../../email/email.service";
import { AuthUser, AuthTokens, SessionInfo, OtpType } from "@veyora/types";
import { RegisterInput, LoginInput, ResetPasswordInput } from "@veyora/validators";
import {
  AppError,
  BadRequestError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
  UnauthorizedError,
} from "@veyora/utils";
import { env } from "../../../config/env";
import { logger } from "../../../config/logger";

export interface RequestMetadata {
  userAgent?: string;
  ipAddress?: string;
}

export class AuthService {
  private toAuthUser(user: IUser): AuthUser {
    return {
      id: user._id.toString(),
      email: user.email,
      firstName: user.firstName,
      lastName: user.lastName,
      role: user.role,
      permissions: user.permissions,
      isEmailVerified: user.isEmailVerified,
      avatar: user.avatar
        ? {
            publicId: user.avatar.publicId,
            secureUrl: user.avatar.secureUrl,
            width: user.avatar.width,
            height: user.avatar.height,
            format: user.avatar.format,
            bytes: user.avatar.bytes,
          }
        : null,
    };
  }

  /**
   * Register a new customer
   */
  async register(
    input: RegisterInput,
    _meta?: RequestMetadata
  ): Promise<{ user: AuthUser; otp: string }> {
    const normalizedEmail = input.email.toLowerCase().trim();

    const existingUser = await User.findOne({ email: normalizedEmail });
    if (existingUser) {
      throw new ConflictError("An account with this email address already exists.");
    }

    const passwordHash = await passwordService.hashPassword(input.password);

    const user = await User.create({
      email: normalizedEmail,
      passwordHash,
      firstName: input.firstName.trim(),
      lastName: input.lastName.trim(),
      role: "customer",
      permissions: [],
      isEmailVerified: false,
      isActive: true,
    });

    const otp = otpService.generateOtp();
    await otpService.saveOtp(user.email, otp, "EMAIL_VERIFICATION");
    void emailService
      .sendVerificationOtp(user.email, otp, user.firstName)
      .catch((err) =>
        logger.warn({ err, email: user.email }, "Failed to enqueue verification OTP email")
      );

    logger.info(
      { userId: user._id.toString(), email: user.email },
      "User registered successfully. Email verification OTP issued."
    );

    return {
      user: this.toAuthUser(user),
      otp, // Provided for testing and development notification dispatch
    };
  }

  /**
   * Verify email using OTP and automatically issue session tokens
   */
  async verifyEmail(
    email: string,
    otp: string,
    meta?: RequestMetadata
  ): Promise<{ user: AuthUser; tokens: AuthTokens }> {
    const normalizedEmail = email.toLowerCase().trim();

    await otpService.verifyOtp(normalizedEmail, otp, "EMAIL_VERIFICATION");

    const user = await User.findOne({ email: normalizedEmail });
    if (!user) {
      throw new NotFoundError("Account not found.");
    }

    const wasAlreadyVerified = user.isEmailVerified;
    user.isEmailVerified = true;
    await user.save();

    if (!wasAlreadyVerified) {
      void emailService
        .sendWelcomeEmail(user._id.toString(), user.email, user.firstName)
        .catch((err) => logger.warn({ err, email: user.email }, "Failed to enqueue welcome email"));
    }

    // Create session and tokens
    const familyId = crypto.randomUUID();
    const expiresAt = new Date(Date.now() + env.JWT_REFRESH_EXPIRES_IN_DAYS * 24 * 60 * 60 * 1000);

    const session = await Session.create({
      userId: user._id,
      refreshTokenHash: "pending",
      familyId,
      userAgent: meta?.userAgent || "",
      ipAddress: meta?.ipAddress || "",
      isRevoked: false,
      expiresAt,
    });

    const tokens = tokenService.generateTokens(user, session._id.toString(), familyId);
    session.refreshTokenHash = tokenService.hashToken(tokens.refreshToken);
    await session.save();

    logger.info(
      { userId: user._id.toString(), email: user.email },
      "User email verified and initial session established."
    );

    return {
      user: this.toAuthUser(user),
      tokens,
    };
  }

  /**
   * Resend OTP code for email verification or password reset
   */
  async resendOtp(email: string, type: OtpType): Promise<{ message: string; otp: string }> {
    const normalizedEmail = email.toLowerCase().trim();
    const user = await User.findOne({ email: normalizedEmail });

    if (!user) {
      throw new NotFoundError("No account found with this email address.");
    }

    if (type === "EMAIL_VERIFICATION" && user.isEmailVerified) {
      throw new BadRequestError("This email address has already been verified.");
    }

    const otp = otpService.generateOtp();
    await otpService.saveOtp(normalizedEmail, otp, type);

    const emailPromise =
      type === "EMAIL_VERIFICATION"
        ? emailService.sendVerificationOtp(normalizedEmail, otp, user.firstName)
        : emailService.sendPasswordResetEmail(normalizedEmail, otp, user.firstName);

    void emailPromise.catch((err) =>
      logger.warn({ err, email: normalizedEmail, type }, "Failed to enqueue resend OTP email")
    );

    logger.info({ email: normalizedEmail, type }, "New OTP generated and dispatched.");

    return {
      message: "Verification code sent successfully.",
      otp,
    };
  }

  /**
   * Customer Login
   */
  async login(
    input: LoginInput,
    meta?: RequestMetadata
  ): Promise<{ user: AuthUser; tokens: AuthTokens }> {
    const normalizedEmail = input.email.toLowerCase().trim();
    const user = await User.findOne({ email: normalizedEmail });

    if (!user) {
      throw new UnauthorizedError("Invalid email or password.", undefined, "INVALID_CREDENTIALS");
    }

    if (!user.isActive) {
      throw new AppError({
        statusCode: 403,
        code: "ACCOUNT_INACTIVE",
        message: "Your account has been deactivated. Please contact customer support.",
      });
    }

    const isMatch = await passwordService.comparePassword(input.password, user.passwordHash);
    if (!isMatch) {
      throw new UnauthorizedError("Invalid email or password.", undefined, "INVALID_CREDENTIALS");
    }

    if (!user.isEmailVerified) {
      throw new AppError({
        statusCode: 401,
        code: "EMAIL_NOT_VERIFIED",
        message: "Please verify your email address before signing in.",
        details: [{ field: "email", message: "Email not verified", code: "EMAIL_NOT_VERIFIED" }],
      });
    }

    const familyId = crypto.randomUUID();
    const expiresAt = new Date(Date.now() + env.JWT_REFRESH_EXPIRES_IN_DAYS * 24 * 60 * 60 * 1000);

    const session = await Session.create({
      userId: user._id,
      refreshTokenHash: "pending",
      familyId,
      userAgent: meta?.userAgent || "",
      ipAddress: meta?.ipAddress || "",
      isRevoked: false,
      expiresAt,
    });

    const tokens = tokenService.generateTokens(user, session._id.toString(), familyId);
    session.refreshTokenHash = tokenService.hashToken(tokens.refreshToken);
    await session.save();

    logger.info(
      { userId: user._id.toString(), email: user.email, role: user.role },
      "User logged in successfully."
    );

    return {
      user: this.toAuthUser(user),
      tokens,
    };
  }

  /**
   * Admin Login (enforces admin or superadmin role)
   */
  async adminLogin(
    input: LoginInput,
    meta?: RequestMetadata
  ): Promise<{ user: AuthUser; tokens: AuthTokens }> {
    const normalizedEmail = input.email.toLowerCase().trim();
    const user = await User.findOne({ email: normalizedEmail });

    if (!user) {
      throw new UnauthorizedError("Invalid email or password.", undefined, "INVALID_CREDENTIALS");
    }

    if (!user.isActive) {
      throw new AppError({
        statusCode: 403,
        code: "ACCOUNT_INACTIVE",
        message: "Your account has been deactivated. Please contact customer support.",
      });
    }

    const isMatch = await passwordService.comparePassword(input.password, user.passwordHash);
    if (!isMatch) {
      throw new UnauthorizedError("Invalid email or password.", undefined, "INVALID_CREDENTIALS");
    }

    if (user.role !== "admin" && user.role !== "superadmin") {
      logger.warn(
        { userId: user._id.toString(), email: user.email, role: user.role },
        "Unauthorized admin login attempt."
      );
      throw new ForbiddenError(
        "Access denied. Administrator privileges required.",
        undefined,
        "FORBIDDEN"
      );
    }

    const familyId = crypto.randomUUID();
    const expiresAt = new Date(Date.now() + env.JWT_REFRESH_EXPIRES_IN_DAYS * 24 * 60 * 60 * 1000);

    const session = await Session.create({
      userId: user._id,
      refreshTokenHash: "pending",
      familyId,
      userAgent: meta?.userAgent || "",
      ipAddress: meta?.ipAddress || "",
      isRevoked: false,
      expiresAt,
    });

    const tokens = tokenService.generateTokens(user, session._id.toString(), familyId);
    session.refreshTokenHash = tokenService.hashToken(tokens.refreshToken);
    await session.save();

    logger.info(
      { userId: user._id.toString(), email: user.email, role: user.role },
      "Administrator authenticated successfully."
    );

    return {
      user: this.toAuthUser(user),
      tokens,
    };
  }

  private readonly inFlightRefreshes = new Map<
    string,
    Promise<{ user: AuthUser; tokens: AuthTokens; newSessionId: string }>
  >();

  private readonly recentRotations = new Map<
    string,
    { user: AuthUser; tokens: AuthTokens; newSessionId: string; cachedAt: number }
  >();

  private static readonly CONCURRENT_ROTATION_WINDOW_MS = 5000;

  /**
   * Refresh access token with Atomic CAS Rotation, Concurrent Multi-Tab Safety, and Family Reuse Detection
   */
  async refreshTokens(
    rawRefreshToken: string,
    meta?: RequestMetadata
  ): Promise<{ user: AuthUser; tokens: AuthTokens }> {
    if (!rawRefreshToken) {
      throw new UnauthorizedError("Refresh token is required.", undefined, "INVALID_REFRESH_TOKEN");
    }

    let payload: { sub: string; sessionId: string; familyId: string };
    try {
      payload = tokenService.verifyRefreshToken(rawRefreshToken);
    } catch {
      throw new UnauthorizedError(
        "Invalid or expired refresh token.",
        undefined,
        "INVALID_REFRESH_TOKEN"
      );
    }

    const hashedToken = tokenService.hashToken(rawRefreshToken);

    // 1. Coalesce simultaneous in-flight refresh requests for the exact same token
    const existingInFlight = this.inFlightRefreshes.get(hashedToken);
    if (existingInFlight) {
      const shared = await existingInFlight;
      return { user: shared.user, tokens: shared.tokens };
    }

    const executeRotation = async (): Promise<{
      user: AuthUser;
      tokens: AuthTokens;
      newSessionId: string;
    }> => {
      const session = await Session.findOne({ refreshTokenHash: hashedToken });

      if (!session) {
        // Token reuse detection: valid JWT signature but unknown hash
        logger.warn(
          { familyId: payload.familyId, sub: payload.sub },
          "Security Alert: Refresh token reuse detected. Revoking entire token family."
        );
        await Session.updateMany({ familyId: payload.familyId }, { isRevoked: true });
        throw new UnauthorizedError(
          "Security alert: Refresh token reuse detected. All sessions have been revoked. Please log in again.",
          undefined,
          "SESSION_REVOKED"
        );
      }

      if (session.isRevoked) {
        // Check if this is a legitimate concurrent multi-tab retry within the short idempotent window
        const cached = this.recentRotations.get(hashedToken);
        if (cached && Date.now() - cached.cachedAt < AuthService.CONCURRENT_ROTATION_WINDOW_MS) {
          const targetSession = await Session.findById(cached.newSessionId);
          if (
            targetSession &&
            !targetSession.isRevoked &&
            targetSession.expiresAt.getTime() >= Date.now()
          ) {
            const activeUser = await User.findById(targetSession.userId);
            if (activeUser && activeUser.isActive) {
              return cached;
            }
          }
          // Target rotated session was already used or revoked -> treat as replay
          this.recentRotations.delete(hashedToken);
        }

        logger.warn(
          { sessionId: session._id.toString(), familyId: session.familyId },
          "Attempt to use an already revoked session token. Revoking entire token family."
        );
        await Session.updateMany({ familyId: session.familyId }, { isRevoked: true });
        throw new UnauthorizedError(
          "Session has been revoked. Please log in again.",
          undefined,
          "SESSION_REVOKED"
        );
      }

      if (session.expiresAt.getTime() < Date.now()) {
        session.isRevoked = true;
        await session.save();
        throw new UnauthorizedError(
          "Session expired. Please log in again.",
          undefined,
          "SESSION_EXPIRED"
        );
      }

      const user = await User.findById(session.userId);
      if (!user || !user.isActive) {
        await Session.updateMany({ userId: session.userId }, { isRevoked: true });
        throw new UnauthorizedError(
          "User account is inactive or not found.",
          undefined,
          "ACCOUNT_INACTIVE"
        );
      }

      // 2. Atomic Compare-and-Swap: claim and revoke the current session
      const claimed = await Session.findOneAndUpdate(
        {
          _id: session._id,
          refreshTokenHash: hashedToken,
          isRevoked: false,
          expiresAt: { $gt: new Date() },
        },
        { $set: { isRevoked: true } },
        { new: true }
      );

      if (!claimed) {
        await Session.updateMany({ familyId: session.familyId }, { isRevoked: true });
        throw new UnauthorizedError(
          "Session has been revoked. Please log in again.",
          undefined,
          "SESSION_REVOKED"
        );
      }

      const expiresAt = new Date(
        Date.now() + env.JWT_REFRESH_EXPIRES_IN_DAYS * 24 * 60 * 60 * 1000
      );
      const newSession = await Session.create({
        userId: user._id,
        refreshTokenHash: "pending",
        familyId: session.familyId,
        userAgent: meta?.userAgent || session.userAgent,
        ipAddress: meta?.ipAddress || session.ipAddress,
        isRevoked: false,
        expiresAt,
      });

      const tokens = tokenService.generateTokens(user, newSession._id.toString(), session.familyId);
      newSession.refreshTokenHash = tokenService.hashToken(tokens.refreshToken);
      await newSession.save();

      const rotationResult = {
        user: this.toAuthUser(user),
        tokens,
        newSessionId: newSession._id.toString(),
      };

      // Cache idempotent result briefly (without mutating newSession.refreshTokenHash)
      this.recentRotations.set(hashedToken, {
        ...rotationResult,
        cachedAt: Date.now(),
      });
      setTimeout(() => {
        this.recentRotations.delete(hashedToken);
      }, AuthService.CONCURRENT_ROTATION_WINDOW_MS).unref?.();

      logger.debug(
        { userId: user._id.toString(), familyId: session.familyId },
        "Tokens rotated successfully."
      );

      return rotationResult;
    };

    const promise = executeRotation().finally(() => {
      this.inFlightRefreshes.delete(hashedToken);
    });
    this.inFlightRefreshes.set(hashedToken, promise);

    const result = await promise;
    return {
      user: result.user,
      tokens: result.tokens,
    };
  }

  /**
   * Logout user / revoke active session
   */
  async logout(rawRefreshToken?: string, sessionId?: string): Promise<void> {
    if (rawRefreshToken) {
      const hashed = tokenService.hashToken(rawRefreshToken);
      await Session.updateOne({ refreshTokenHash: hashed }, { isRevoked: true });
    }
    if (sessionId) {
      await Session.updateOne({ _id: sessionId }, { isRevoked: true });
    }
  }

  /**
   * Request password reset OTP
   */
  async forgotPassword(email: string): Promise<{ message: string; otp?: string }> {
    const normalizedEmail = email.toLowerCase().trim();
    const user = await User.findOne({ email: normalizedEmail });

    // Prevent email enumeration: always return the same generic message
    if (!user) {
      return {
        message:
          "If an account exists with this email address, a password reset code has been sent.",
      };
    }

    const otp = otpService.generateOtp();
    await otpService.saveOtp(normalizedEmail, otp, "PASSWORD_RESET");
    void emailService
      .sendPasswordResetEmail(normalizedEmail, otp, user.firstName)
      .catch((err) =>
        logger.warn({ err, email: normalizedEmail }, "Failed to enqueue password reset email")
      );

    logger.info({ email: normalizedEmail }, "Password reset OTP generated.");

    return {
      message: "If an account exists with this email address, a password reset code has been sent.",
      otp, // Provided for dev/testing
    };
  }

  /**
   * Reset password with verified OTP and invalidate all active sessions
   */
  async resetPassword(input: ResetPasswordInput): Promise<{ message: string }> {
    const normalizedEmail = input.email.toLowerCase().trim();

    await otpService.verifyOtp(normalizedEmail, input.otp, "PASSWORD_RESET");

    const user = await User.findOne({ email: normalizedEmail });
    if (!user) {
      throw new NotFoundError("Account not found.");
    }

    user.passwordHash = await passwordService.hashPassword(input.newPassword);
    // Resetting password via email verification inherently verifies ownership of the email
    const wasAlreadyVerified = user.isEmailVerified;
    user.isEmailVerified = true;
    await user.save();

    if (!wasAlreadyVerified) {
      void emailService
        .sendWelcomeEmail(user._id.toString(), user.email, user.firstName)
        .catch((err) => logger.warn({ err, email: user.email }, "Failed to enqueue welcome email"));
    }

    // Revoke all active sessions for this user on password change
    await Session.updateMany({ userId: user._id }, { isRevoked: true });
    void emailService
      .sendPasswordChangedEmail(user.email, user.firstName)
      .catch((err) =>
        logger.warn({ err, email: user.email }, "Failed to enqueue password changed email")
      );

    logger.info(
      { userId: user._id.toString(), email: user.email },
      "Password reset successful. All previous user sessions revoked."
    );

    return {
      message: "Password reset successful. Please log in with your new password.",
    };
  }

  /**
   * Get active user sessions
   */
  async getUserSessions(userId: string, currentSessionId?: string): Promise<SessionInfo[]> {
    const sessions = await Session.find({
      userId,
      isRevoked: false,
      expiresAt: { $gt: new Date() },
    }).sort({ updatedAt: -1 });

    return sessions.map((s) => ({
      id: s._id.toString(),
      userAgent: s.userAgent,
      ipAddress: s.ipAddress,
      createdAt: s.createdAt.toISOString(),
      lastActiveAt: s.updatedAt.toISOString(),
      isCurrent: currentSessionId ? s._id.toString() === currentSessionId : false,
    }));
  }

  /**
   * Revoke a specific user session
   */
  async revokeSession(userId: string, sessionId: string): Promise<void> {
    const result = await Session.updateOne(
      { _id: sessionId, userId, isRevoked: false },
      { isRevoked: true }
    );

    if (result.matchedCount === 0) {
      throw new NotFoundError("Session not found or already revoked.");
    }
  }

  /**
   * Get user profile by ID
   */
  async getUserById(userId: string): Promise<AuthUser> {
    const user = await User.findById(userId);
    if (!user || !user.isActive) {
      throw new NotFoundError("User not found or account is deactivated.");
    }
    return this.toAuthUser(user);
  }
}

export const authService = new AuthService();

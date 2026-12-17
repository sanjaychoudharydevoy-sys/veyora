import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import React from "react";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { getSafeRedirectUrl } from "@veyora/utils";
import { CheckoutIdentityGate } from "../components/checkout/checkout-identity-gate";
import LoginPage from "../app/login/page";
import RegisterPage from "../app/register/page";
import VerifyOtpPage from "../app/verify-otp/page";
import { authApi } from "../lib/api/auth-api";
import { ApiClientError } from "../lib/api/api-client";
import { useAuthStore } from "../stores/auth-store";
import { AuthUser } from "@veyora/types";

const mockPush = vi.fn();
let currentSearchParams = new URLSearchParams();

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: mockPush, replace: vi.fn() }),
  usePathname: () => "/checkout",
  useSearchParams: () => currentSearchParams,
}));

const mockCustomer: AuthUser = {
  id: "cust-checkout-1",
  email: "patron@veyora.com",
  firstName: "Ananya",
  lastName: "Rao",
  role: "customer",
  permissions: [],
  isEmailVerified: true,
};

function renderWithQuery(ui: React.ReactElement) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={qc}>{ui}</QueryClientProvider>);
}

describe("Log in to complete your shopping — Flow & Security Tests", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    currentSearchParams = new URLSearchParams();
    window.sessionStorage.clear();
    useAuthStore.setState({
      status: "unauthenticated",
      user: null,
      accessToken: null,
      isAuthenticated: false,
      isLoading: false,
      error: null,
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("1. validates safe internal redirects and rejects external/protocol-relative open redirects", () => {
    expect(getSafeRedirectUrl("/checkout", "/")).toBe("/checkout");
    expect(getSafeRedirectUrl("https://evil.com/phish", "/")).toBe("/");
    expect(getSafeRedirectUrl("//evil.com/phish", "/")).toBe("/");
    expect(getSafeRedirectUrl("javascript:alert(1)", "/")).toBe("/");
  });

  it("2. CheckoutIdentityGate renders heading, 3 identity options, and Continue as Guest callback", () => {
    const onGuest = vi.fn();
    render(<CheckoutIdentityGate itemCount={2} subtotal={4998} onContinueAsGuest={onGuest} />);

    expect(
      screen.getByRole("heading", { name: /log in to complete your shopping/i })
    ).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /log in & continue/i })).toHaveAttribute(
      "href",
      "/login?redirect=%2Fcheckout"
    );
    expect(screen.getByRole("link", { name: /create account & continue/i })).toHaveAttribute(
      "href",
      "/register?redirect=%2Fcheckout"
    );

    fireEvent.click(screen.getByRole("button", { name: /continue as guest/i }));
    expect(onGuest).toHaveBeenCalledTimes(1);
  });

  it("3. LoginPage with ?redirect=/checkout shows 'Log In & Continue', clears guest bypass, and returns to /checkout", async () => {
    currentSearchParams = new URLSearchParams("redirect=%2Fcheckout");
    window.sessionStorage.setItem("veyora_checkout_guest_mode", "true");

    vi.spyOn(authApi, "login").mockResolvedValueOnce({
      user: mockCustomer,
      accessToken: "jwt-checkout-1",
      expiresIn: 900,
    });

    renderWithQuery(<LoginPage />);

    expect(screen.getByRole("button", { name: /log in & continue/i })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /create an account/i })).toHaveAttribute(
      "href",
      "/register?redirect=%2Fcheckout"
    );

    fireEvent.change(screen.getByLabelText(/email address/i), {
      target: { value: "patron@veyora.com" },
    });
    fireEvent.change(screen.getByPlaceholderText(/••••••••/i), {
      target: { value: "ValidPass123!" },
    });
    fireEvent.click(screen.getByRole("button", { name: /log in & continue/i }));

    await waitFor(() => {
      expect(mockPush).toHaveBeenCalledWith("/checkout");
    });
    expect(useAuthStore.getState().isAuthenticated).toBe(true);
    expect(window.sessionStorage.getItem("veyora_checkout_guest_mode")).toBeNull();
  });

  it("4. LoginPage preserves ?redirect=/checkout when unverified email routes to /verify-otp", async () => {
    currentSearchParams = new URLSearchParams("redirect=%2Fcheckout");
    vi.spyOn(authApi, "login").mockRejectedValueOnce(
      new ApiClientError("Email not verified", 403, "EMAIL_NOT_VERIFIED")
    );

    renderWithQuery(<LoginPage />);

    fireEvent.change(screen.getByLabelText(/email address/i), {
      target: { value: "new@veyora.com" },
    });
    fireEvent.change(screen.getByPlaceholderText(/••••••••/i), {
      target: { value: "ValidPass123!" },
    });
    fireEvent.click(screen.getByRole("button", { name: /log in & continue/i }));

    await waitFor(() => {
      expect(mockPush).toHaveBeenCalledWith(
        "/verify-otp?email=new%40veyora.com&redirect=%2Fcheckout"
      );
    });
  });

  it("5. RegisterPage with ?redirect=/checkout shows 'Create Account & Continue' and forwards redirect to /verify-otp", async () => {
    currentSearchParams = new URLSearchParams("redirect=%2Fcheckout");
    vi.spyOn(authApi, "register").mockResolvedValueOnce({
      user: mockCustomer,
      message: "OTP sent",
      otp: "123456",
    });

    renderWithQuery(<RegisterPage />);

    expect(screen.getByRole("button", { name: /create account & continue/i })).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText(/first name/i), { target: { value: "Ananya" } });
    fireEvent.change(screen.getByLabelText(/last name/i), { target: { value: "Rao" } });
    fireEvent.change(screen.getByLabelText(/email address/i), {
      target: { value: "ananya@veyora.com" },
    });
    fireEvent.change(screen.getByPlaceholderText(/at least 8 chars/i), {
      target: { value: "ValidPass123!" },
    });
    fireEvent.click(screen.getByRole("button", { name: /create account & continue/i }));

    await waitFor(() => {
      expect(mockPush).toHaveBeenCalledWith(
        "/verify-otp?email=ananya%40veyora.com&otp=123456&redirect=%2Fcheckout"
      );
    });
  });

  it("6. VerifyOtpPage preserves ?redirect=/checkout after successful verification", async () => {
    currentSearchParams = new URLSearchParams(
      "email=ananya%40veyora.com&otp=123456&redirect=%2Fcheckout"
    );
    vi.spyOn(authApi, "verifyEmail").mockResolvedValueOnce({
      user: mockCustomer,
      accessToken: "verified-jwt",
      expiresIn: 900,
    });

    renderWithQuery(<VerifyOtpPage />);

    fireEvent.click(screen.getByRole("button", { name: /verify/i }));

    await waitFor(() => {
      expect(mockPush).toHaveBeenCalledWith("/checkout");
    });
    expect(useAuthStore.getState().isAuthenticated).toBe(true);
  });
});

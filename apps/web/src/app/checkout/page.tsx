/* eslint-disable @typescript-eslint/no-explicit-any */
"use client";

import * as React from "react";
import Link from "next/link";
import { Container } from "@/components/ui/container";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Separator } from "@/components/ui/separator";
import { Checkbox } from "@/components/ui/checkbox";
import { Badge } from "@/components/ui/badge";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { OptimizedImage } from "@/components/ui/optimized-image";
import { useCart } from "@/lib/hooks/use-cart";
import { useAddresses } from "@/lib/hooks/use-addresses";
import { useCheckout } from "@/lib/hooks/use-checkout";
import { usePayment, usePaymentStatus } from "@/lib/hooks/use-payment";
import { paymentApi } from "@/lib/api/payment-api";
import { checkoutApi } from "@/lib/api/checkout-api";
import { cartKeys, orderKeys, paymentKeys } from "@/lib/api/query-keys";
import { useQueryClient } from "@tanstack/react-query";
import { useAuthStore } from "@/stores/auth-store";
import { useSocket } from "@/providers/socket-provider";
import { CheckoutIdentityGate } from "@/components/checkout/checkout-identity-gate";
import { SOCKET_EVENTS } from "@veyora/config";
import type { VerifyPaymentPayload } from "@veyora/types";
import {
  ShieldCheck,
  Lock,
  ArrowLeft,
  CheckCircle2,
  AlertTriangle,
  Sparkles,
  Truck,
  MapPin,
  Plus,
  Loader,
  ShoppingBag,
  RefreshCw,
  ChevronDown,
  ChevronRight,
  Check,
} from "lucide-react";
import { notifyApiError, notifyInfo, notifySuccess, notifyWarning } from "@/lib/notifications";
import {
  AddressDto,
  CreateAddressPayload,
  OrderDto,
  PaymentVerificationResultDto,
} from "@veyora/types";

function loadRazorpayScript(): Promise<boolean> {
  return new Promise((resolve) => {
    if (typeof window === "undefined") return resolve(false);
    if ((window as any).Razorpay) return resolve(true);

    const script = document.createElement("script");
    script.src = "https://checkout.razorpay.com/v1/checkout.js";
    script.async = true;
    script.onload = () => resolve(true);
    script.onerror = () => {
      script.remove();
      resolve(false);
    };
    document.body.appendChild(script);
  });
}

type CheckoutPaymentPhase =
  | "initiating"
  | "awaiting_gateway"
  | "verifying"
  | "authorized"
  | "unknown"
  | "failed"
  | "captured";

export default function CheckoutPage() {
  const queryClient = useQueryClient();
  const { user, isAuthenticated, status: authStatus } = useAuthStore();
  const { socket, isConnected } = useSocket();
  const { items: cartItems, totals: cartTotals, isLoading: isCartLoading } = useCart();
  const [shippingMethod, setShippingMethod] = React.useState<"standard" | "express">("standard");

  const {
    validation,
    isValid: isCheckoutValid,
    warnings,
    shippingOptions,
    totals: serverTotals,
    placeOrderAsync,
    isPlacingOrder,
  } = useCheckout(shippingMethod);

  const { initiatePaymentAsync, retryPaymentAsync, verifyPaymentAsync } = usePayment();

  const { addresses, createAddressAsync } = useAddresses();

  const [mounted, setMounted] = React.useState(false);
  const [guestCheckoutChosen, setGuestCheckoutChosen] = React.useState(false);
  const [completedOrder, setCompletedOrder] = React.useState<OrderDto | null>(null);
  const [pendingPaymentOrder, setPendingPaymentOrder] = React.useState<OrderDto | null>(null);
  const [isProcessingPayment, setIsProcessingPayment] = React.useState(false);
  const [isModalOpen, setIsModalOpen] = React.useState(false);
  const [paymentGatewayUnavailable, setPaymentGatewayUnavailable] = React.useState(false);
  const [backendPaymentStatus, setBackendPaymentStatus] =
    React.useState<CheckoutPaymentPhase | null>(null);
  const [paymentFailureReason, setPaymentFailureReason] = React.useState<string | null>(null);
  const [pendingVerifyPayload, setPendingVerifyPayload] =
    React.useState<VerifyPaymentPayload | null>(null);
  const [isRefreshingStatus, setIsRefreshingStatus] = React.useState(false);
  const [verifiedPayment, setVerifiedPayment] = React.useState<PaymentVerificationResultDto | null>(
    null
  );

  // Idempotency token per checkout session
  const [idempotencyKey, setIdempotencyKey] = React.useState<string>("");

  // Address selection mode: "saved" (using a saved address id) or "new"
  const [selectedAddressId, setSelectedAddressId] = React.useState<string>("new");

  // Contact State
  const [email, setEmail] = React.useState("");
  const [phone, setPhone] = React.useState("");
  const [firstName, setFirstName] = React.useState("");
  const [lastName, setLastName] = React.useState("");

  // Shipping Destination Form
  const [street, setStreet] = React.useState("");
  const [apartment, setApartment] = React.useState("");
  const [city, setCity] = React.useState("");
  const [state, setState] = React.useState("");
  const [postalCode, setPostalCode] = React.useState("");
  const [country, setCountry] = React.useState("India");
  const [saveToAddresses, setSaveToAddresses] = React.useState(false);

  // Billing address state
  const [sameAsShipping, setSameAsShipping] = React.useState(true);
  const [billingFirstName, setBillingFirstName] = React.useState("");
  const [billingLastName, setBillingLastName] = React.useState("");
  const [billingStreet, setBillingStreet] = React.useState("");
  const [billingCity, setBillingCity] = React.useState("");
  const [billingState, setBillingState] = React.useState("");
  const [billingPostalCode, setBillingPostalCode] = React.useState("");
  const [billingCountry] = React.useState("India");

  const [customerNote, setCustomerNote] = React.useState("");
  const [mobileSummaryOpen, setMobileSummaryOpen] = React.useState(false);

  React.useEffect(() => {
    setMounted(true);
    // Initialize idempotency key & restore guest checkout choice
    if (typeof window !== "undefined") {
      setIdempotencyKey(crypto.randomUUID());
      try {
        if (window.sessionStorage.getItem("veyora_checkout_guest_mode") === "true") {
          setGuestCheckoutChosen(true);
        }
      } catch {
        // Ignore storage errors
      }
    }
  }, []);

  // Pre-fill user profile if available
  React.useEffect(() => {
    if (user) {
      if (!email && user.email) setEmail(user.email);
      if (!firstName && user.firstName) setFirstName(user.firstName);
      if (!lastName && user.lastName) setLastName(user.lastName);
    }
  }, [user, email, firstName, lastName]);

  // If saved addresses load and user hasn't chosen one, pick default
  React.useEffect(() => {
    if (addresses.length > 0 && selectedAddressId === "new") {
      const defaultAddr = addresses.find((a) => a.isDefault) || addresses[0];
      if (defaultAddr) {
        setSelectedAddressId(defaultAddr.id);
      }
    }
  }, [addresses, selectedAddressId]);

  // Verified totals from server or fallback to client totals
  const activeTotals = serverTotals || cartTotals;
  const subtotal = activeTotals.subtotal;
  const discount = activeTotals.discount;
  const shippingFee = activeTotals.shipping;
  const tax = activeTotals.estimatedTax;
  const total = activeTotals.total;

  const handlePlaceOrder = async (e: React.FormEvent) => {
    e.preventDefault();

    if (!email) {
      notifyWarning("Contact details required", "Please provide a valid patron email address.");
      return;
    }

    let resolvedShippingAddress: CreateAddressPayload;

    if (selectedAddressId !== "new") {
      const saved = addresses.find((a) => a.id === selectedAddressId);
      if (!saved) {
        notifyWarning("Selected address not found", "Please pick or enter a delivery address.");
        return;
      }
      resolvedShippingAddress = {
        firstName: saved.firstName,
        lastName: saved.lastName,
        street: saved.street,
        apartment: saved.apartment,
        city: saved.city,
        state: saved.state,
        postalCode: saved.postalCode,
        country: saved.country,
        phone: saved.phone || phone,
      };
    } else {
      if (!firstName || !street || !city || !state || !postalCode) {
        notifyWarning(
          "Incomplete delivery destination",
          "First name, street, city, state and postal code are strictly required."
        );
        return;
      }
      resolvedShippingAddress = {
        firstName,
        lastName: lastName || firstName,
        street,
        apartment,
        city,
        state,
        postalCode,
        country,
        phone,
      };

      // If user wants to save address
      if (saveToAddresses && isAuthenticated) {
        try {
          await createAddressAsync({
            ...resolvedShippingAddress,
            isDefault: addresses.length === 0,
          });
        } catch {
          // Non-blocking for order completion
        }
      }
    }

    let resolvedBillingAddress: CreateAddressPayload | undefined;
    if (!sameAsShipping) {
      if (
        !billingFirstName ||
        !billingStreet ||
        !billingCity ||
        !billingState ||
        !billingPostalCode
      ) {
        notifyWarning(
          "Incomplete billing address",
          "Please complete all required billing address fields."
        );
        return;
      }
      resolvedBillingAddress = {
        firstName: billingFirstName,
        lastName: billingLastName || billingFirstName,
        street: billingStreet,
        city: billingCity,
        state: billingState,
        postalCode: billingPostalCode,
        country: billingCountry,
      };
    }

    try {
      const order = await placeOrderAsync({
        customerEmail: email,
        customerName:
          `${resolvedShippingAddress.firstName} ${resolvedShippingAddress.lastName}`.trim(),
        shippingAddress: resolvedShippingAddress,
        billingAddress: resolvedBillingAddress,
        sameAsShipping,
        shippingMethod,
        customerNote: customerNote || undefined,
        idempotencyKey: idempotencyKey || crypto.randomUUID(),
      });

      setPendingPaymentOrder(order);
      if (typeof window !== "undefined") {
        window.history.replaceState(null, "", `/checkout?orderId=${encodeURIComponent(order.id)}`);
      }
      await launchPayment(order, false);
    } catch (err: unknown) {
      notifyApiError(err);
    }
  };

  const finalizeConfirmedPayment = React.useCallback(
    (order: OrderDto, verification?: PaymentVerificationResultDto, showToast = true) => {
      if (verification) setVerifiedPayment(verification);
      setBackendPaymentStatus("captured");
      setPendingVerifyPayload(null);
      setPaymentFailureReason(null);
      setCompletedOrder({ ...order, status: "confirmed" });
      setPendingPaymentOrder(null);
      if (showToast) {
        notifySuccess("Payment successful", `payment-success:${order.id}`);
      }
      queryClient.invalidateQueries({ queryKey: cartKeys.current() });
      queryClient.invalidateQueries({ queryKey: orderKeys.all });
      queryClient.invalidateQueries({ queryKey: paymentKeys.status(order.id) });
    },
    [queryClient]
  );

  // Recover order & payment state on browser refresh when ?orderId=... is in the URL
  React.useEffect(() => {
    if (!mounted || typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    const urlOrderId = params.get("orderId")?.trim();
    if (!urlOrderId || pendingPaymentOrder || completedOrder) return;

    let cancelled = false;
    (async () => {
      try {
        const [order, details] = await Promise.all([
          checkoutApi.getOrder(urlOrderId),
          paymentApi.getPaymentStatus(urlOrderId).catch(() => null),
        ]);
        if (cancelled) return;

        if (details?.status === "successful" || order.status === "confirmed") {
          finalizeConfirmedPayment(order, undefined, false);
          return;
        }

        setPendingPaymentOrder(order);
        if (details?.status === "failed") {
          setBackendPaymentStatus("failed");
        } else if (details?.status === "processing") {
          setBackendPaymentStatus("authorized");
        } else {
          setBackendPaymentStatus("awaiting_gateway");
        }
      } catch {
        // Order not accessible or does not exist
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [mounted, pendingPaymentOrder, completedOrder, finalizeConfirmedPayment]);

  // Poll server payment status automatically while payment is authorized/unknown,
  // and refetch immediately on Socket.IO PAYMENT_UPDATED or reconnect.
  const { data: polledPayment, refetch: refetchPaymentStatus } = usePaymentStatus(
    pendingPaymentOrder?.id || "",
    Boolean(
      pendingPaymentOrder &&
      (backendPaymentStatus === "authorized" || backendPaymentStatus === "unknown")
    ),
    4000
  );

  React.useEffect(() => {
    const orderId = pendingPaymentOrder?.id;
    if (!socket || !isConnected || !orderId) return;

    socket.emit(SOCKET_EVENTS.CLIENT_TO_SERVER.JOIN_ORDER, { orderId });
    // Refetch authoritative status on socket connect/reconnect to recover missed events
    void refetchPaymentStatus();

    const handlePaymentUpdated = (payload: { orderId?: string }) => {
      if (payload?.orderId === orderId) {
        void refetchPaymentStatus();
      }
    };

    socket.on(SOCKET_EVENTS.SERVER_TO_CLIENT.PAYMENT_UPDATED, handlePaymentUpdated);
    return () => {
      socket.off(SOCKET_EVENTS.SERVER_TO_CLIENT.PAYMENT_UPDATED, handlePaymentUpdated);
      socket.emit(SOCKET_EVENTS.CLIENT_TO_SERVER.LEAVE_ORDER, { orderId });
    };
  }, [socket, isConnected, pendingPaymentOrder?.id, refetchPaymentStatus]);

  React.useEffect(() => {
    if (polledPayment?.status === "successful" && pendingPaymentOrder) {
      finalizeConfirmedPayment(pendingPaymentOrder);
    } else if (polledPayment?.status === "failed" && pendingPaymentOrder) {
      setBackendPaymentStatus("failed");
    }
  }, [polledPayment, pendingPaymentOrder, finalizeConfirmedPayment]);

  const handleVerifyPayload = async (order: OrderDto, verifyPayload: VerifyPaymentPayload) => {
    try {
      setIsProcessingPayment(true);
      setBackendPaymentStatus("verifying");
      notifyInfo("Verifying your payment");
      const verification = await verifyPaymentAsync(verifyPayload);
      finalizeConfirmedPayment(order, verification, true);
    } catch (err: unknown) {
      const apiErr = err as { code?: string; statusCode?: number; message?: string };
      if (apiErr?.code === "PAYMENT_NOT_CAPTURED") {
        setBackendPaymentStatus("authorized");
        setPendingVerifyPayload(null);
        notifyInfo("Payment is being confirmed");
      } else if (
        apiErr?.code === "PAYMENT_STATUS_UNKNOWN" ||
        (typeof apiErr?.statusCode === "number" && apiErr.statusCode >= 500)
      ) {
        setBackendPaymentStatus("unknown");
        setPendingVerifyPayload(verifyPayload);
        notifyWarning("Unable to confirm payment yet");
      } else {
        setBackendPaymentStatus("failed");
        setPaymentFailureReason(apiErr?.message || "Payment could not be completed.");
        setPendingVerifyPayload(null);
        notifyApiError({ code: "PAYMENT_FAILED", statusCode: 400 }, "Payment failed");
      }
    } finally {
      setIsProcessingPayment(false);
    }
  };

  const launchPayment = async (order: OrderDto, isRetry = false) => {
    try {
      setIsProcessingPayment(true);
      setPaymentGatewayUnavailable(false);
      setPaymentFailureReason(null);
      setBackendPaymentStatus("initiating");
      const initDto = isRetry
        ? await retryPaymentAsync({ orderId: order.id })
        : await initiatePaymentAsync({
            orderId: order.id,
            provider: "razorpay",
            currency: "INR",
          });
      setPendingPaymentOrder(order);
      setBackendPaymentStatus("awaiting_gateway");

      const rzpLoaded = await loadRazorpayScript();
      if (rzpLoaded && (window as any).Razorpay) {
        const rzp = new (window as any).Razorpay({
          key: initDto.keyId,
          amount: initDto.amountSubunits,
          currency: initDto.currency,
          name: "Veyora Haute Couture",
          description: `Order #${initDto.orderNumber}`,
          order_id: initDto.gatewayOrderId,
          prefill: {
            name: initDto.customer?.name,
            email: initDto.customer?.email,
            contact: initDto.customer?.phone,
          },
          theme: {
            color: "#0a0a0a",
          },
          handler: async function (response: {
            razorpay_order_id: string;
            razorpay_payment_id: string;
            razorpay_signature: string;
          }) {
            setIsModalOpen(false);
            await handleVerifyPayload(order, {
              orderId: initDto.orderId,
              gatewayOrderId: response.razorpay_order_id,
              gatewayPaymentId: response.razorpay_payment_id,
              gatewaySignature: response.razorpay_signature,
            });
          },
          modal: {
            ondismiss: function () {
              setIsModalOpen(false);
              setBackendPaymentStatus("awaiting_gateway");
              notifyWarning("You can safely retry payment");
              setIsProcessingPayment(false);
            },
          },
        });

        rzp.on("payment.failed", function (response: { error?: { description?: string } }) {
          setIsModalOpen(false);
          setBackendPaymentStatus("failed");
          const safeDesc =
            response?.error?.description || "Payment could not be completed. Please try again.";
          setPaymentFailureReason(safeDesc);
          notifyApiError({ code: "PAYMENT_FAILED", statusCode: 400 }, "Payment failed");
          setIsProcessingPayment(false);
        });

        setIsModalOpen(true);
        notifyInfo("Secure payment opened");
        rzp.open();
      } else {
        setPaymentGatewayUnavailable(true);
        setBackendPaymentStatus("failed");
        notifyApiError(
          { code: "PAYMENT_GATEWAY_UNAVAILABLE", statusCode: 503 },
          "Razorpay checkout script could not be loaded. Please check your connection or ad blocker and retry."
        );
      }
    } catch (err: unknown) {
      const apiErr = err as { code?: string; statusCode?: number; message?: string };
      if (apiErr?.code === "PAYMENT_ALREADY_SETTLED") {
        finalizeConfirmedPayment(order);
        return;
      }
      if (apiErr?.code === "PAYMENT_NOT_CAPTURED") {
        setBackendPaymentStatus("authorized");
      } else if (apiErr?.code === "PAYMENT_ORDER_CREATION_FAILED") {
        setBackendPaymentStatus("failed");
        setPaymentFailureReason(
          apiErr?.message || "Unable to create Razorpay order. Please try again."
        );
      } else if (apiErr?.code === "PAYMENT_STATUS_UNKNOWN" || (apiErr?.statusCode ?? 0) >= 500) {
        setBackendPaymentStatus("unknown");
      } else {
        setBackendPaymentStatus("failed");
        setPaymentFailureReason(apiErr?.message || null);
      }
      notifyApiError(err);
    } finally {
      setIsProcessingPayment(false);
    }
  };

  const handleRefreshPaymentStatus = async () => {
    if (!pendingPaymentOrder) return;
    try {
      setIsRefreshingStatus(true);
      const details = await paymentApi.getPaymentStatus(pendingPaymentOrder.id);
      if (details.status === "successful") {
        finalizeConfirmedPayment(pendingPaymentOrder);
      } else if (details.status === "failed") {
        setBackendPaymentStatus("failed");
        notifyWarning("Payment could not be completed. You can safely retry payment.");
      } else if (details.status === "processing") {
        setBackendPaymentStatus("authorized");
        notifyWarning(
          "We're still checking your payment status. Please don't make another payment yet."
        );
      } else {
        setBackendPaymentStatus("awaiting_gateway");
        notifyWarning("Payment is still awaiting confirmation.");
      }
    } catch (err: unknown) {
      notifyApiError(err);
    } finally {
      setIsRefreshingStatus(false);
    }
  };

  if (!mounted) {
    return (
      <div className="py-16">
        <Container size="xl" className="space-y-6">
          <div className="h-8 w-48 rounded-lg bg-muted animate-pulse" />
          <div className="h-96 rounded-3xl bg-muted/40 animate-pulse" />
        </Container>
      </div>
    );
  }

  // Confirmation View
  if (completedOrder) {
    return (
      <div className="py-20 md:py-28">
        <Container size="sm" className="space-y-8 text-center">
          <div className="mx-auto flex h-20 w-20 items-center justify-center rounded-3xl border border-emerald-500/20 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400">
            <CheckCircle2 className="h-10 w-10 stroke-[2]" />
          </div>

          <div className="space-y-3">
            <span className="font-mono text-xs uppercase tracking-widest text-muted-foreground">
              Order Confirmed & Settled // {completedOrder.orderNumber}
            </span>
            <h1 className="text-3xl sm:text-4xl font-extrabold tracking-tight text-foreground">
              Thank You for Your Patronage
            </h1>
            <p className="mx-auto max-w-md text-sm text-muted-foreground leading-relaxed">
              We have dispatched your verified receipt to{" "}
              <strong className="text-foreground">{completedOrder.customerEmail}</strong>. Payment
              has been cryptographically confirmed and our climate-controlled atelier has commenced
              tailored fulfillment.
            </p>
          </div>

          <div className="rounded-3xl border border-border bg-card p-4 sm:p-6 text-left space-y-4 max-w-md mx-auto text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/60 pb-3">
              <span className="text-muted-foreground">Payment Verification</span>
              <Badge
                variant="outline"
                className="border-emerald-500/30 text-emerald-600 dark:text-emerald-400 font-mono text-[10px] flex items-center gap-1"
              >
                <ShieldCheck className="h-3 w-3" />
                <span>HMAC VERIFIED & SETTLED</span>
              </Badge>
            </div>

            {verifiedPayment?.gatewayPaymentId && (
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/60 pb-3">
                <span className="text-muted-foreground">Gateway Payment ID</span>
                <span className="font-mono text-[11px] text-foreground font-semibold break-all">
                  {verifiedPayment.gatewayPaymentId}
                </span>
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/60 pb-3">
              <span className="text-muted-foreground">Courier Service</span>
              <span className="font-semibold text-foreground text-right">
                {completedOrder.shippingMethod === "express"
                  ? "Atelier Express Priority (1-2 Days)"
                  : "Carbon-Neutral Ground Courier (3-5 Days)"}
              </span>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/60 pb-3">
              <span className="text-muted-foreground">Recipient</span>
              <span className="font-semibold text-foreground text-right">
                {completedOrder.shippingAddress.firstName} {completedOrder.shippingAddress.lastName}
              </span>
            </div>

            <div className="flex flex-wrap items-start justify-between gap-2 border-b border-border/60 pb-3">
              <span className="text-muted-foreground shrink-0">Destination</span>
              <span className="font-semibold text-foreground text-right">
                {completedOrder.shippingAddress.street}, {completedOrder.shippingAddress.city},{" "}
                {completedOrder.shippingAddress.state} {completedOrder.shippingAddress.postalCode}
              </span>
            </div>

            <div className="flex justify-between pt-1">
              <span className="text-muted-foreground">Total Authorized</span>
              <span className="font-bold text-base text-foreground tabular-nums">
                ₹{completedOrder.total.toFixed(2)}
              </span>
            </div>
          </div>

          <div className="flex flex-col sm:flex-row items-center justify-center gap-3 pt-2">
            <Button
              asChild
              size="lg"
              className="w-full sm:w-auto rounded-full px-8 text-xs font-semibold"
            >
              <Link href="/orders">Inspect Order Status & Telemetry</Link>
            </Button>
            <Button
              asChild
              variant="outline"
              size="lg"
              className="w-full sm:w-auto rounded-full px-8 text-xs font-semibold"
            >
              <Link href="/shop">Continue Exploring Haute Couture</Link>
            </Button>
          </div>
        </Container>
      </div>
    );
  }

  // Pending / Retry Payment View (when order is created and awaiting Razorpay settlement)
  if (pendingPaymentOrder && !completedOrder) {
    return (
      <div className="py-16">
        <Container size="sm" className="space-y-6">
          <div
            role="status"
            aria-live="polite"
            className="rounded-3xl border border-border/70 bg-card p-6 sm:p-8 space-y-6 shadow-sm"
          >
            <div className="flex items-start gap-3">
              <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-amber-500/10 text-amber-600">
                <AlertTriangle className="h-5 w-5" />
              </div>
              <div className="space-y-1">
                <h1 className="text-xl font-bold tracking-tight">
                  {paymentGatewayUnavailable
                    ? "Payment Gateway Unavailable"
                    : backendPaymentStatus === "initiating"
                      ? "Redirecting to secure payment..."
                      : backendPaymentStatus === "verifying"
                        ? "Confirming payment with Razorpay..."
                        : backendPaymentStatus === "authorized" ||
                            backendPaymentStatus === "unknown"
                          ? "Checking Payment Status"
                          : backendPaymentStatus === "failed"
                            ? "Payment could not be completed."
                            : "Complete Your Payment"}
                </h1>
                <p className="text-xs text-muted-foreground">
                  {backendPaymentStatus === "verifying" ? (
                    "Payment received. Verifying your transaction..."
                  ) : backendPaymentStatus === "authorized" ||
                    backendPaymentStatus === "unknown" ? (
                    "We're still checking your payment status. Please don't make another payment yet."
                  ) : backendPaymentStatus === "failed" && paymentFailureReason ? (
                    paymentFailureReason
                  ) : (
                    <>
                      Order{" "}
                      <span className="font-mono font-semibold">
                        #{pendingPaymentOrder.orderNumber}
                      </span>{" "}
                      has been created and is awaiting verified Razorpay settlement.
                    </>
                  )}
                </p>
              </div>
            </div>

            {paymentGatewayUnavailable && (
              <Alert variant="destructive" className="rounded-2xl">
                <AlertTriangle className="h-4 w-4" />
                <AlertTitle className="text-xs font-semibold">
                  Razorpay Checkout Could Not Load
                </AlertTitle>
                <AlertDescription className="text-xs">
                  Please check your internet connection or disable script blockers, then retry
                  payment or refresh your payment status from the server.
                </AlertDescription>
              </Alert>
            )}

            <div className="rounded-2xl border border-border/60 bg-muted/20 p-4 space-y-2 text-xs">
              <div className="flex justify-between">
                <span className="text-muted-foreground">Order Number</span>
                <span className="font-mono font-semibold">{pendingPaymentOrder.orderNumber}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-muted-foreground">Payment State</span>
                <Badge variant="outline" className="capitalize">
                  {backendPaymentStatus || pendingPaymentOrder.status || "pending"}
                </Badge>
              </div>
              <div className="flex justify-between">
                <span className="text-muted-foreground">Amount Due</span>
                <span className="font-bold tabular-nums">
                  ₹{pendingPaymentOrder.total.toFixed(2)}
                </span>
              </div>
            </div>

            <div className="flex flex-col sm:flex-row gap-3">
              {pendingVerifyPayload ? (
                <Button
                  type="button"
                  onClick={() => handleVerifyPayload(pendingPaymentOrder, pendingVerifyPayload)}
                  disabled={isProcessingPayment}
                  className="flex-1 rounded-xl text-xs font-semibold"
                >
                  {isProcessingPayment ? (
                    <span className="flex items-center gap-2">
                      <Loader className="h-3.5 w-3.5 animate-spin" />
                      <span>Confirming payment with Razorpay...</span>
                    </span>
                  ) : (
                    "Retry Verification"
                  )}
                </Button>
              ) : (
                <Button
                  type="button"
                  onClick={() => launchPayment(pendingPaymentOrder, true)}
                  disabled={
                    isProcessingPayment ||
                    isModalOpen ||
                    backendPaymentStatus === "authorized" ||
                    backendPaymentStatus === "unknown" ||
                    backendPaymentStatus === "verifying"
                  }
                  className="flex-1 rounded-xl text-xs font-semibold"
                >
                  {isProcessingPayment || isModalOpen ? (
                    <span className="flex items-center gap-2">
                      <Loader className="h-3.5 w-3.5 animate-spin" />
                      <span>
                        {backendPaymentStatus === "verifying"
                          ? "Confirming payment with Razorpay..."
                          : "Redirecting to secure payment..."}
                      </span>
                    </span>
                  ) : (
                    "Retry Razorpay Payment"
                  )}
                </Button>
              )}
              <Button
                type="button"
                variant="outline"
                onClick={handleRefreshPaymentStatus}
                disabled={isRefreshingStatus}
                className="rounded-xl text-xs font-semibold gap-2"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${isRefreshingStatus ? "animate-spin" : ""}`} />
                <span>Check Payment Status</span>
              </Button>
            </div>
          </div>
        </Container>
      </div>
    );
  }

  const handleContinueAsGuest = () => {
    setGuestCheckoutChosen(true);
    if (typeof window !== "undefined") {
      try {
        window.sessionStorage.setItem("veyora_checkout_guest_mode", "true");
      } catch {
        // Ignore storage errors
      }
    }
  };

  // Loading View while auth/cart hydrates
  if (
    !mounted ||
    authStatus === "initializing" ||
    authStatus === "refreshing" ||
    (isCartLoading && cartItems.length === 0 && !completedOrder && !pendingPaymentOrder)
  ) {
    return (
      <div className="py-12" data-testid="checkout-loading">
        <Container size="xl" className="space-y-6">
          <div className="h-8 w-48 rounded-lg bg-muted animate-pulse" />
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-8">
            <div className="lg:col-span-7 h-96 rounded-2xl bg-muted/40 animate-pulse" />
            <div className="lg:col-span-5 h-72 rounded-2xl bg-muted/40 animate-pulse" />
          </div>
        </Container>
      </div>
    );
  }

  // Empty Bag View
  if (cartItems.length === 0) {
    return (
      <div className="py-20 text-center">
        <Container size="sm" className="space-y-6">
          <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-2xl bg-muted/60 text-muted-foreground">
            <ShoppingBag className="h-8 w-8" />
          </div>
          <div className="space-y-2">
            <h1 className="text-2xl font-bold tracking-tight">Your shopping bag is empty</h1>
            <p className="text-xs text-muted-foreground max-w-sm mx-auto">
              Select garments from our seasonal collection before proceeding through atelier
              checkout.
            </p>
          </div>
          <Button asChild className="rounded-full px-8 text-xs font-semibold">
            <Link href="/shop">Explore Haute Couture</Link>
          </Button>
        </Container>
      </div>
    );
  }

  // Checkout Identity Selection Gate for unauthenticated guests
  if (!isAuthenticated && !guestCheckoutChosen) {
    return (
      <CheckoutIdentityGate
        itemCount={cartTotals.itemCount}
        subtotal={cartTotals.subtotal}
        onContinueAsGuest={handleContinueAsGuest}
      />
    );
  }

  return (
    <div className="py-8 md:py-14 space-y-6 sm:space-y-8">
      <Container size="xl" className="space-y-6 sm:space-y-8">
        {/* Navigation & Encryption Header */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/60 pb-4 sm:pb-5">
          <Link
            href="/cart"
            className="inline-flex items-center gap-2 text-xs font-medium text-muted-foreground hover:text-foreground transition-colors"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            <span>Return to Shopping Bag</span>
          </Link>

          <div className="flex flex-wrap items-center gap-3 text-xs font-medium text-muted-foreground">
            {!isAuthenticated && (
              <Link
                href="/login?redirect=%2Fcheckout"
                className="text-primary hover:underline font-semibold"
              >
                Sign in to use saved details
              </Link>
            )}
            <span className="inline-flex items-center gap-2">
              <Lock className="h-3.5 w-3.5 text-primary shrink-0" />
              <span>Secure checkout and payment processing</span>
            </span>
          </div>
        </div>

        {/* Checkout Progress Indicator */}
        <nav
          aria-label="Checkout progress"
          className="rounded-2xl border border-border bg-card px-4 py-3 sm:px-6"
        >
          <ol className="flex flex-wrap items-center justify-between gap-2 text-xs">
            {[
              { id: "cart", label: "Cart", status: "done" as const },
              { id: "address", label: "Address & Delivery", status: "active" as const },
              { id: "payment", label: "Payment", status: "upcoming" as const },
              { id: "confirmation", label: "Confirmation", status: "upcoming" as const },
            ].map((step, idx, arr) => (
              <li
                key={step.id}
                aria-current={step.status === "active" ? "step" : undefined}
                className={`flex items-center gap-2 ${
                  step.status === "upcoming"
                    ? "text-muted-foreground"
                    : "font-semibold text-foreground"
                }`}
              >
                <span
                  className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[11px] font-bold ${
                    step.status === "done"
                      ? "bg-emerald-600 text-white"
                      : step.status === "active"
                        ? "bg-foreground text-background"
                        : "border border-border bg-muted/40 text-muted-foreground"
                  }`}
                >
                  {step.status === "done" ? <Check className="h-3 w-3" /> : idx + 1}
                </span>
                <span>{step.label}</span>
                {idx < arr.length - 1 && (
                  <ChevronRight className="hidden sm:inline h-3.5 w-3.5 text-muted-foreground/50 ml-1" />
                )}
              </li>
            ))}
          </ol>
        </nav>

        {/* Mobile Collapsible Order Summary */}
        <div className="lg:hidden rounded-2xl border border-border bg-card overflow-hidden">
          <button
            type="button"
            onClick={() => setMobileSummaryOpen((prev) => !prev)}
            aria-expanded={mobileSummaryOpen}
            className="flex w-full items-center justify-between px-4 py-3.5 text-left text-xs font-semibold text-foreground"
          >
            <span className="inline-flex items-center gap-2">
              <ShoppingBag className="h-4 w-4 text-primary" />
              <span>
                {mobileSummaryOpen ? "Hide" : "Show"} Order Summary (
                {cartItems.reduce((acc, i) => acc + i.quantity, 0)} items)
              </span>
              <ChevronDown
                className={`h-4 w-4 text-muted-foreground transition-transform ${
                  mobileSummaryOpen ? "rotate-180" : ""
                }`}
              />
            </span>
            <span className="text-sm font-bold tabular-nums">₹{total.toFixed(2)}</span>
          </button>

          {mobileSummaryOpen && (
            <div className="border-t border-border/60 px-4 py-3 space-y-3 text-xs">
              <div className="space-y-2 divide-y divide-border/50">
                {cartItems.map((item) => (
                  <div
                    key={item.id}
                    className="flex items-center justify-between gap-2 pt-2 first:pt-0"
                  >
                    <span className="min-w-0 truncate text-muted-foreground">
                      {item.quantity}× {item.title}
                    </span>
                    <span className="shrink-0 font-semibold text-foreground tabular-nums">
                      ₹{(item.price * item.quantity).toFixed(2)}
                    </span>
                  </div>
                ))}
              </div>
              <Separator />
              <div className="flex justify-between text-muted-foreground">
                <span>Shipping</span>
                <span>{shippingFee === 0 ? "Complimentary" : `₹${shippingFee.toFixed(2)}`}</span>
              </div>
              <div className="flex justify-between text-muted-foreground">
                <span>Estimated Tax (8%)</span>
                <span className="tabular-nums">₹{tax.toFixed(2)}</span>
              </div>
              {discount > 0 && (
                <div className="flex justify-between text-emerald-600 dark:text-emerald-400">
                  <span>Discount</span>
                  <span className="tabular-nums">-₹{discount.toFixed(2)}</span>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Validation Warning Alert if items unavailable */}
        {warnings && warnings.length > 0 && (
          <Alert
            variant="destructive"
            className="rounded-2xl border-destructive/40 bg-destructive/10"
          >
            <AlertTriangle className="h-4 w-4" />
            <AlertTitle className="text-xs font-bold uppercase tracking-wider">
              Inventory Notice
            </AlertTitle>
            <AlertDescription className="text-xs space-y-1">
              {warnings.map((w, idx) => (
                <p key={idx}>{w}</p>
              ))}
            </AlertDescription>
          </Alert>
        )}

        <form onSubmit={handlePlaceOrder}>
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 items-start">
            {/* Left Column: Form Fields */}
            <div className="lg:col-span-7 min-w-0 space-y-6 sm:space-y-8">
              {/* 1. Contact Information */}
              <div className="rounded-3xl border border-border bg-card p-4 sm:p-6 space-y-4">
                <div className="flex items-center justify-between">
                  <h2 className="text-base font-bold tracking-tight text-foreground">
                    1. Contact Information
                  </h2>
                  {isAuthenticated && (
                    <Badge
                      variant="outline"
                      className="text-[10px] font-mono border-primary/30 text-primary"
                    >
                      AUTHENTICATED PATRON
                    </Badge>
                  )}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="space-y-1.5 sm:col-span-2">
                    <Label htmlFor="email" className="text-xs font-medium">
                      Email Address <span className="text-destructive">*</span>
                    </Label>
                    <Input
                      id="email"
                      type="email"
                      required
                      placeholder="patron@atelier.com"
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      className="rounded-xl text-xs h-10"
                    />
                    <p className="text-[11px] text-muted-foreground">
                      Order confirmation telemetry and climate shipment alerts will be dispatched
                      here.
                    </p>
                  </div>

                  <div className="space-y-1.5 sm:col-span-2">
                    <Label htmlFor="phone" className="text-xs font-medium">
                      Phone Number (for courier delivery notifications)
                    </Label>
                    <Input
                      id="phone"
                      type="tel"
                      placeholder="+91 98765 43210"
                      value={phone}
                      onChange={(e) => setPhone(e.target.value)}
                      className="rounded-xl text-xs h-10"
                    />
                  </div>
                </div>
              </div>

              {/* 2. Shipping Destination */}
              <div className="rounded-3xl border border-border bg-card p-4 sm:p-6 space-y-5">
                <div className="flex items-center justify-between">
                  <h2 className="text-base font-bold tracking-tight text-foreground flex items-center gap-2">
                    <MapPin className="h-4 w-4 text-primary" />
                    <span>2. Delivery Destination</span>
                  </h2>
                </div>

                {/* Saved Address Selector (if any saved addresses) */}
                {addresses.length > 0 && (
                  <div className="space-y-3 pb-2 border-b border-border/60">
                    <span className="text-xs font-semibold text-muted-foreground uppercase tracking-wider block">
                      Saved Atelier Addresses
                    </span>
                    <RadioGroup
                      value={selectedAddressId}
                      onValueChange={(val) => setSelectedAddressId(val)}
                      className="grid grid-cols-1 gap-2.5"
                    >
                      {addresses.map((addr: AddressDto) => (
                        <div
                          key={addr.id}
                          className={`flex items-start gap-3 rounded-2xl border p-3.5 cursor-pointer transition-all ${
                            selectedAddressId === addr.id
                              ? "border-primary bg-primary/5 shadow-xs"
                              : "border-border/70 hover:bg-muted/30"
                          }`}
                          onClick={() => setSelectedAddressId(addr.id)}
                        >
                          <RadioGroupItem
                            value={addr.id}
                            id={`addr-${addr.id}`}
                            className="mt-0.5"
                          />
                          <Label
                            htmlFor={`addr-${addr.id}`}
                            className="cursor-pointer text-xs space-y-1 flex-1 min-w-0"
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <span className="font-semibold text-foreground">
                                {addr.firstName} {addr.lastName}
                              </span>
                              {addr.isDefault && (
                                <Badge
                                  variant="secondary"
                                  className="text-[10px] px-1.5 py-0 font-mono"
                                >
                                  DEFAULT
                                </Badge>
                              )}
                            </div>
                            <p className="text-muted-foreground text-[11px] leading-relaxed">
                              {addr.street}
                              {addr.apartment ? `, ${addr.apartment}` : ""}, {addr.city},{" "}
                              {addr.state} {addr.postalCode}, {addr.country}
                            </p>
                            {addr.phone && (
                              <p className="text-[10px] text-muted-foreground font-mono">
                                Ph: {addr.phone}
                              </p>
                            )}
                          </Label>
                        </div>
                      ))}

                      <div
                        className={`flex items-center gap-3 rounded-2xl border p-3.5 cursor-pointer transition-all ${
                          selectedAddressId === "new"
                            ? "border-primary bg-primary/5"
                            : "border-border/70 hover:bg-muted/30"
                        }`}
                        onClick={() => setSelectedAddressId("new")}
                      >
                        <RadioGroupItem value="new" id="addr-new" />
                        <Label
                          htmlFor="addr-new"
                          className="cursor-pointer text-xs font-medium flex items-center gap-1.5"
                        >
                          <Plus className="h-3.5 w-3.5 text-primary" />
                          <span>Deliver to a New Atelier Destination</span>
                        </Label>
                      </div>
                    </RadioGroup>
                  </div>
                )}

                {/* New Address Fields (Rendered when no addresses or selectedAddressId === 'new') */}
                {(addresses.length === 0 || selectedAddressId === "new") && (
                  <div className="space-y-4 pt-1">
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div className="space-y-1.5">
                        <Label htmlFor="firstName" className="text-xs font-medium">
                          First Name <span className="text-destructive">*</span>
                        </Label>
                        <Input
                          id="firstName"
                          required
                          placeholder="Priya"
                          value={firstName}
                          onChange={(e) => setFirstName(e.target.value)}
                          className="rounded-xl text-xs h-10"
                        />
                      </div>
                      <div className="space-y-1.5">
                        <Label htmlFor="lastName" className="text-xs font-medium">
                          Last Name <span className="text-destructive">*</span>
                        </Label>
                        <Input
                          id="lastName"
                          required
                          placeholder="Sharma"
                          value={lastName}
                          onChange={(e) => setLastName(e.target.value)}
                          className="rounded-xl text-xs h-10"
                        />
                      </div>
                    </div>

                    <div className="space-y-1.5">
                      <Label htmlFor="street" className="text-xs font-medium">
                        Street Address <span className="text-destructive">*</span>
                      </Label>
                      <Input
                        id="street"
                        required
                        placeholder="Flat 402, Lotus Grandeur, 14th Main Road"
                        value={street}
                        onChange={(e) => setStreet(e.target.value)}
                        className="rounded-xl text-xs h-10"
                      />
                    </div>

                    <div className="space-y-1.5">
                      <Label htmlFor="apartment" className="text-xs font-medium">
                        Apartment, Suite, Unit (Optional)
                      </Label>
                      <Input
                        id="apartment"
                        placeholder="Tower B, Indiranagar"
                        value={apartment}
                        onChange={(e) => setApartment(e.target.value)}
                        className="rounded-xl text-xs h-10"
                      />
                    </div>

                    <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                      <div className="space-y-1.5">
                        <Label htmlFor="city" className="text-xs font-medium">
                          City <span className="text-destructive">*</span>
                        </Label>
                        <Input
                          id="city"
                          required
                          placeholder="Bengaluru"
                          value={city}
                          onChange={(e) => setCity(e.target.value)}
                          className="rounded-xl text-xs h-10"
                        />
                      </div>

                      <div className="space-y-1.5">
                        <Label htmlFor="state" className="text-xs font-medium">
                          State / Region <span className="text-destructive">*</span>
                        </Label>
                        <Input
                          id="state"
                          required
                          placeholder="Karnataka"
                          value={state}
                          onChange={(e) => setState(e.target.value)}
                          className="rounded-xl text-xs h-10"
                        />
                      </div>

                      <div className="space-y-1.5 col-span-2 sm:col-span-1">
                        <Label htmlFor="postalCode" className="text-xs font-medium">
                          Postal Code <span className="text-destructive">*</span>
                        </Label>
                        <Input
                          id="postalCode"
                          type="text"
                          inputMode="numeric"
                          maxLength={6}
                          required
                          placeholder="560038"
                          value={postalCode}
                          onChange={(e) => setPostalCode(e.target.value)}
                          className="rounded-xl text-xs h-11 sm:h-10"
                        />
                      </div>
                    </div>

                    <div className="space-y-1.5">
                      <Label htmlFor="country" className="text-xs font-medium">
                        Country / Territory <span className="text-destructive">*</span>
                      </Label>
                      <Input
                        id="country"
                        required
                        placeholder="India"
                        value={country}
                        onChange={(e) => setCountry(e.target.value)}
                        className="rounded-xl text-xs h-10"
                      />
                    </div>

                    {isAuthenticated && (
                      <div className="flex items-center space-x-2 pt-2">
                        <Checkbox
                          id="saveToAddresses"
                          checked={saveToAddresses}
                          onCheckedChange={(checked) => setSaveToAddresses(Boolean(checked))}
                        />
                        <Label
                          htmlFor="saveToAddresses"
                          className="text-xs font-normal text-muted-foreground cursor-pointer"
                        >
                          Save this delivery address to my Veyora patron profile
                        </Label>
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* 3. Delivery Method */}
              <div className="rounded-3xl border border-border bg-card p-4 sm:p-6 space-y-4">
                <div className="flex items-center justify-between">
                  <h2 className="text-base font-bold tracking-tight text-foreground flex items-center gap-2">
                    <Truck className="h-4 w-4 text-primary" />
                    <span>3. Delivery Method</span>
                  </h2>
                </div>

                <RadioGroup
                  value={shippingMethod}
                  onValueChange={(v) => setShippingMethod(v as "standard" | "express")}
                  className="space-y-2.5"
                >
                  {shippingOptions && shippingOptions.length > 0 ? (
                    shippingOptions.map((opt) => (
                      <div
                        key={opt.id}
                        className={`flex items-center justify-between rounded-2xl border p-4 transition-all cursor-pointer ${
                          shippingMethod === opt.id
                            ? "border-primary bg-primary/5"
                            : "border-border/80 hover:bg-muted/30"
                        }`}
                        onClick={() => setShippingMethod(opt.id)}
                      >
                        <div className="flex items-center gap-3">
                          <RadioGroupItem value={opt.id} id={`opt-${opt.id}`} />
                          <Label
                            htmlFor={`opt-${opt.id}`}
                            className="cursor-pointer text-xs space-y-0.5"
                          >
                            <div className="font-semibold text-foreground flex items-center gap-1.5">
                              <span>{opt.name}</span>
                              {opt.id === "express" && (
                                <Sparkles className="h-3 w-3 text-amber-500" />
                              )}
                            </div>
                            <div className="text-muted-foreground text-[11px]">
                              {opt.description}
                            </div>
                          </Label>
                        </div>
                        <span className="text-xs font-semibold tabular-nums text-foreground">
                          {opt.price === 0 ? "Complimentary" : `₹${opt.price.toFixed(2)}`}
                        </span>
                      </div>
                    ))
                  ) : (
                    <>
                      <div
                        className={`flex items-center justify-between rounded-2xl border p-4 transition-all cursor-pointer ${
                          shippingMethod === "standard"
                            ? "border-primary bg-primary/5"
                            : "border-border/80 hover:bg-muted/30"
                        }`}
                        onClick={() => setShippingMethod("standard")}
                      >
                        <div className="flex items-center gap-3">
                          <RadioGroupItem value="standard" id="shipping-standard" />
                          <Label
                            htmlFor="shipping-standard"
                            className="cursor-pointer text-xs space-y-0.5"
                          >
                            <div className="font-semibold text-foreground">
                              Carbon-Neutral Ground Courier
                            </div>
                            <div className="text-muted-foreground text-[11px]">
                              3–5 business days with insured tracking
                            </div>
                          </Label>
                        </div>
                        <span className="text-xs font-semibold tabular-nums text-foreground">
                          {subtotal >= 150 ? "Complimentary" : "₹15.00"}
                        </span>
                      </div>

                      <div
                        className={`flex items-center justify-between rounded-2xl border p-4 transition-all cursor-pointer ${
                          shippingMethod === "express"
                            ? "border-primary bg-primary/5"
                            : "border-border/80 hover:bg-muted/30"
                        }`}
                        onClick={() => setShippingMethod("express")}
                      >
                        <div className="flex items-center gap-3">
                          <RadioGroupItem value="express" id="shipping-express" />
                          <Label
                            htmlFor="shipping-express"
                            className="cursor-pointer text-xs space-y-0.5"
                          >
                            <div className="font-semibold text-foreground flex items-center gap-1.5">
                              <span>Atelier Priority Air Express</span>
                              <Sparkles className="h-3 w-3 text-amber-500" />
                            </div>
                            <div className="text-muted-foreground text-[11px]">
                              1–2 business days prioritized handling
                            </div>
                          </Label>
                        </div>
                        <span className="text-xs font-semibold tabular-nums text-foreground">
                          ₹25.00
                        </span>
                      </div>
                    </>
                  )}
                </RadioGroup>
              </div>

              {/* 4. Billing Information */}
              <div className="rounded-3xl border border-border bg-card p-4 sm:p-6 space-y-4">
                <h2 className="text-base font-bold tracking-tight text-foreground">
                  4. Billing Destination
                </h2>

                <div className="flex items-center space-x-2">
                  <Checkbox
                    id="sameAsShipping"
                    checked={sameAsShipping}
                    onCheckedChange={(checked) => setSameAsShipping(Boolean(checked))}
                  />
                  <Label
                    htmlFor="sameAsShipping"
                    className="text-xs font-normal text-muted-foreground cursor-pointer"
                  >
                    Billing address is identical to shipping destination
                  </Label>
                </div>

                {!sameAsShipping && (
                  <div className="space-y-4 pt-3 border-t border-border/60">
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div className="space-y-1.5">
                        <Label htmlFor="billingFirstName" className="text-xs font-medium">
                          First Name <span className="text-destructive">*</span>
                        </Label>
                        <Input
                          id="billingFirstName"
                          required
                          value={billingFirstName}
                          onChange={(e) => setBillingFirstName(e.target.value)}
                          className="rounded-xl text-xs h-10"
                        />
                      </div>
                      <div className="space-y-1.5">
                        <Label htmlFor="billingLastName" className="text-xs font-medium">
                          Last Name <span className="text-destructive">*</span>
                        </Label>
                        <Input
                          id="billingLastName"
                          required
                          value={billingLastName}
                          onChange={(e) => setBillingLastName(e.target.value)}
                          className="rounded-xl text-xs h-10"
                        />
                      </div>
                    </div>

                    <div className="space-y-1.5">
                      <Label htmlFor="billingStreet" className="text-xs font-medium">
                        Street Address <span className="text-destructive">*</span>
                      </Label>
                      <Input
                        id="billingStreet"
                        required
                        value={billingStreet}
                        onChange={(e) => setBillingStreet(e.target.value)}
                        className="rounded-xl text-xs h-10"
                      />
                    </div>

                    <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                      <div className="space-y-1.5">
                        <Label htmlFor="billingCity" className="text-xs font-medium">
                          City <span className="text-destructive">*</span>
                        </Label>
                        <Input
                          id="billingCity"
                          required
                          value={billingCity}
                          onChange={(e) => setBillingCity(e.target.value)}
                          className="rounded-xl text-xs h-10"
                        />
                      </div>
                      <div className="space-y-1.5">
                        <Label htmlFor="billingState" className="text-xs font-medium">
                          State <span className="text-destructive">*</span>
                        </Label>
                        <Input
                          id="billingState"
                          required
                          value={billingState}
                          onChange={(e) => setBillingState(e.target.value)}
                          className="rounded-xl text-xs h-10"
                        />
                      </div>
                      <div className="space-y-1.5 col-span-2 sm:col-span-1">
                        <Label htmlFor="billingPostalCode" className="text-xs font-medium">
                          Postal Code <span className="text-destructive">*</span>
                        </Label>
                        <Input
                          id="billingPostalCode"
                          required
                          value={billingPostalCode}
                          onChange={(e) => setBillingPostalCode(e.target.value)}
                          className="rounded-xl text-xs h-10"
                        />
                      </div>
                    </div>
                  </div>
                )}
              </div>

              {/* 5. Special Atelier Requests / Notes */}
              <div className="rounded-3xl border border-border bg-card p-4 sm:p-6 space-y-3">
                <Label htmlFor="customerNote" className="text-xs font-bold text-foreground">
                  Order Instructions & Packaging Notes (Optional)
                </Label>
                <Input
                  id="customerNote"
                  placeholder="e.g., Leave package with security desk, eco-friendly unboxing"
                  value={customerNote}
                  onChange={(e) => setCustomerNote(e.target.value)}
                  className="rounded-xl text-xs h-10"
                />
              </div>

              {/* Submit CTA */}
              <Button
                type="submit"
                size="lg"
                disabled={
                  isPlacingOrder ||
                  isProcessingPayment ||
                  (validation !== undefined && !isCheckoutValid)
                }
                className="w-full rounded-2xl font-bold text-sm  border-border h-13"
              >
                {isPlacingOrder || isProcessingPayment ? (
                  <span className="flex items-center gap-2">
                    <Loader className="h-4 w-4 animate-spin" />
                    <span>
                      {isPlacingOrder
                        ? "Verifying Atelier Stock & Placing Order..."
                        : "Connecting to Secure Payment Gateway..."}
                    </span>
                  </span>
                ) : (
                  `Proceed to Secure Payment • ₹${total.toFixed(2)}`
                )}
              </Button>
            </div>

            {/* Right Column: Order Line Items & Financial Breakdown */}
            <div className="lg:col-span-5 lg:sticky lg:top-24 space-y-6">
              <div className="rounded-3xl border border-border bg-card p-4 sm:p-6 space-y-5">
                <div className="flex items-center justify-between">
                  <h2 className="text-base font-bold tracking-tight text-foreground">
                    Order Summary
                  </h2>
                  <span className="rounded-full bg-muted px-2.5 py-0.5 text-xs font-semibold text-muted-foreground tabular-nums">
                    {cartItems.reduce((acc, i) => acc + i.quantity, 0)} garments
                  </span>
                </div>

                {/* Line Items */}
                <div className="max-h-72 overflow-y-auto divide-y divide-border/60 pr-1 space-y-0.5">
                  {cartItems.map((item) => (
                    <div key={item.id} className="flex items-center justify-between gap-3 py-3">
                      <div className="flex items-center gap-3 min-w-0 flex-1">
                        <div className="relative h-14 w-14 shrink-0 overflow-hidden rounded-xl border border-border/60 bg-muted/40">
                          {item.image ? (
                            <OptimizedImage
                              src={item.image}
                              alt={item.title}
                              fill
                              className="object-cover object-top"
                              sizes="56px"
                            />
                          ) : (
                            <div className="flex h-full w-full items-center justify-center font-mono text-[10px] text-muted-foreground">
                              VY
                            </div>
                          )}
                          <span className="absolute -top-1 -right-1 flex h-4 w-4 items-center justify-center rounded-full bg-primary text-[9px] font-bold text-primary-foreground">
                            {item.quantity}
                          </span>
                        </div>

                        <div className="space-y-0.5 min-w-0 flex-1">
                          <p className="text-xs font-semibold text-foreground line-clamp-1">
                            {item.title}
                          </p>
                          {(item.color || item.size) && (
                            <p className="text-[10px] text-muted-foreground truncate">
                              {item.color} {item.size && `• ${item.size}`}
                            </p>
                          )}
                        </div>
                      </div>

                      <div className="shrink-0 text-right text-xs font-bold text-foreground tabular-nums">
                        ₹{(item.price * item.quantity).toFixed(2)}
                      </div>
                    </div>
                  ))}
                </div>

                <Separator />

                {/* Financial Ledger Calculation */}
                <div className="space-y-2.5 text-xs">
                  <div className="flex justify-between text-muted-foreground">
                    <span>Subtotal</span>
                    <span className="text-foreground font-semibold tabular-nums">
                      ₹{subtotal.toFixed(2)}
                    </span>
                  </div>

                  {discount > 0 && (
                    <div className="flex justify-between text-emerald-600 dark:text-emerald-400 font-medium">
                      <span>Privilege Discount</span>
                      <span className="tabular-nums">-₹{discount.toFixed(2)}</span>
                    </div>
                  )}

                  <div className="flex justify-between text-muted-foreground">
                    <span>Insured Courier Delivery</span>
                    <span className="tabular-nums">
                      {shippingFee === 0 ? (
                        <span className="text-emerald-600 dark:text-emerald-400 font-medium">
                          Complimentary
                        </span>
                      ) : (
                        `₹${shippingFee.toFixed(2)}`
                      )}
                    </span>
                  </div>

                  <div className="flex justify-between text-muted-foreground">
                    <span>Estimated Tax (8%)</span>
                    <span className="tabular-nums">₹{tax.toFixed(2)}</span>
                  </div>

                  <Separator />

                  <div className="flex items-baseline justify-between text-sm font-bold text-foreground">
                    <span>Authorized Total</span>
                    <span className="text-xl tabular-nums">₹{total.toFixed(2)}</span>
                  </div>
                </div>

                <div className="flex items-center justify-center gap-1.5 text-[11px] text-muted-foreground pt-2">
                  <ShieldCheck className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
                  <span>Product details and care guidance are listed per garment</span>
                </div>
              </div>
            </div>
          </div>
        </form>
      </Container>
    </div>
  );
}

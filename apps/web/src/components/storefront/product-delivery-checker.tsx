"use client";

import * as React from "react";
import { MapPin, Truck, CheckCircle2, AlertCircle, Loader } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { shippingApi } from "@/lib/api/shipping-api";
import type { ShippingRateQuote } from "@veyora/types";
import { cn } from "@/lib/utils";

interface ProductDeliveryCheckerProps {
  productId: string;
  price: number;
  quantity: number;
  className?: string;
}

type CheckerState =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "serviceable"; pincode: string; zoneName: string; quotes: ShippingRateQuote[] }
  | { status: "not_serviceable"; pincode: string }
  | { status: "error"; message: string };

const PINCODE_REGEX = /^\d{6}$/;

export function ProductDeliveryChecker({
  productId,
  price,
  quantity,
  className,
}: ProductDeliveryCheckerProps) {
  const [pincode, setPincode] = React.useState("");
  const [state, setState] = React.useState<CheckerState>({ status: "idle" });
  const inFlightRef = React.useRef(false);

  const handleCheck = async (e: React.FormEvent) => {
    e.preventDefault();
    if (inFlightRef.current) return;

    const trimmed = pincode.trim();
    if (!PINCODE_REGEX.test(trimmed)) {
      setState({
        status: "error",
        message: "Please enter a valid 6-digit Indian pincode.",
      });
      return;
    }

    inFlightRef.current = true;
    setState({ status: "loading" });

    try {
      const result = await shippingApi.calculateRates({
        destinationPostalCode: trimmed,
        destinationCountry: "IN",
        subtotal: price * quantity,
        items: [{ productId, quantity }],
      });

      if (!result.quotes || result.quotes.length === 0) {
        setState({ status: "not_serviceable", pincode: trimmed });
      } else {
        setState({
          status: "serviceable",
          pincode: trimmed,
          zoneName: result.zoneName,
          quotes: result.quotes,
        });
      }
    } catch {
      setState({
        status: "error",
        message: "Unable to check delivery availability right now. Please try again.",
      });
    } finally {
      inFlightRef.current = false;
    }
  };

  return (
    <div className={cn("rounded-2xl border border-border bg-card p-4 space-y-3", className)}>
      <div className="flex items-center gap-2 text-xs font-semibold text-foreground">
        <MapPin className="h-3.5 w-3.5 text-primary shrink-0" aria-hidden="true" />
        <span>Check Delivery &amp; Shipping</span>
      </div>

      <form onSubmit={handleCheck} className="flex items-center gap-2">
        <label htmlFor="pdp-pincode-input" className="sr-only">
          6-digit delivery pincode
        </label>
        <Input
          id="pdp-pincode-input"
          type="text"
          inputMode="numeric"
          maxLength={6}
          value={pincode}
          onChange={(e) => {
            const digitsOnly = e.target.value.replace(/\D/g, "").slice(0, 6);
            setPincode(digitsOnly);
            if (state.status !== "idle") {
              setState({ status: "idle" });
            }
          }}
          placeholder="Enter 6-digit pincode"
          aria-invalid={state.status === "error"}
          className="h-10 flex-1 text-xs shadow-none"
        />
        <Button
          type="submit"
          variant="outline"
          size="sm"
          disabled={state.status === "loading"}
          className="h-10 shrink-0 px-4 text-xs font-semibold shadow-none"
        >
          {state.status === "loading" ? (
            <Loader className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
          ) : (
            "Check"
          )}
        </Button>
      </form>

      {state.status === "error" && (
        <p role="alert" className="flex items-center gap-1.5 text-xs text-destructive">
          <AlertCircle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>{state.message}</span>
        </p>
      )}

      {state.status === "not_serviceable" && (
        <p role="status" className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <AlertCircle className="h-3.5 w-3.5 shrink-0 text-amber-500" aria-hidden="true" />
          <span>Delivery is currently unavailable for pincode {state.pincode}.</span>
        </p>
      )}

      {state.status === "serviceable" && (
        <div role="status" className="space-y-2 border-t border-border/60 pt-2.5">
          <div className="flex items-center gap-1.5 text-xs font-medium text-emerald-600 dark:text-emerald-400">
            <CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>
              Available for {state.pincode} ({state.zoneName})
            </span>
          </div>
          <ul className="space-y-1.5">
            {state.quotes.slice(0, 2).map((quote) => (
              <li
                key={quote.methodId}
                className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted-foreground"
              >
                <span className="inline-flex items-center gap-1.5 text-foreground font-medium">
                  <Truck className="h-3 w-3 text-muted-foreground" aria-hidden="true" />
                  <span>{quote.name}</span>
                  <span className="text-muted-foreground font-normal">
                    ({quote.estimatedDaysMin}–{quote.estimatedDaysMax} days)
                  </span>
                </span>
                <span className="font-semibold text-foreground tabular-nums">
                  {quote.isFree || quote.amount === 0 ? "Free" : `₹${quote.amount.toFixed(0)}`}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

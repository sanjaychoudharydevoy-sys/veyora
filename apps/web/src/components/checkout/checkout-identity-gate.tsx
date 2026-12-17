"use client";

import * as React from "react";
import Link from "next/link";
import { Container } from "@/components/ui/container";
import { Button } from "@/components/ui/button";
import { ArrowLeft, ArrowRight, Lock, LogIn, ShoppingBag, UserCheck, UserPlus } from "lucide-react";

interface CheckoutIdentityGateProps {
  itemCount: number;
  subtotal: number;
  onContinueAsGuest: () => void;
}

export function CheckoutIdentityGate({
  itemCount,
  subtotal,
  onContinueAsGuest,
}: CheckoutIdentityGateProps) {
  return (
    <div className="py-8 md:py-14" data-testid="checkout-identity-gate">
      <Container size="lg" className="space-y-8">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/60 pb-4">
          <Link
            href="/cart"
            className="inline-flex items-center gap-2 text-xs font-medium text-muted-foreground hover:text-foreground transition-colors"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            <span>Return to Shopping Bag</span>
          </Link>

          <div className="flex items-center gap-2 text-xs font-medium text-muted-foreground">
            <Lock className="h-3.5 w-3.5 text-primary shrink-0" />
            <span>Secure checkout and payment processing</span>
          </div>
        </div>

        <div className="mx-auto max-w-2xl text-center space-y-2">
          <p className="text-[11px] font-semibold uppercase tracking-[0.2em] text-muted-foreground">
            Veyora Atelier Checkout
          </p>
          <h1 className="font-heading text-2xl sm:text-3xl font-semibold tracking-tight text-foreground">
            Log in to complete your shopping
          </h1>
          <p className="text-sm text-muted-foreground">
            Sign in to continue with your saved details, or checkout as a guest.
          </p>
          <div className="inline-flex items-center gap-2 rounded-full border border-border bg-muted/30 px-4 py-1.5 text-xs text-muted-foreground mt-2">
            <ShoppingBag className="h-3.5 w-3.5 text-primary" />
            <span>
              {itemCount} {itemCount === 1 ? "item" : "items"} in your bag · ₹{subtotal.toFixed(2)}
            </span>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4 sm:gap-6">
          {/* 1. Returning Customer */}
          <div className="flex flex-col justify-between rounded-2xl border border-border bg-card p-6 shadow-xs space-y-5">
            <div className="space-y-3">
              <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-primary/10 text-primary">
                <LogIn className="h-5 w-5" />
              </div>
              <div className="space-y-1.5">
                <h2 className="text-base font-semibold text-foreground">Returning Customer</h2>
                <p className="text-xs leading-relaxed text-muted-foreground">
                  Access your saved addresses and manage your orders.
                </p>
              </div>
            </div>
            <Button
              asChild
              size="lg"
              className="w-full min-h-[44px] rounded-xl text-xs font-semibold"
            >
              <Link href="/login?redirect=%2Fcheckout" className="inline-flex items-center gap-2">
                <span>Log In &amp; Continue</span>
                <ArrowRight className="h-3.5 w-3.5" />
              </Link>
            </Button>
          </div>

          {/* 2. New Customer */}
          <div className="flex flex-col justify-between rounded-2xl border border-border bg-card p-6 shadow-xs space-y-5">
            <div className="space-y-3">
              <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-muted text-foreground">
                <UserPlus className="h-5 w-5" />
              </div>
              <div className="space-y-1.5">
                <h2 className="text-base font-semibold text-foreground">New Customer</h2>
                <p className="text-xs leading-relaxed text-muted-foreground">
                  Create an account to save your details and make future shopping easier.
                </p>
              </div>
            </div>
            <Button
              asChild
              variant="outline"
              size="lg"
              className="w-full min-h-[44px] rounded-xl text-xs font-semibold"
            >
              <Link
                href="/register?redirect=%2Fcheckout"
                className="inline-flex items-center gap-2"
              >
                <span>Create Account &amp; Continue</span>
                <ArrowRight className="h-3.5 w-3.5" />
              </Link>
            </Button>
          </div>

          {/* 3. Guest Checkout */}
          <div className="flex flex-col justify-between rounded-2xl border border-border bg-card p-6 shadow-xs space-y-5">
            <div className="space-y-3">
              <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-muted text-foreground">
                <UserCheck className="h-5 w-5" />
              </div>
              <div className="space-y-1.5">
                <h2 className="text-base font-semibold text-foreground">Guest Checkout</h2>
                <p className="text-xs leading-relaxed text-muted-foreground">
                  Prefer not to create an account? Continue securely as a guest.
                </p>
              </div>
            </div>
            <Button
              type="button"
              variant="secondary"
              size="lg"
              onClick={onContinueAsGuest}
              className="w-full min-h-[44px] rounded-xl text-xs font-semibold inline-flex items-center gap-2"
            >
              <span>Continue as Guest</span>
              <ArrowRight className="h-3.5 w-3.5" />
            </Button>
          </div>
        </div>
      </Container>
    </div>
  );
}

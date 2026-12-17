"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { verifyOtpSchema, VerifyOtpInput } from "@veyora/validators";
import { authApi } from "@/lib/api/auth-api";
import { useAuthStore } from "@/stores/auth-store";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { AuthCardShell } from "@/components/auth/auth-card-shell";
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from "@/components/ui/form";
import { notifyApiError, notifyApiSuccess, notifyWarning } from "@/lib/notifications";
import { ApiClientError } from "@/lib/api/api-client";
import { KeyRound, Loader, RefreshCw } from "lucide-react";
import { getSafeRedirectUrl } from "@veyora/utils";

function VerifyOtpForm() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const emailParam = searchParams.get("email") || "";
  const otpParam = searchParams.get("otp") || "";
  const rawRedirect = searchParams.get("redirect");
  const redirectPath = React.useMemo(() => {
    const safe = getSafeRedirectUrl(rawRedirect, "/");
    return safe === "/verify-otp" || safe === "/login" || safe === "/register" ? "/" : safe;
  }, [rawRedirect]);
  const { setAuth } = useAuthStore();
  const [isSubmitting, setIsSubmitting] = React.useState(false);
  const [isResending, setIsResending] = React.useState(false);
  const [resendCooldown, setResendCooldown] = React.useState(0);

  const form = useForm<VerifyOtpInput>({
    resolver: zodResolver(verifyOtpSchema),
    defaultValues: {
      email: emailParam,
      otp: otpParam,
      type: "EMAIL_VERIFICATION",
    },
  });

  React.useEffect(() => {
    if (emailParam) {
      form.setValue("email", emailParam);
    }
    if (otpParam) {
      form.setValue("otp", otpParam);
    }
  }, [emailParam, otpParam, form]);

  React.useEffect(() => {
    if (resendCooldown <= 0) return;
    const timer = setInterval(() => {
      setResendCooldown((prev) => (prev > 0 ? prev - 1 : 0));
    }, 1000);
    return () => clearInterval(timer);
  }, [resendCooldown]);

  async function onSubmit(values: VerifyOtpInput) {
    setIsSubmitting(true);
    try {
      const response = await authApi.verifyEmail(values);
      setAuth(response.user, response.accessToken);
      notifyApiSuccess(response);
      router.push(redirectPath);
    } catch (err) {
      if (err instanceof ApiClientError) {
        notifyApiError(err);
      } else {
        notifyApiError(err);
      }
    } finally {
      setIsSubmitting(false);
    }
  }

  async function handleResendOtp() {
    const email = form.getValues("email");
    if (!email) {
      notifyWarning("Please enter your email address to resend the code.");
      return;
    }

    setIsResending(true);
    try {
      const response = await authApi.resendOtp({ email, type: "EMAIL_VERIFICATION" });
      notifyApiSuccess(response);
      setResendCooldown(60);
    } catch (err) {
      if (err instanceof ApiClientError) {
        notifyApiError(err);
      } else {
        notifyApiError(err);
      }
    } finally {
      setIsResending(false);
    }
  }

  return (
    <AuthCardShell
      icon={<KeyRound className="h-6 w-6" />}
      title="Verify your email"
      description="Enter the 6-digit verification code sent to your email address"
      footer={
        <div>
          Need to change your account?{" "}
          <Link href="/login" className="font-semibold text-primary hover:underline">
            Back to Sign In
          </Link>
        </div>
      }
    >
      <Form {...form}>
        <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-4">
          <FormField
            control={form.control}
            name="email"
            render={({ field }) => (
              <FormItem>
                <FormLabel>Email Address</FormLabel>
                <FormControl>
                  <Input
                    placeholder="you@example.com"
                    type="email"
                    autoComplete="email"
                    disabled={isSubmitting || Boolean(emailParam)}
                    {...field}
                  />
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />

          <FormField
            control={form.control}
            name="otp"
            render={({ field }) => (
              <FormItem>
                <FormLabel>6-Digit Code</FormLabel>
                <FormControl>
                  <Input
                    placeholder="123456"
                    type="text"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    maxLength={6}
                    className="text-center tracking-widest text-lg font-mono"
                    disabled={isSubmitting}
                    {...field}
                    onChange={(e) => field.onChange(e.target.value.replace(/\D/g, "").slice(0, 6))}
                  />
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />

          <Button type="submit" className="w-full mt-2" disabled={isSubmitting}>
            {isSubmitting ? (
              <>
                <Loader className="h-4 w-4 animate-spin" />
                Verifying...
              </>
            ) : (
              "Verify & Sign in"
            )}
          </Button>
        </form>
      </Form>

      <div className="mt-4 flex items-center justify-center">
        <Button
          variant="ghost"
          size="sm"
          onClick={handleResendOtp}
          disabled={isResending || resendCooldown > 0}
          className="text-xs text-muted-foreground hover:text-foreground"
        >
          {isResending ? (
            <>
              <RefreshCw className="mr-1 h-3 w-3 animate-spin" />
              Sending code...
            </>
          ) : resendCooldown > 0 ? (
            `Resend code in ${resendCooldown}s`
          ) : (
            "Didn't receive code? Resend"
          )}
        </Button>
      </div>
    </AuthCardShell>
  );
}

export default function VerifyOtpPage() {
  return (
    <React.Suspense
      fallback={<div className="flex min-h-[50vh] items-center justify-center">Loading...</div>}
    >
      <VerifyOtpForm />
    </React.Suspense>
  );
}

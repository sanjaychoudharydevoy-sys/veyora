"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { loginSchema, LoginInput } from "@veyora/validators";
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
import { notifyApiError, notifyApiSuccess } from "@/lib/notifications";
import { ApiClientError } from "@/lib/api/api-client";
import { ShoppingBag, Loader, Eye, EyeOff } from "lucide-react";
import { getSafeRedirectUrl } from "@veyora/utils";

function LoginForm() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const rawRedirect = searchParams.get("redirect");
  const redirectPath = React.useMemo(() => {
    const safe = getSafeRedirectUrl(rawRedirect, "/");
    return safe === "/login" ? "/" : safe;
  }, [rawRedirect]);
  const { setAuth, isAuthenticated } = useAuthStore();
  const [isSubmitting, setIsSubmitting] = React.useState(false);
  const [showPassword, setShowPassword] = React.useState(false);

  React.useEffect(() => {
    if (isAuthenticated) {
      router.push(redirectPath);
    }
  }, [isAuthenticated, redirectPath, router]);

  const form = useForm<LoginInput>({
    resolver: zodResolver(loginSchema),
    defaultValues: {
      email: "",
      password: "",
    },
  });

  async function onSubmit(values: LoginInput) {
    setIsSubmitting(true);
    try {
      const response = await authApi.login(values);
      setAuth(response.user, response.accessToken);
      notifyApiSuccess(response);
      router.push(redirectPath);
    } catch (err) {
      if (err instanceof ApiClientError) {
        const isEmailNotVerified =
          err.code === "EMAIL_NOT_VERIFIED" ||
          err.details?.some((d) => d.code === "EMAIL_NOT_VERIFIED");

        if (isEmailNotVerified) {
          notifyApiError(err);
          const redirectQuery =
            redirectPath !== "/" ? `&redirect=${encodeURIComponent(redirectPath)}` : "";
          router.push(`/verify-otp?email=${encodeURIComponent(values.email)}${redirectQuery}`);
          return;
        }
        notifyApiError(err);
      } else {
        notifyApiError(err);
      }
    } finally {
      setIsSubmitting(false);
    }
  }

  return (
    <AuthCardShell
      icon={<ShoppingBag className="h-6 w-6" />}
      title="Sign in to Veyora"
      description="Enter your email and password to access your account"
      footer={
        <div>
          Don&apos;t have an account?{" "}
          <Link
            href={
              redirectPath !== "/"
                ? `/register?redirect=${encodeURIComponent(redirectPath)}`
                : "/register"
            }
            className="font-semibold text-primary hover:underline"
          >
            Create an account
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
                    disabled={isSubmitting}
                    {...field}
                  />
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />

          <FormField
            control={form.control}
            name="password"
            render={({ field }) => (
              <FormItem>
                <div className="flex items-center justify-between">
                  <FormLabel>Password</FormLabel>
                  <Link
                    href="/forgot-password"
                    className="text-xs font-medium text-primary hover:underline"
                  >
                    Forgot password?
                  </Link>
                </div>
                <FormControl>
                  <div className="relative">
                    <Input
                      placeholder="••••••••"
                      type={showPassword ? "text" : "password"}
                      autoComplete="current-password"
                      disabled={isSubmitting}
                      className="pr-11"
                      {...field}
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((prev) => !prev)}
                      disabled={isSubmitting}
                      className="absolute right-0 top-0 flex h-full w-11 items-center justify-center rounded-r-md text-muted-foreground transition-colors hover:text-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 cursor-pointer disabled:pointer-events-none"
                      aria-label={showPassword ? "Hide password" : "Show password"}
                    >
                      {showPassword ? (
                        <EyeOff className="h-4 w-4" aria-hidden="true" />
                      ) : (
                        <Eye className="h-4 w-4" aria-hidden="true" />
                      )}
                    </button>
                  </div>
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />

          <Button type="submit" className="w-full mt-2" disabled={isSubmitting}>
            {isSubmitting ? (
              <>
                <Loader strokeWidth={3} className="h-5 w-5 animate-spin" />
                Signing in...
              </>
            ) : redirectPath === "/checkout" || redirectPath.startsWith("/checkout?") ? (
              "Log In & Continue"
            ) : (
              "Sign in"
            )}
          </Button>
        </form>
      </Form>
    </AuthCardShell>
  );
}

export default function LoginPage() {
  return (
    <React.Suspense
      fallback={<div className="flex min-h-[50vh] items-center justify-center">Loading...</div>}
    >
      <LoginForm />
    </React.Suspense>
  );
}

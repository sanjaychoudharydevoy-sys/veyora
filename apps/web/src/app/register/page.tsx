"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { registerSchema, RegisterInput } from "@veyora/validators";
import { authApi } from "@/lib/api/auth-api";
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
import { UserPlus, Loader, Eye, EyeOff } from "lucide-react";
import { getSafeRedirectUrl } from "@veyora/utils";

function RegisterForm() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const rawRedirect = searchParams.get("redirect");
  const redirectPath = React.useMemo(() => {
    const safe = getSafeRedirectUrl(rawRedirect, "/");
    return safe === "/register" || safe === "/login" ? "/" : safe;
  }, [rawRedirect]);
  const [isSubmitting, setIsSubmitting] = React.useState(false);
  const [showPassword, setShowPassword] = React.useState(false);

  const form = useForm<RegisterInput>({
    resolver: zodResolver(registerSchema),
    defaultValues: {
      firstName: "",
      lastName: "",
      email: "",
      password: "",
    },
  });

  async function onSubmit(values: RegisterInput) {
    setIsSubmitting(true);
    try {
      const response = await authApi.register(values);
      notifyApiSuccess(response);
      const otpQuery = response.otp ? `&otp=${encodeURIComponent(response.otp)}` : "";
      const redirectQuery =
        redirectPath !== "/" ? `&redirect=${encodeURIComponent(redirectPath)}` : "";
      router.push(
        `/verify-otp?email=${encodeURIComponent(values.email)}${otpQuery}${redirectQuery}`
      );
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

  return (
    <AuthCardShell
      icon={<UserPlus className="h-6 w-6" />}
      title="Create your account"
      description="Join Veyora to enjoy personalized shopping and seamless checkout"
      footer={
        <div>
          Already have an account?{" "}
          <Link
            href={
              redirectPath !== "/"
                ? `/login?redirect=${encodeURIComponent(redirectPath)}`
                : "/login"
            }
            className="font-semibold text-primary hover:underline"
          >
            Sign in
          </Link>
        </div>
      }
    >
      <Form {...form}>
        <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <FormField
              control={form.control}
              name="firstName"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>First Name</FormLabel>
                  <FormControl>
                    <Input
                      placeholder="John"
                      autoComplete="given-name"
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
              name="lastName"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Last Name</FormLabel>
                  <FormControl>
                    <Input
                      placeholder="Doe"
                      autoComplete="family-name"
                      disabled={isSubmitting}
                      {...field}
                    />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
          </div>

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
                <FormLabel>Password</FormLabel>
                <FormControl>
                  <div className="relative">
                    <Input
                      placeholder="At least 8 chars, 1 uppercase, 1 symbol"
                      type={showPassword ? "text" : "password"}
                      autoComplete="new-password"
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
                <Loader className="h-4 w-4 animate-spin" />
                Creating account...
              </>
            ) : redirectPath === "/checkout" || redirectPath.startsWith("/checkout?") ? (
              "Create Account & Continue"
            ) : (
              "Create Account"
            )}
          </Button>
        </form>
      </Form>
    </AuthCardShell>
  );
}

export default function RegisterPage() {
  return (
    <React.Suspense
      fallback={<div className="flex min-h-[50vh] items-center justify-center">Loading...</div>}
    >
      <RegisterForm />
    </React.Suspense>
  );
}

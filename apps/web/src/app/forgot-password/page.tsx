"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { forgotPasswordSchema, ForgotPasswordInput } from "@veyora/validators";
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
import { Mail, Loader, ArrowLeft } from "lucide-react";

export default function ForgotPasswordPage() {
  const router = useRouter();
  const [isSubmitting, setIsSubmitting] = React.useState(false);

  const form = useForm<ForgotPasswordInput>({
    resolver: zodResolver(forgotPasswordSchema),
    defaultValues: {
      email: "",
    },
  });

  async function onSubmit(values: ForgotPasswordInput) {
    setIsSubmitting(true);
    try {
      const response = await authApi.forgotPassword(values);
      notifyApiSuccess(response);
      router.push(`/reset-password?email=${encodeURIComponent(values.email)}`);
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
      icon={<Mail className="h-6 w-6" />}
      title="Forgot Password"
      description="Enter your email address and we'll send you a 6-digit password reset code"
      footer={
        <Link
          href="/login"
          className="inline-flex items-center justify-center text-sm font-medium text-primary hover:underline gap-1"
        >
          <ArrowLeft className="h-4 w-4" />
          Back to Sign In
        </Link>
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

          <Button type="submit" className="w-full mt-2" disabled={isSubmitting}>
            {isSubmitting ? (
              <>
                <Loader className="mr-2 h-4 w-4 animate-spin" />
                Sending Reset Code...
              </>
            ) : (
              "Send Reset Code"
            )}
          </Button>
        </form>
      </Form>
    </AuthCardShell>
  );
}

"use client";

import React, { useState } from "react";
import Link from "next/link";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { ArrowLeft, MailCheck, Send } from "lucide-react";
import { toast } from "sonner";
import { z } from "zod";
import { ForgotPasswordFormSchema } from "@nodus/shared-types";
import { ConfigurationNotice } from "@/components/layout/configuration-notice";
import { Button } from "@/components/ui/button";
import { Input, Label } from "@/components/ui/form-controls";
import { GlassPanel } from "@/components/ui/glass-panel";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";
import { isSupabaseConfigured } from "@/lib/supabase/config";

type ForgotValues = z.infer<typeof ForgotPasswordFormSchema>;

export default function ForgotPasswordPage() {
  const configured = isSupabaseConfigured();
  const [sentEmail, setSentEmail] = useState<string | null>(null);
  const [authError, setAuthError] = useState<string | null>(null);

  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<ForgotValues>({
    resolver: zodResolver(ForgotPasswordFormSchema),
  });

  const onSubmit = async (values: ForgotValues) => {
    setAuthError(null);
    const supabase = getSupabaseBrowserClient();
    if (!supabase) {
      setAuthError("Authentication backend is not configured yet.");
      return;
    }

    const redirectTo =
      typeof window !== "undefined"
        ? `${window.location.origin}/auth/callback?next=/reset-password`
        : undefined;

    const { error } = await supabase.auth.resetPasswordForEmail(values.email, {
      redirectTo,
    });

    if (error) {
      setAuthError(error.message);
      toast.error(error.message);
      return;
    }

    setSentEmail(values.email);
    toast.success("Password reset instructions sent.");
  };

  return (
    <div className="space-y-4">
      {!configured && <ConfigurationNotice />}

      <GlassPanel variant="strong" className="p-6 sm:p-7">
        {sentEmail ? (
          <div className="text-center space-y-4 py-2">
            <div
              className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl"
              style={{
                background: "rgba(34, 197, 94, 0.14)",
                color: "var(--color-success)",
              }}
            >
              <MailCheck className="h-6 w-6" />
            </div>
            <h1 className="font-display text-xl font-bold">Check your inbox</h1>
            <p className="text-sm leading-relaxed" style={{ color: "var(--text-secondary)" }}>
              If an account exists for <strong style={{ color: "var(--text-primary)" }}>{sentEmail}</strong>,
              you&apos;ll receive a secure password reset link shortly.
            </p>
            <Link
              href="/login"
              className="glass-panel glass-interactive inline-flex h-10 items-center gap-2 rounded-xl px-5 text-sm font-medium"
            >
              <ArrowLeft className="h-4 w-4" />
              Back to sign in
            </Link>
          </div>
        ) : (
          <>
            <div className="mb-6">
              <h1 className="font-display text-2xl font-bold tracking-tight">Reset password</h1>
              <p className="mt-1 text-sm" style={{ color: "var(--text-secondary)" }}>
                Enter your email and we&apos;ll send a recovery link.
              </p>
            </div>

            <form onSubmit={handleSubmit(onSubmit)} className="space-y-4" noValidate>
              <div className="space-y-1.5">
                <Label htmlFor="forgot-email">Email address</Label>
                <Input
                  id="forgot-email"
                  type="email"
                  autoComplete="email"
                  placeholder="you@example.com"
                  hasError={Boolean(errors.email)}
                  {...register("email")}
                />
                {errors.email && (
                  <p className="text-xs text-red-400">{errors.email.message}</p>
                )}
              </div>

              {authError && (
                <div
                  role="alert"
                  className="rounded-xl border border-red-500/35 bg-red-500/10 px-3.5 py-2.5 text-xs text-red-300"
                >
                  {authError}
                </div>
              )}

              <Button type="submit" size="lg" className="w-full" loading={isSubmitting}>
                <Send className="h-4 w-4" />
                Send reset link
              </Button>
            </form>

            <div className="mt-6 text-center">
              <Link
                href="/login"
                className="inline-flex items-center gap-1.5 text-xs font-medium hover:underline"
                style={{ color: "var(--text-secondary)" }}
              >
                <ArrowLeft className="h-3.5 w-3.5" />
                Back to sign in
              </Link>
            </div>
          </>
        )}
      </GlassPanel>
    </div>
  );
}

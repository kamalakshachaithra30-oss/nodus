"use client";

import React, { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { Eye, EyeOff, UserPlus } from "lucide-react";
import { toast } from "sonner";
import { z } from "zod";
import { RegisterFormSchema } from "@nodus/shared-types";
import { ConfigurationNotice } from "@/components/layout/configuration-notice";
import { Button } from "@/components/ui/button";
import { Input, Label } from "@/components/ui/form-controls";
import { GlassPanel } from "@/components/ui/glass-panel";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";
import { isSupabaseConfigured } from "@/lib/supabase/config";

type RegisterValues = z.infer<typeof RegisterFormSchema>;

export default function RegisterPage() {
  const router = useRouter();
  const configured = isSupabaseConfigured();
  const [showPassword, setShowPassword] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<RegisterValues>({
    resolver: zodResolver(RegisterFormSchema),
    defaultValues: {
      displayName: "",
      username: "",
      email: "",
      password: "",
      confirmPassword: "",
    },
  });

  const onSubmit = async (values: RegisterValues) => {
    setAuthError(null);
    const supabase = getSupabaseBrowserClient();
    if (!supabase) {
      setAuthError(
        "Authentication backend is not configured yet. Add your Supabase environment variables to create real accounts."
      );
      return;
    }

    const emailRedirectTo =
      typeof window !== "undefined"
        ? `${window.location.origin}/auth/callback?next=/home`
        : undefined;

    const { data, error } = await supabase.auth.signUp({
      email: values.email,
      password: values.password,
      options: {
        emailRedirectTo,
        data: {
          username: values.username,
          display_name: values.displayName,
        },
      },
    });

    if (error) {
      setAuthError(error.message);
      toast.error(error.message);
      return;
    }

    if (data.session) {
      toast.success("Account created! Welcome to Nodus.");
      router.replace("/home");
    } else {
      toast.success("Check your email to verify your Nodus account.");
      router.replace(`/verify-email?email=${encodeURIComponent(values.email)}`);
    }
  };

  return (
    <div className="space-y-4">
      {!configured && <ConfigurationNotice />}

      <GlassPanel variant="strong" className="p-6 sm:p-7">
        <div className="mb-6">
          <h1 className="font-display text-2xl font-bold tracking-tight">Create your account</h1>
          <p className="mt-1 text-sm" style={{ color: "var(--text-secondary)" }}>
            Claim your unique Nodus identity across all transports.
          </p>
        </div>

        <form onSubmit={handleSubmit(onSubmit)} className="space-y-3.5" noValidate>
          <div className="grid gap-3.5 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="reg-display">Display name</Label>
              <Input
                id="reg-display"
                placeholder="Alex Rivera"
                hasError={Boolean(errors.displayName)}
                {...register("displayName")}
              />
              {errors.displayName && (
                <p className="text-xs text-red-400">{errors.displayName.message}</p>
              )}
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="reg-username">Username</Label>
              <Input
                id="reg-username"
                placeholder="alex_rivera"
                autoCapitalize="none"
                autoCorrect="off"
                hasError={Boolean(errors.username)}
                {...register("username")}
              />
              {errors.username && (
                <p className="text-xs text-red-400">{errors.username.message}</p>
              )}
            </div>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="reg-email">Email address</Label>
            <Input
              id="reg-email"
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

          <div className="space-y-1.5">
            <Label htmlFor="reg-password">Password</Label>
            <div className="relative">
              <Input
                id="reg-password"
                type={showPassword ? "text" : "password"}
                autoComplete="new-password"
                placeholder="At least 8 chars, A-Z, a-z, 0-9"
                className="pr-10"
                hasError={Boolean(errors.password)}
                {...register("password")}
              />
              <button
                type="button"
                onClick={() => setShowPassword((v) => !v)}
                aria-label={showPassword ? "Hide password" : "Show password"}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 cursor-pointer p-1"
                style={{ color: "var(--text-muted)" }}
              >
                {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>
            {errors.password && (
              <p className="text-xs text-red-400">{errors.password.message}</p>
            )}
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="reg-confirm">Confirm password</Label>
            <Input
              id="reg-confirm"
              type={showPassword ? "text" : "password"}
              autoComplete="new-password"
              placeholder="Repeat password"
              hasError={Boolean(errors.confirmPassword)}
              {...register("confirmPassword")}
            />
            {errors.confirmPassword && (
              <p className="text-xs text-red-400">{errors.confirmPassword.message}</p>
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

          <Button
            type="submit"
            size="lg"
            className="w-full mt-1"
            loading={isSubmitting}
          >
            <UserPlus className="h-4 w-4" />
            Create account
          </Button>
        </form>

        <p
          className="mt-6 text-center text-xs"
          style={{ color: "var(--text-secondary)" }}
        >
          Already have an account?{" "}
          <Link
            href="/login"
            className="font-semibold hover:underline"
            style={{ color: "var(--accent-400)" }}
          >
            Sign in
          </Link>
        </p>
      </GlassPanel>
    </div>
  );
}

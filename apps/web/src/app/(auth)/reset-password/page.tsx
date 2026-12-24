"use client";

import React, { useState } from "react";
import { useRouter } from "next/navigation";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { KeyRound } from "lucide-react";
import { toast } from "sonner";
import { z } from "zod";
import { ResetPasswordFormSchema } from "@nodus/shared-types";
import { Button } from "@/components/ui/button";
import { Input, Label } from "@/components/ui/form-controls";
import { GlassPanel } from "@/components/ui/glass-panel";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";

type ResetValues = z.infer<typeof ResetPasswordFormSchema>;

export default function ResetPasswordPage() {
  const router = useRouter();
  const [authError, setAuthError] = useState<string | null>(null);

  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<ResetValues>({
    resolver: zodResolver(ResetPasswordFormSchema),
  });

  const onSubmit = async (values: ResetValues) => {
    setAuthError(null);
    const supabase = getSupabaseBrowserClient();
    if (!supabase) {
      setAuthError("Authentication backend is not configured yet.");
      return;
    }

    const { error } = await supabase.auth.updateUser({
      password: values.password,
    });
    if (error) {
      setAuthError(error.message);
      toast.error(error.message);
      return;
    }

    toast.success("Password updated successfully.");
    router.replace("/home");
  };

  return (
    <GlassPanel variant="strong" className="p-6 sm:p-7">
      <div className="mb-6">
        <h1 className="font-display text-2xl font-bold tracking-tight">Choose new password</h1>
        <p className="mt-1 text-sm" style={{ color: "var(--text-secondary)" }}>
          Use at least 8 characters with upper, lower, and numeric characters.
        </p>
      </div>

      <form onSubmit={handleSubmit(onSubmit)} className="space-y-4" noValidate>
        <div className="space-y-1.5">
          <Label htmlFor="reset-password">New password</Label>
          <Input
            id="reset-password"
            type="password"
            autoComplete="new-password"
            hasError={Boolean(errors.password)}
            {...register("password")}
          />
          {errors.password && (
            <p className="text-xs text-red-400">{errors.password.message}</p>
          )}
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="reset-confirm">Confirm new password</Label>
          <Input
            id="reset-confirm"
            type="password"
            autoComplete="new-password"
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

        <Button type="submit" size="lg" className="w-full" loading={isSubmitting}>
          <KeyRound className="h-4 w-4" />
          Update password
        </Button>
      </form>
    </GlassPanel>
  );
}

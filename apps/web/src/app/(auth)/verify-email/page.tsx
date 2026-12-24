"use client";

import React, { useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { ArrowLeft, Mail, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { GlassPanel } from "@/components/ui/glass-panel";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";

function VerifyEmailContent() {
  const searchParams = useSearchParams();
  const email = searchParams.get("email") ?? "";
  const [resending, setResending] = useState(false);

  const handleResend = async () => {
    if (!email) {
      toast.error("Return to registration or sign in to resend verification.");
      return;
    }
    const supabase = getSupabaseBrowserClient();
    if (!supabase) {
      toast.error("Authentication backend is not configured yet.");
      return;
    }
    setResending(true);
    const { error } = await supabase.auth.resend({
      type: "signup",
      email,
      options: {
        emailRedirectTo: `${window.location.origin}/auth/callback?next=/home`,
      },
    });
    setResending(false);

    if (error) {
      toast.error(error.message);
      return;
    }
    toast.success("Verification email resent.");
  };

  return (
    <GlassPanel variant="strong" className="p-6 sm:p-8 text-center space-y-5">
      <div
        className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl border border-[var(--glass-border-strong)]"
        style={{
          background: "color-mix(in srgb, var(--accent-500) 14%, transparent)",
          color: "var(--accent-400)",
        }}
      >
        <Mail className="h-7 w-7" />
      </div>

      <div className="space-y-2">
        <h1 className="font-display text-2xl font-bold">Verify your email</h1>
        <p className="text-sm leading-relaxed" style={{ color: "var(--text-secondary)" }}>
          We sent a verification link to{" "}
          <strong style={{ color: "var(--text-primary)" }}>
            {email || "your email address"}
          </strong>
          . Open the link to activate your Nodus account.
        </p>
      </div>

      <div className="flex flex-col gap-2.5 pt-1">
        <Button
          variant="glass"
          loading={resending}
          onClick={handleResend}
          className="w-full"
        >
          <RefreshCw className="h-4 w-4" />
          Resend verification email
        </Button>

        <Link
          href="/login"
          className="inline-flex h-10 items-center justify-center gap-1.5 text-xs font-medium hover:underline"
          style={{ color: "var(--text-secondary)" }}
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          Return to sign in
        </Link>
      </div>
    </GlassPanel>
  );
}

export default function VerifyEmailPage() {
  return (
    <React.Suspense fallback={<GlassPanel className="h-72 animate-pulse" />}>
      <VerifyEmailContent />
    </React.Suspense>
  );
}

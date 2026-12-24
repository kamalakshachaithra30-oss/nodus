import React from "react";
import { AlertTriangle } from "lucide-react";
import { GlassPanel } from "@/components/ui/glass-panel";

export function ConfigurationNotice({
  title = "Backend Authentication Not Configured",
  description = "Copy .env.example to apps/web/.env.local and apps/api/.env with your Supabase project URL, anon key, JWT secret, and PostgreSQL DATABASE_URL to activate real accounts and persistence.",
}: {
  title?: string;
  description?: string;
}) {
  return (
    <GlassPanel
      className="p-4 sm:p-5 border"
      style={{
        borderColor: "rgba(245, 158, 11, 0.35)",
        background: "color-mix(in srgb, rgba(245, 158, 11, 0.08) 100%, var(--glass-surface))",
      }}
    >
      <div className="flex items-start gap-3">
        <div
          className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl"
          style={{
            background: "rgba(245, 158, 11, 0.16)",
            color: "var(--color-warning)",
          }}
        >
          <AlertTriangle className="h-4 w-4" />
        </div>
        <div className="min-w-0 flex-1">
          <h3 className="text-sm font-semibold" style={{ color: "var(--text-primary)" }}>
            {title}
          </h3>
          <p
            className="mt-1 text-xs leading-relaxed"
            style={{ color: "var(--text-secondary)" }}
          >
            {description}
          </p>
        </div>
      </div>
    </GlassPanel>
  );
}

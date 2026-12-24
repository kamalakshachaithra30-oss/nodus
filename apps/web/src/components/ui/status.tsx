import React from "react";
import { Cloud, Radio, Wifi, WifiOff } from "lucide-react";
import { cn } from "@/lib/utils";

export type PillMode = "cloud" | "nearby" | "mesh" | "offline";

const MODE_CONFIG: Record<
  PillMode,
  { label: string; color: string; Icon: React.ComponentType<{ className?: string }> }
> = {
  cloud: { label: "Cloud", color: "var(--tx-cloud)", Icon: Cloud },
  nearby: { label: "Nearby P2P", color: "var(--tx-nearby)", Icon: Wifi },
  mesh: { label: "Mesh Relay", color: "var(--tx-mesh)", Icon: Radio },
  offline: { label: "Offline Queue", color: "var(--tx-offline)", Icon: WifiOff },
};

export function TransportPill({
  mode,
  label,
  className,
}: {
  mode: PillMode;
  label?: string;
  className?: string;
}) {
  const { label: defaultLabel, color, Icon } = MODE_CONFIG[mode];
  return (
    <span
      style={{
        borderColor: `color-mix(in srgb, ${color} 40%, transparent)`,
        backgroundColor: `color-mix(in srgb, ${color} 12%, transparent)`,
        color,
      }}
      className={cn(
        "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-semibold tracking-wide whitespace-nowrap",
        className
      )}
    >
      <Icon className="h-3 w-3 shrink-0" />
      <span>{label ?? defaultLabel}</span>
    </span>
  );
}

export function Skeleton({ className }: { className?: string }) {
  return (
    <div
      className={cn(
        "animate-pulse rounded-xl bg-[var(--glass-surface-hover)]",
        className
      )}
    />
  );
}

export function EmptyState({
  icon,
  title,
  description,
  action,
  badge,
  className,
}: {
  icon: React.ReactNode;
  title: string;
  description: string;
  action?: React.ReactNode;
  badge?: string;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "flex flex-col items-center justify-center text-center px-6 py-12",
        className
      )}
    >
      <div
        className="mb-4 flex h-14 w-14 items-center justify-center rounded-2xl border border-[var(--glass-border-strong)]"
        style={{ background: "var(--glass-surface-hover)", color: "var(--accent-400)" }}
      >
        {icon}
      </div>
      {badge && (
        <span
          className="mb-2 inline-flex items-center rounded-full border px-2.5 py-0.5 text-[10px] font-semibold uppercase tracking-wider"
          style={{
            borderColor: "color-mix(in srgb, var(--accent-500) 40%, transparent)",
            background: "color-mix(in srgb, var(--accent-500) 12%, transparent)",
            color: "var(--accent-400)",
          }}
        >
          {badge}
        </span>
      )}
      <h3
        className="font-display text-base font-semibold"
        style={{ color: "var(--text-primary)" }}
      >
        {title}
      </h3>
      <p
        className="mt-1.5 max-w-sm text-sm leading-relaxed"
        style={{ color: "var(--text-secondary)" }}
      >
        {description}
      </p>
      {action && <div className="mt-5">{action}</div>}
    </div>
  );
}

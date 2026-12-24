import React from "react";
import { cn, getInitials } from "@/lib/utils";

interface AvatarProps {
  name?: string | null;
  src?: string | null;
  size?: "sm" | "md" | "lg" | "xl";
  presence?: "online" | "away" | "offline";
  className?: string;
}

const SIZE_MAP = {
  sm: "h-8 w-8 text-xs",
  md: "h-10 w-10 text-sm",
  lg: "h-14 w-14 text-lg",
  xl: "h-20 w-20 text-2xl",
};

const DOT_COLOR = {
  online: "var(--color-success)",
  away: "var(--color-warning)",
  offline: "var(--tx-offline)",
};

export function Avatar({
  name,
  src,
  size = "md",
  presence,
  className,
}: AvatarProps) {
  return (
    <div className={cn("relative inline-flex shrink-0", className)}>
      {src ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={src}
          alt={name ?? "User avatar"}
          className={cn(
            SIZE_MAP[size],
            "rounded-full object-cover border border-[var(--glass-border-strong)]"
          )}
        />
      ) : (
        <div
          aria-label={name ?? "User avatar"}
          className={cn(
            SIZE_MAP[size],
            "accent-gradient flex items-center justify-center rounded-full font-display font-bold text-white border border-white/20 shadow-sm"
          )}
        >
          {getInitials(name)}
        </div>
      )}
      {presence && (
        <span
          aria-label={`Status: ${presence}`}
          style={{ backgroundColor: DOT_COLOR[presence] }}
          className={cn(
            "absolute bottom-0 right-0 rounded-full ring-2 ring-[var(--bg-canvas)]",
            size === "sm" ? "h-2.5 w-2.5" : "h-3 w-3"
          )}
        />
      )}
    </div>
  );
}

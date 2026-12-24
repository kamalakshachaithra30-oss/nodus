import React from "react";
import { cn } from "@/lib/utils";

interface NodusMarkProps {
  className?: string;
  size?: number;
}

export function NodusMark({ className, size = 32 }: NodusMarkProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 128 128"
      fill="none"
      aria-hidden="true"
      className={cn("shrink-0", className)}
    >
      <defs>
        <linearGradient id="nodus-bg" x1="0" y1="0" x2="128" y2="128" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#0E1733" />
          <stop offset="100%" stopColor="#050814" />
        </linearGradient>
        <linearGradient id="nodus-arc" x1="20" y1="20" x2="108" y2="108" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="var(--accent-500, #3B82F6)" />
          <stop offset="55%" stopColor="#8B5CF6" />
          <stop offset="100%" stopColor="var(--accent-companion, #06B6D4)" />
        </linearGradient>
        <radialGradient id="nodus-core" cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor="#E0F7FF" />
          <stop offset="65%" stopColor="#38BDF8" />
          <stop offset="100%" stopColor="#3B82F6" stopOpacity="0" />
        </radialGradient>
      </defs>
      <rect width="128" height="128" rx="30" fill="url(#nodus-bg)" />
      <rect
        x="2"
        y="2"
        width="124"
        height="124"
        rx="28"
        stroke="rgba(148,179,255,0.24)"
        strokeWidth="2.5"
      />
      <path
        d="M36 90V44C36 35.2 46.8 31 52.8 37.5L75.2 62.5L92 43.8"
        stroke="url(#nodus-arc)"
        strokeWidth="11"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M92 38V84C92 92.8 81.2 97 75.2 90.5L52.8 65.5L36 84.2"
        stroke="url(#nodus-arc)"
        strokeWidth="11"
        strokeLinecap="round"
        strokeLinejoin="round"
        opacity="0.72"
      />
      <circle cx="64" cy="64" r="14" fill="url(#nodus-core)" />
      <circle cx="64" cy="64" r="5.5" fill="#F8FAFC" />
    </svg>
  );
}

interface NodusLogoProps {
  className?: string;
  size?: number;
  showWordmark?: boolean;
  subtitle?: string;
}

export function NodusLogo({
  className,
  size = 32,
  showWordmark = true,
  subtitle,
}: NodusLogoProps) {
  return (
    <span className={cn("inline-flex items-center gap-2.5 select-none", className)}>
      <NodusMark size={size} />
      {showWordmark && (
        <span className="flex flex-col leading-none">
          <span
            className="font-display text-lg font-extrabold tracking-tight"
            style={{ color: "var(--text-primary)" }}
          >
            nodus
          </span>
          {subtitle && (
            <span
              className="mt-0.5 text-[10px] font-medium uppercase tracking-wider"
              style={{ color: "var(--text-muted)" }}
            >
              {subtitle}
            </span>
          )}
        </span>
      )}
    </span>
  );
}

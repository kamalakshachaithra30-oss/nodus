"use client";

import React from "react";
import { Loader2 } from "lucide-react";
import { cn } from "@/lib/utils";

export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: "primary" | "glass" | "ghost" | "danger";
  size?: "sm" | "md" | "lg" | "icon";
  loading?: boolean;
}

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  (
    {
      className,
      variant = "primary",
      size = "md",
      loading = false,
      disabled,
      children,
      type = "button",
      ...props
    },
    ref
  ) => {
    const isDisabled = disabled || loading;

    const variantStyles: Record<NonNullable<ButtonProps["variant"]>, React.CSSProperties> = {
      primary: {
        background: "linear-gradient(135deg, var(--accent-500), var(--accent-600))",
        color: "#ffffff",
        border: "1px solid color-mix(in srgb, var(--accent-400) 45%, transparent)",
        boxShadow: "0 8px 24px -8px color-mix(in srgb, var(--accent-500) 60%, transparent)",
      },
      glass: {
        background: "var(--glass-surface)",
        color: "var(--text-primary)",
        border: "1px solid var(--glass-border)",
        boxShadow: "var(--shadow-glass-sm)",
      },
      ghost: {
        background: "transparent",
        color: "var(--text-secondary)",
        border: "1px solid transparent",
      },
      danger: {
        background: "rgba(239, 68, 68, 0.14)",
        color: "#fca5a5",
        border: "1px solid rgba(239, 68, 68, 0.35)",
      },
    };

    const sizeClasses: Record<NonNullable<ButtonProps["size"]>, string> = {
      sm: "h-9 px-3.5 text-xs rounded-xl gap-1.5",
      md: "h-10.5 px-4 text-sm rounded-xl gap-2",
      lg: "h-12 px-6 text-sm rounded-2xl gap-2",
      icon: "h-10 w-10 rounded-xl p-0",
    };

    return (
      <button
        ref={ref}
        type={type}
        disabled={isDisabled}
        style={variantStyles[variant]}
        className={cn(
          "inline-flex items-center justify-center font-medium select-none cursor-pointer transition-all duration-150",
          "hover:brightness-110 active:scale-[0.98]",
          "disabled:opacity-45 disabled:cursor-not-allowed disabled:hover:brightness-100 disabled:active:scale-100",
          sizeClasses[size],
          className
        )}
        {...props}
      >
        {loading && <Loader2 className="h-4 w-4 animate-spin shrink-0" />}
        {children}
      </button>
    );
  }
);
Button.displayName = "Button";

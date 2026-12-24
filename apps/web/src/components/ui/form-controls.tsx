"use client";

import React from "react";
import { cn } from "@/lib/utils";

export function Label({
  className,
  ...props
}: React.LabelHTMLAttributes<HTMLLabelElement>) {
  return (
    <label
      className={cn("block text-xs font-medium tracking-wide", className)}
      style={{ color: "var(--text-secondary)" }}
      {...props}
    />
  );
}

export interface InputProps
  extends React.InputHTMLAttributes<HTMLInputElement> {
  hasError?: boolean;
}

export const Input = React.forwardRef<HTMLInputElement, InputProps>(
  ({ className, hasError, style, ...props }, ref) => {
    return (
      <input
        ref={ref}
        style={{
          background: "var(--input-bg)",
          color: "var(--text-primary)",
          borderColor: hasError ? "var(--color-danger)" : "var(--glass-border)",
          ...style,
        }}
        className={cn(
          "h-11 w-full rounded-xl border px-3.5 text-sm outline-none transition-colors",
          "placeholder:text-[var(--text-muted)] focus:border-[var(--accent-500)]",
          "disabled:opacity-50 disabled:cursor-not-allowed",
          className
        )}
        {...props}
      />
    );
  }
);
Input.displayName = "Input";

export interface TextareaProps
  extends React.TextareaHTMLAttributes<HTMLTextAreaElement> {
  hasError?: boolean;
}

export const Textarea = React.forwardRef<HTMLTextAreaElement, TextareaProps>(
  ({ className, hasError, style, ...props }, ref) => {
    return (
      <textarea
        ref={ref}
        style={{
          background: "var(--input-bg)",
          color: "var(--text-primary)",
          borderColor: hasError ? "var(--color-danger)" : "var(--glass-border)",
          ...style,
        }}
        className={cn(
          "w-full rounded-xl border px-3.5 py-2.5 text-sm outline-none transition-colors resize-y min-h-[88px]",
          "placeholder:text-[var(--text-muted)] focus:border-[var(--accent-500)]",
          "disabled:opacity-50 disabled:cursor-not-allowed",
          className
        )}
        {...props}
      />
    );
  }
);
Textarea.displayName = "Textarea";

interface SwitchProps {
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  disabled?: boolean;
  id?: string;
  label?: string;
}

export function Switch({
  checked,
  onCheckedChange,
  disabled,
  id,
  label,
}: SwitchProps) {
  return (
    <button
      id={id}
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onCheckedChange(!checked)}
      style={{
        background: checked ? "var(--accent-500)" : "var(--glass-border-strong)",
      }}
      className={cn(
        "relative inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full p-0.5 transition-colors duration-200",
        "disabled:cursor-not-allowed disabled:opacity-50"
      )}
    >
      <span
        className={cn(
          "pointer-events-none inline-block h-5 w-5 rounded-full bg-white shadow-sm transition-transform duration-200",
          checked ? "translate-x-5" : "translate-x-0"
        )}
      />
    </button>
  );
}

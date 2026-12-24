import React from "react";
import { cn } from "@/lib/utils";

interface GlassPanelProps extends React.HTMLAttributes<HTMLDivElement> {
  variant?: "default" | "strong";
  interactive?: boolean;
}

export function GlassPanel({
  className,
  variant = "default",
  interactive = false,
  ...props
}: GlassPanelProps) {
  return (
    <div
      className={cn(
        variant === "strong" ? "glass-panel-strong" : "glass-panel",
        interactive && "glass-interactive",
        "rounded-2xl",
        className
      )}
      {...props}
    />
  );
}

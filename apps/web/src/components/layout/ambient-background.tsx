import React from "react";

export function AmbientBackground() {
  return (
    <div
      aria-hidden="true"
      className="pointer-events-none fixed inset-0 -z-10 overflow-hidden"
    >
      <div
        className="animate-orb-a absolute -top-32 -left-24 h-[440px] w-[440px] rounded-full blur-[110px]"
        style={{ background: "var(--orb-1)" }}
      />
      <div
        className="animate-orb-b absolute top-[28%] -right-28 h-[480px] w-[480px] rounded-full blur-[120px]"
        style={{ background: "var(--orb-2)" }}
      />
      <div
        className="animate-orb-a absolute -bottom-36 left-[30%] h-[420px] w-[420px] rounded-full blur-[120px]"
        style={{ background: "var(--orb-3)" }}
      />
      {/* Subtle architectural grid sheen */}
      <div
        className="absolute inset-0 opacity-[0.035]"
        style={{
          backgroundImage:
            "linear-gradient(to right, currentColor 1px, transparent 1px), linear-gradient(to bottom, currentColor 1px, transparent 1px)",
          backgroundSize: "56px 56px",
        }}
      />
    </div>
  );
}

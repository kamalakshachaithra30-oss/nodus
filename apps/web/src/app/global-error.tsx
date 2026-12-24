"use client";

import React from "react";

export default function GlobalError({
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <html lang="en" data-theme="dark">
      <body className="flex min-h-screen items-center justify-center bg-[#050814] p-6 text-[#f1f5ff]">
        <div className="max-w-md rounded-2xl border border-white/15 bg-white/5 p-6 text-center backdrop-blur-xl">
          <h1 className="text-xl font-bold">Nodus encountered a critical error</h1>
          <p className="mt-2 text-sm text-slate-300">
            Please reload the application to continue safely.
          </p>
          <button
            type="button"
            onClick={reset}
            className="mt-5 rounded-xl bg-blue-600 px-5 py-2.5 text-sm font-medium text-white hover:bg-blue-500"
          >
            Reload
          </button>
        </div>
      </body>
    </html>
  );
}

import type { ApiResponse } from "@nodus/shared-types";
import { getOrCreateDeviceId } from "./device";
import { API_URL } from "./supabase/config";

export class ApiClientError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly details?: Array<{ field?: string; message: string }>
  ) {
    super(message);
    this.name = "ApiClientError";
  }
}

export interface RequestOptions extends Omit<RequestInit, "body"> {
  token?: string | null;
  body?: unknown;
  timeoutMs?: number;
}

export async function apiRequest<T>(
  path: string,
  options: RequestOptions = {}
): Promise<T> {
  const { token, body, headers, timeoutMs = 20_000, signal, ...rest } = options;
  const url = `${API_URL}${path.startsWith("/") ? path : `/${path}`}`;

  const reqHeaders = new Headers(headers);
  if (body !== undefined) {
    reqHeaders.set("Content-Type", "application/json");
  }
  if (token) {
    reqHeaders.set("Authorization", `Bearer ${token}`);
  }
  if (typeof window !== "undefined") {
    reqHeaders.set("X-Device-Id", getOrCreateDeviceId());
  }

  const controller = new AbortController();
  let timedOut = false;
  const timer =
    timeoutMs > 0
      ? setTimeout(() => {
          timedOut = true;
          controller.abort();
        }, timeoutMs)
      : null;

  const onExternalAbort = () => controller.abort();
  if (signal) {
    if (signal.aborted) {
      controller.abort();
    } else {
      signal.addEventListener("abort", onExternalAbort, { once: true });
    }
  }

  let res: Response;
  try {
    res = await fetch(url, {
      ...rest,
      headers: reqHeaders,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: controller.signal,
    });
  } catch {
    throw new ApiClientError(
      0,
      "SERVICE_UNAVAILABLE",
      timedOut
        ? "Request timed out. Your server may be waking up — please retry."
        : "Cannot reach Nodus API server. Check your internet connection."
    );
  } finally {
    if (timer) clearTimeout(timer);
    if (signal) signal.removeEventListener("abort", onExternalAbort);
  }

  const json = (await res.json().catch(() => null)) as ApiResponse<T> | null;
  if (!json) {
    throw new ApiClientError(res.status, "INTERNAL_ERROR", "Invalid response from server.");
  }

  if (!json.ok) {
    throw new ApiClientError(
      res.status,
      json.error.code,
      json.error.message,
      json.error.details
    );
  }

  return json.data;
}

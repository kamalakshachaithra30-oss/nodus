import type { ApiResponse } from "@nodus/shared-types";
import { MOBILE_CONFIG } from "./config";

export class MobileApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string
  ) {
    super(message);
    this.name = "MobileApiError";
  }
}

export interface MobileApiOptions {
  method?: "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
  token?: string | null;
  deviceId?: string | null;
  body?: unknown;
  timeoutMs?: number;
}

export async function mobileApiRequest<T>(
  path: string,
  options: MobileApiOptions = {}
): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? 15_000);
  const headers: Record<string, string> = {
    Accept: "application/json",
  };
  if (options.token) headers.Authorization = `Bearer ${options.token}`;
  if (options.deviceId) headers["X-Device-Id"] = options.deviceId;
  if (options.body !== undefined) headers["Content-Type"] = "application/json";

  let res: Response;
  try {
    res = await fetch(`${MOBILE_CONFIG.apiUrl}${path}`, {
      method: options.method ?? "GET",
      headers,
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
      signal: controller.signal,
    });
  } catch (err) {
    const aborted =
      (err instanceof Error && err.name === "AbortError") ||
      controller.signal.aborted;
    throw new MobileApiError(
      0,
      aborted ? "TIMEOUT" : "NETWORK_ERROR",
      aborted
        ? "Request timed out. The server may be waking up — your message is safely queued."
        : "Cannot reach Nodus server. Check your internet connection."
    );
  } finally {
    clearTimeout(timer);
  }

  let json: ApiResponse<T> | null = null;
  try {
    json = (await res.json()) as ApiResponse<T>;
  } catch {
    throw new MobileApiError(res.status, "INTERNAL_ERROR", "Invalid server response.");
  }
  if (!res.ok || !json.ok) {
    const errObj = !json.ok ? json.error : { code: "INTERNAL_ERROR", message: "Request failed." };
    throw new MobileApiError(res.status, errObj.code, errObj.message);
  }
  return json.data;
}

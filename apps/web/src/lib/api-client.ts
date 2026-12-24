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
}

export async function apiRequest<T>(
  path: string,
  options: RequestOptions = {}
): Promise<T> {
  const { token, body, headers, ...rest } = options;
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

  let res: Response;
  try {
    res = await fetch(url, {
      ...rest,
      headers: reqHeaders,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new ApiClientError(
      0,
      "SERVICE_UNAVAILABLE",
      "Cannot reach Nodus API server. Check that apps/api is running."
    );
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

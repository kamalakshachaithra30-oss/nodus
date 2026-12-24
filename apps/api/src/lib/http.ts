import type { Response } from "express";
import type { ApiErrorCode, ApiErrorDetail } from "@nodus/shared-types";

export function sendSuccess<T>(
  res: Response,
  data: T,
  status: number = 200,
  extraMeta?: { cursor?: string | null; hasMore?: boolean }
) {
  return res.status(status).json({
    ok: true,
    data,
    meta: {
      requestId: res.locals.requestId ?? "unknown",
      ...extraMeta,
    },
  });
}

export function sendError(
  res: Response,
  status: number,
  code: ApiErrorCode,
  message: string,
  details?: ApiErrorDetail[]
) {
  return res.status(status).json({
    ok: false,
    error: {
      code,
      message,
      ...(details && details.length > 0 ? { details } : {}),
      requestId: res.locals.requestId ?? "unknown",
    },
  });
}

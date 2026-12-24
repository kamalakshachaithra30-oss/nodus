import type { NextFunction, Request, Response } from "express";
import type { Logger } from "../config/logger.js";
import { AppError } from "../lib/errors.js";
import { sendError } from "../lib/http.js";

export function notFoundHandler(_req: Request, _res: Response, next: NextFunction) {
  next(new AppError(404, "NOT_FOUND", "Endpoint not found."));
}

export function createErrorHandler(logger: Logger) {
  return (err: unknown, req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof AppError) {
      if (err.status >= 500) {
        logger.error({ err, path: req.path, requestId: res.locals.requestId }, err.message);
      }
      sendError(res, err.status, err.code, err.message, err.details);
      return;
    }

    if (
      typeof err === "object" &&
      err !== null &&
      "type" in err &&
      (err as { type?: string }).type === "entity.parse.failed"
    ) {
      sendError(res, 400, "VALIDATION_ERROR", "Malformed JSON request body.");
      return;
    }

    logger.error(
      { err, path: req.path, method: req.method, requestId: res.locals.requestId },
      "Unhandled API error"
    );
    sendError(res, 500, "INTERNAL_ERROR", "An unexpected internal error occurred.");
  };
}

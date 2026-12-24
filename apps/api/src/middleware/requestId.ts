import { randomUUID } from "node:crypto";
import type { NextFunction, Request, Response } from "express";

export function requestIdMiddleware(
  req: Request,
  res: Response,
  next: NextFunction
) {
  const incoming = req.header("x-request-id");
  const requestId =
    incoming && incoming.length <= 100 && /^[a-zA-Z0-9_-]+$/.test(incoming)
      ? incoming
      : `req_${randomUUID()}`;
  res.locals.requestId = requestId;
  res.setHeader("X-Request-Id", requestId);
  next();
}

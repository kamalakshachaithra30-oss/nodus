import type { NextFunction, Request, Response } from "express";
import { createRemoteJWKSet, decodeProtectedHeader, jwtVerify } from "jose";
import type { PlatformRole } from "@nodus/shared-types";
import type { AppEnv } from "../config/env.js";
import { AppError } from "../lib/errors.js";

export interface AuthContext {
  userId: string;
  email?: string;
  sessionId?: string;
  deviceId?: string;
  role: PlatformRole;
}

declare global {
  namespace Express {
    interface Request {
      auth?: AuthContext;
    }
  }
}

export interface TokenVerifier {
  verify(token: string): Promise<Omit<AuthContext, "deviceId">>;
}

export function createSupabaseTokenVerifier(env: AppEnv): TokenVerifier {
  const jwks = env.SUPABASE_URL
    ? createRemoteJWKSet(
        new URL(`${env.SUPABASE_URL.replace(/\/$/, "")}/auth/v1/.well-known/jwks.json`)
      )
    : null;
  const symmetricKey = env.SUPABASE_JWT_SECRET
    ? new TextEncoder().encode(env.SUPABASE_JWT_SECRET)
    : null;

  return {
    async verify(token: string) {
      if (!symmetricKey && !jwks) {
        throw new AppError(
          503,
          "AUTH_NOT_CONFIGURED",
          "Authentication verification is not configured on this server."
        );
      }

      try {
        // Choose verification method from the token's declared algorithm so both
        // modern Supabase ES256/RS256 JWKS tokens and legacy HS256 tokens work.
        const header = decodeProtectedHeader(token);
        const alg = typeof header.alg === "string" ? header.alg : "";
        const isSymmetric = alg.startsWith("HS");

        let result;
        if (isSymmetric && symmetricKey) {
          result = await jwtVerify(token, symmetricKey, { algorithms: [alg] });
        } else if (!isSymmetric && jwks) {
          result = await jwtVerify(token, jwks, {
            algorithms: ["ES256", "RS256", "EdDSA"],
          });
        } else if (jwks) {
          result = await jwtVerify(token, jwks);
        } else if (symmetricKey) {
          result = await jwtVerify(token, symmetricKey);
        } else {
          throw new AppError(401, "UNAUTHORIZED", "No matching JWT verifier configured.");
        }

        const payload = result.payload;
        const userId = typeof payload.sub === "string" ? payload.sub : null;
        if (!userId) {
          throw new AppError(401, "UNAUTHORIZED", "Invalid authentication token subject.");
        }

        const rawRole =
          typeof payload.app_metadata === "object" &&
          payload.app_metadata !== null &&
          "nodus_role" in payload.app_metadata
            ? (payload.app_metadata as { nodus_role?: string }).nodus_role
            : undefined;
        const role: PlatformRole =
          rawRole === "admin" || rawRole === "moderator" ? rawRole : "user";

        return {
          userId,
          email: typeof payload.email === "string" ? payload.email : undefined,
          sessionId: typeof payload.session_id === "string" ? payload.session_id : undefined,
          role,
        };
      } catch (err) {
        if (err instanceof AppError) throw err;
        throw new AppError(401, "UNAUTHORIZED", "Invalid or expired authentication token.");
      }
    },
  };
}

export function createAuthenticateMiddleware(
  verifier: TokenVerifier,
  isSessionRevoked?: (authSessionId: string) => Promise<boolean>
) {
  return async (req: Request, _res: Response, next: NextFunction) => {
    try {
      const header = req.header("authorization");
      if (!header || !header.startsWith("Bearer ")) {
        throw new AppError(401, "UNAUTHORIZED", "Authentication required.");
      }
      const token = header.slice("Bearer ".length).trim();
      if (!token) {
        throw new AppError(401, "UNAUTHORIZED", "Authentication token is empty.");
      }

      const verified = await verifier.verify(token);

      if (verified.sessionId && isSessionRevoked) {
        const revoked = await isSessionRevoked(verified.sessionId);
        if (revoked) {
          throw new AppError(
            401,
            "UNAUTHORIZED",
            "This session has been revoked. Please sign in again."
          );
        }
      }

      const deviceHeader = req.header("x-device-id");
      const deviceId =
        deviceHeader &&
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(deviceHeader)
          ? deviceHeader
          : undefined;

      req.auth = { ...verified, deviceId };
      next();
    } catch (err) {
      next(err);
    }
  };
}

export function requireRole(...allowed: PlatformRole[]) {
  return (req: Request, _res: Response, next: NextFunction) => {
    if (!req.auth) {
      next(new AppError(401, "UNAUTHORIZED", "Authentication required."));
      return;
    }
    if (!allowed.includes(req.auth.role)) {
      next(new AppError(403, "FORBIDDEN", "Insufficient permissions."));
      return;
    }
    next();
  };
}

import pino from "pino";

export function createLogger(level: string = "info") {
  return pino({
    level,
    redact: {
      paths: [
        "req.headers.authorization",
        "req.headers.cookie",
        "*.password",
        "*.token",
        "*.accessToken",
        "*.refreshToken",
        "*.secret",
      ],
      censor: "[REDACTED]",
    },
    base: { service: "nodus-api" },
  });
}

export type Logger = ReturnType<typeof createLogger>;

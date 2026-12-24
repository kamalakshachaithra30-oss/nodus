FROM node:22-alpine AS builder
WORKDIR /app
RUN corepack enable
COPY pnpm-workspace.yaml package.json ./
COPY packages/config/package.json packages/config/
COPY packages/shared-types/package.json packages/shared-types/
COPY packages/protocol/package.json packages/protocol/
COPY packages/mesh-core/package.json packages/mesh-core/
COPY packages/native-nearby/package.json packages/native-nearby/
COPY apps/api/package.json apps/api/
RUN pnpm install --filter @nodus/api... --frozen-lockfile=false
COPY packages/ packages/
COPY apps/api/ apps/api/
RUN pnpm --filter @nodus/shared-types --filter @nodus/protocol --filter @nodus/api build

FROM node:22-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production
RUN addgroup -S nodus && adduser -S nodus -G nodus
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/packages ./packages
COPY --from=builder /app/apps/api/dist ./apps/api/dist
COPY --from=builder /app/apps/api/package.json ./apps/api/package.json
COPY --from=builder /app/apps/api/node_modules ./apps/api/node_modules
USER nodus
EXPOSE 4000
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s CMD wget -qO- http://localhost:4000/api/v1/health/live || exit 1
CMD ["node", "apps/api/dist/server.js"]

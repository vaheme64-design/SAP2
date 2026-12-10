# =========================================================================
# ENG-7: Multi-Stage Production Dockerfile for KPIMS (Non-Root + HEALTHCHECK)
# =========================================================================

# Stage 1: Builder
FROM node:22-alpine AS builder
WORKDIR /app

RUN apk add --no-cache openssl libc6-compat

COPY package*.json ./
COPY prisma ./prisma/
RUN npm ci

COPY . .
RUN npm run build \
  && cp -a node_modules/.prisma /tmp/.prisma-generated \
  && npm prune --omit=dev \
  && rm -rf node_modules/.prisma \
  && mv /tmp/.prisma-generated node_modules/.prisma \
  && rm -f node_modules/.prisma/client/*.d.ts

# Stage 2: Minimal Non-Root Runtime
FROM node:22-alpine AS runner
WORKDIR /app

RUN apk add --no-cache openssl libc6-compat curl \
  && addgroup -S -g 1001 kpims \
  && adduser -S -u 1001 -G kpims kpims

ENV NODE_ENV=production
ENV HOST=0.0.0.0
ENV PORT=3000

COPY --from=builder --chown=kpims:kpims /app/package*.json ./
COPY --from=builder --chown=kpims:kpims /app/node_modules ./node_modules
COPY --from=builder --chown=kpims:kpims /app/prisma ./prisma
COPY --from=builder --chown=kpims:kpims /app/dist ./dist
COPY --from=builder --chown=kpims:kpims /app/server.js ./server.js
COPY --from=builder --chown=kpims:kpims /app/public ./public

RUN mkdir -p /app/data && chown -R kpims:kpims /app/data

USER kpims

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD curl -fsS http://127.0.0.1:${PORT}/healthz || exit 1

CMD ["node", "server.js", "--host", "0.0.0.0", "--port", "3000"]

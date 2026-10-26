# syntax=docker/dockerfile:1
# Build context: repository root.  docker build -f apps/api/Dockerfile .
FROM node:22-bookworm-slim AS base
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH CI=true
RUN corepack enable
WORKDIR /repo

FROM base AS build
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY packages/shared/package.json packages/shared/
RUN --mount=type=cache,id=pnpm,target=/pnpm/store pnpm install --frozen-lockfile
COPY packages/shared packages/shared
COPY apps/api apps/api
RUN pnpm --filter @askbox/api build \
 && pnpm --filter @askbox/api deploy --prod --legacy /out \
 && rm -rf /out/src /out/test

FROM node:22-bookworm-slim AS runtime
ENV NODE_ENV=production PORT=4000 MIGRATIONS_DIR=/app/drizzle
WORKDIR /app
COPY --from=build --chown=node:node /out /app
USER node
EXPOSE 4000
HEALTHCHECK --interval=15s --timeout=3s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+process.env.PORT+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
# Apply migrations, then start. Both are idempotent and safe on every restart.
# SEED_ON_BOOT=true also runs the (idempotent) seed first — for hosts with no shell access.
CMD ["sh", "-c", "node dist/migrate.js && if [ \"$SEED_ON_BOOT\" = true ]; then node dist/seed.js; fi && exec node dist/index.js"]

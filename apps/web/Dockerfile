# syntax=docker/dockerfile:1
# Build context: repository root.  docker build -f apps/web/Dockerfile .
FROM node:22-bookworm-slim AS build
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH CI=true
RUN corepack enable
WORKDIR /repo
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY packages/shared/package.json packages/shared/
RUN --mount=type=cache,id=pnpm,target=/pnpm/store pnpm install --frozen-lockfile
COPY packages/shared packages/shared
COPY apps/web apps/web
RUN pnpm --filter @askbox/web build && pnpm --filter @askbox/web check:bundle
# Pre-compress so Nginx can serve .br/.gz files without spending CPU per request.
RUN cd apps/web/dist && find . -type f \( -name '*.js' -o -name '*.css' -o -name '*.html' -o -name '*.svg' -o -name '*.json' \) \
    -exec sh -c 'gzip -9 -k "$1"' _ {} \; \
 && node -e "const z=require('zlib'),fs=require('fs'),p=require('path');(function w(d){for(const f of fs.readdirSync(d)){const q=p.join(d,f);if(fs.statSync(q).isDirectory())w(q);else if(/\.(js|css|html|svg|json)$/.test(f))fs.writeFileSync(q+'.br',z.brotliCompressSync(fs.readFileSync(q),{params:{[z.constants.BROTLI_PARAM_QUALITY]:11}}))}})('.')"

# Alpine's own nginx package ships the brotli module (the official nginx image doesn't).
FROM alpine:3.20
RUN apk add --no-cache nginx nginx-mod-http-brotli \
 && mkdir -p /run/nginx /var/www/askbox \
 && ln -sf /dev/stdout /var/log/nginx/access.log && ln -sf /dev/stderr /var/log/nginx/error.log
COPY apps/web/nginx.conf /etc/nginx/nginx.conf
COPY --from=build /repo/apps/web/dist /var/www/askbox
EXPOSE 80
HEALTHCHECK --interval=15s --timeout=3s CMD wget -q -O /dev/null http://127.0.0.1/healthz || exit 1
CMD ["nginx", "-g", "daemon off;"]

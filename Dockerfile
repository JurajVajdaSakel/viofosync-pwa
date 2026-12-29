# syntax=docker/dockerfile:1.7

# ---- Stage 1: Build TypeScript monorepo (@viofosync/shared, api, web) ----
FROM node:24-bookworm AS builder
WORKDIR /app

RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ \
    && rm -rf /var/lib/apt/lists/*

COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/shared/package.json packages/shared/tsconfig.json ./packages/shared/
COPY apps/api/package.json apps/api/tsconfig.json ./apps/api/
COPY apps/web/package.json apps/web/tsconfig.json apps/web/tsconfig.app.json apps/web/angular.json apps/web/.postcssrc.json apps/web/ngsw-config.json ./apps/web/

RUN npm ci

COPY packages/shared ./packages/shared
COPY apps/api ./apps/api
COPY apps/web ./apps/web

RUN npm run build \
    && mv apps/web/dist/web/browser /prod-web-browser \
    && rm -rf apps/web \
    && npm prune --omit=dev \
    && node -e "const Db = require('./node_modules/better-sqlite3'); const d = new Db(':memory:'); d.close();"

# ---- Stage 2: Runtime image (Node 24 + jellyfin-ffmpeg7 QSV/VAAPI) ----
FROM node:24-bookworm-slim AS runtime
LABEL maintainer="ViofoSync"

ARG TARGETARCH

RUN set -eux; \
    arch="${TARGETARCH:-$(dpkg --print-architecture)}"; \
    apt-get update; \
    apt-get install -y --no-install-recommends \
        bash ca-certificates gnupg gosu tzdata curl; \
    install -d /etc/apt/keyrings; \
    curl -fsSL "https://repo.jellyfin.org/jellyfin_team.gpg.key" | gpg --dearmor -o /etc/apt/keyrings/jellyfin.gpg; \
    echo "deb [signed-by=/etc/apt/keyrings/jellyfin.gpg] https://repo.jellyfin.org/debian bookworm main" \
        > /etc/apt/sources.list.d/jellyfin.list; \
    apt-get update; \
    apt-get install -y --no-install-recommends jellyfin-ffmpeg7; \
    case "$arch" in \
        amd64) apt-get install -y --no-install-recommends vainfo ;; \
    esac; \
    ln -sf /usr/lib/jellyfin-ffmpeg/ffmpeg /usr/local/bin/ffmpeg; \
    ln -sf /usr/lib/jellyfin-ffmpeg/ffprobe /usr/local/bin/ffprobe; \
    apt-get purge -y curl gnupg; \
    apt-get autoremove -y; \
    rm -rf /var/lib/apt/lists/*; \
    useradd -UMr dashcam

WORKDIR /app

COPY LICENSE /
COPY setuid.sh /setuid.sh
COPY entrypoint.sh /entrypoint.sh

# Copy pruned runtime workspace (API + shared + compiled better-sqlite3) and built Angular PWA
COPY --from=builder --chown=dashcam /app/package.json /app/package.json
COPY --from=builder --chown=dashcam /app/node_modules /app/node_modules
COPY --from=builder --chown=dashcam /app/packages/shared/package.json /app/packages/shared/package.json
COPY --from=builder --chown=dashcam /app/packages/shared/dist /app/packages/shared/dist
COPY --from=builder --chown=dashcam /app/apps/api/package.json /app/apps/api/package.json
COPY --from=builder --chown=dashcam /app/apps/api/dist /app/apps/api/dist
COPY --from=builder --chown=dashcam /prod-web-browser /app/apps/web/dist/web/browser

ENV PUID="" \
    PGID="" \
    CONFIG_DIR="/config" \
    RECORDINGS="/recordings" \
    WEB_DIST_DIR="/app/apps/web/dist/web/browser"

ARG VERSION=3.0.0-alpha.1
ARG REVISION=""
ENV VIOFOSYNC_VERSION="$VERSION" \
    VIOFOSYNC_REVISION="$REVISION"

EXPOSE 8080

RUN sed -i 's/\r$//' /entrypoint.sh /setuid.sh \
    && chmod +x /entrypoint.sh /setuid.sh

ENTRYPOINT ["/entrypoint.sh"]

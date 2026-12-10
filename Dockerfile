FROM rust:bookworm AS rust-build

WORKDIR /native

COPY native/ ./
# Crate downloads and git checkouts are the only network traffic in this stage;
# both caches live outside the layer so a source change never re-downloads them.
RUN --mount=type=cache,target=/usr/local/cargo/registry,sharing=locked \
    --mount=type=cache,target=/usr/local/cargo/git,sharing=locked \
    cargo build --release --locked

FROM node:24-bookworm-slim AS build

WORKDIR /app

RUN apt-get update && apt-get install -y --no-install-recommends \
    python3 \
    make \
    g++ \
    pkg-config \
    && rm -rf /var/lib/apt/lists/*

COPY package.json package-lock.json* ./

ENV SHARP_IGNORE_GLOBAL_LIBVIPS=1
# Every release bumps the version in package.json, which invalidates the COPY
# above and with it this layer: npm ci runs again on each deploy. The cache
# mount keeps npm's tarball cache outside the image, so a re-run is served from
# disk instead of re-downloading 600+ packages (~527s on a slow link, ~12s
# warm). The mount is not committed to the image, only /app/node_modules is.
RUN --mount=type=cache,target=/root/.npm,sharing=locked \
    npm ci --prefer-offline --no-audit --no-fund

# Compile once in the build stage so the runner ships JavaScript, not tsx.
# The prune afterwards drops the compiler and test tooling from the runtime layer.
COPY tsconfig.json ./
COPY src/ ./src/
# npm run build regenerates the command manifest first, and that script lives in
# scripts/; without it the image build fails before tsc ever runs.
COPY scripts/ ./scripts/
RUN npm run build && npm prune --omit=dev

# Runtime payload, assembled from the build outputs and the repository assets.
# Keeping it in its own stage lets both images copy the same files without
# shipping src/ or the dev dependencies.
FROM node:24-bookworm-slim AS app

WORKDIR /app

COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY tsconfig.json ./
COPY package.json ./
COPY panel/ ./panel/
COPY data/ ./data/
COPY --from=rust-build /native/target/release/orbit-sticker ./bin/orbit-sticker
COPY --from=rust-build /native/target/release/orbit-tts ./bin/orbit-tts
COPY data/assets/ ./static/assets/
# A named volume can be mounted over /app/data on existing deployments, hiding
# the catalog copied above. Keep a copy outside it so it always loads.
COPY data/americas.json ./static/americas.json

RUN mkdir -p orbitsession data/temp logs

# Shared operating system layer. The office/PDF stack is deliberately absent:
# only document commands use it, so `core` ships this layer as-is and `runner`
# adds the optional stack on top.
FROM node:24-bookworm-slim AS system

LABEL org.opencontainers.image.title="OrbitBot IA"
LABEL org.opencontainers.image.authors="Carlos Garcia"
LABEL org.opencontainers.image.licenses="MIT"

WORKDIR /app

RUN --mount=type=cache,target=/var/cache/apt,sharing=locked \
    --mount=type=cache,target=/var/lib/apt/lists,sharing=locked \
    apt-get update \
    && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
    ca-certificates \
    ffmpeg \
    webp \
    python3 \
    python3-pip \
    libcairo2 \
    libpango1.0-0 \
    libgif7 \
    libjpeg62-turbo \
    librsvg2-2 \
    libpng16-16 \
    libvips42 \
    libglib2.0-0 \
    fonts-noto \
    fonts-noto-color-emoji \
    tzdata \
    curl \
    && rm -rf /var/lib/apt/lists/*

# yt-dlp via pip with curl-cffi extra: TikTok requires browser TLS
# impersonation and the standalone release binary ships without it
RUN --mount=type=cache,target=/root/.cache/pip,sharing=locked \
    pip3 install --timeout 120 --retries 10 --break-system-packages \
    "yt-dlp[default,curl-cffi]"

# TikTok rejects non-browser TLS fingerprints (403). TikTokGuard already passes
# its own cookie jar per call, so no global --cookies here: one shared jar made
# every site (YouTube, Facebook…) write cookies into TikTok's file.
RUN printf -- '--impersonate chrome\n--extractor-retries 3\n' > /etc/yt-dlp.conf

ENV TZ=America/Mexico_City

RUN groupadd --system --gid 1001 orbit \
    && useradd --system --uid 1001 --gid orbit --create-home orbit \
    && mkdir -p /home/orbit/.cache/fontconfig /var/cache/fontconfig \
    && chown -R orbit:orbit /home/orbit/.cache \
    && chmod 777 /var/cache/fontconfig \
    && fc-cache -f

# Build arguments for environment customization
ARG USE_REDIS=false
ARG REDIS_HOST=orbit-redis
ARG REDIS_PORT=6379

ENV NODE_ENV=production \
    AUTH_MODE=qr \
    ORBIT_RUNTIME=dist \
    FONTCONFIG_CACHE=/home/orbit/.cache/fontconfig \
    DOCKER_MODE=true \
    USE_REDIS=${USE_REDIS} \
    REDIS_HOST=${REDIS_HOST} \
    REDIS_PORT=${REDIS_PORT} \
    PATH="/app/node_modules/.bin:${PATH}" \
    STICKER_SIDECAR_PATH=/app/bin/orbit-sticker \
    TTS_ENGINE=rust \
    TTS_SIDECAR_PATH=/app/bin/orbit-tts

ENV ASSETS_DIR=/app/data/assets

HEALTHCHECK --interval=30s --timeout=10s --start-period=60s --retries=3 \
    CMD curl -f http://localhost:3000/api/health || exit 1

CMD ["node", "dist/orbit.js", "qr"]

# Lean image: no LibreOffice, no Poppler, no PyMuPDF. Document conversion
# commands fail here; messaging, media, stickers, TTS and the panel work the
# same. Build it with `docker build --target core`.
FROM system AS core

COPY --from=app /app /app

RUN chown -R orbit:orbit /app

USER orbit

# Default image, and what docker-compose builds: core plus the office/PDF stack.
# Installing the extras before copying the app keeps source changes from
# invalidating a ~1 GB layer of LibreOffice packages.
FROM system AS runner

RUN --mount=type=cache,target=/var/cache/apt,sharing=locked \
    --mount=type=cache,target=/var/lib/apt/lists,sharing=locked \
    apt-get update \
    && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
    libreoffice-writer \
    libreoffice-impress \
    poppler-utils \
    && rm -rf /var/lib/apt/lists/*

RUN --mount=type=cache,target=/root/.cache/pip,sharing=locked \
    pip3 install --timeout 120 --retries 10 \
    pymupdf --break-system-packages

COPY --from=app /app /app

RUN chown -R orbit:orbit /app

USER orbit

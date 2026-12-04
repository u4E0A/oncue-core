# syntax=docker/dockerfile:1

# ---- Stage 1: Build Frontend SPA ----
FROM --platform=$BUILDPLATFORM node:22-slim AS web-builder

WORKDIR /src/web

COPY core/clients/web/package.json core/clients/web/package-lock.json ./
RUN npm ci --no-audit --no-fund

COPY core/clients/web/ ./
RUN npm run build


# ---- Stage 2: Runtime API + Static Web Assets ----
FROM python:3.12-slim AS runtime

LABEL org.opencontainers.image.title="OnCue" \
      org.opencontainers.image.description="Self-hosted task coordination and deterministic team scheduling server" \
      org.opencontainers.image.url="https://github.com/u4E0A/oncue-core" \
      org.opencontainers.image.source="https://github.com/u4E0A/oncue-core" \
      org.opencontainers.image.documentation="https://github.com/u4E0A/oncue-core/blob/main/docs/guides/deployment.md" \
      org.opencontainers.image.licenses="Apache-2.0"

ARG ONCUE_EXTRAS=all

WORKDIR /app

COPY core/backend /tmp/backend
RUN pip install --no-cache-dir --upgrade pip \
    && pip install --no-cache-dir "/tmp/backend[${ONCUE_EXTRAS}]" \
    && rm -rf /tmp/backend /root/.cache/pip

COPY --from=web-builder /src/web/dist /app/web-dist

RUN groupadd --gid 1000 oncue \
    && useradd --uid 1000 --gid 1000 --home-dir /data --shell /usr/sbin/nologin oncue \
    && mkdir -p /data \
    && chown -R oncue:oncue /app /data

USER oncue

ENV PYTHONUNBUFFERED=1 \
    ONCUE_HOST=0.0.0.0 \
    ONCUE_PORT=8000 \
    ONCUE_DATA_DIR=/data \
    ONCUE_STATIC_DIST_DIR=/app/web-dist \
    ONCUE_QUOTA_ENFORCEMENT_ENABLED=false

EXPOSE 8000
VOLUME ["/data"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
    CMD python -c "import os, urllib.request; urllib.request.urlopen(f'http://127.0.0.1:{os.environ.get(\"ONCUE_PORT\", \"8000\")}/healthz', timeout=3)" || exit 1

CMD ["oncue", "serve", "--host", "0.0.0.0", "--port", "8000"]

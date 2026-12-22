# Bundles the public gateway, the app, the export renderer and the web app.
# The final image needs only workerd and a writable local volume at /data.
FROM oven/bun:1.4.4-slim AS bun
FROM node:26.13.1-bookworm-slim AS build
COPY --from=bun /usr/local/bin/bun /usr/local/bin/bun
WORKDIR /app
COPY package.json bun.lock tsconfig*.json ./
COPY patches patches
COPY packages packages
COPY scripts/build-worker.mjs scripts/
# The platform-specific workerd binary is a pinned dependency in bun.lock.
# Keep the install out of the image layer as well as the runtime.
RUN bun install --frozen-lockfile --ignore-scripts \
    && bun run build:app \
    && node -e 'require("node:fs").copyFileSync(require("workerd").default, "/workerd")' \
    && rm -rf node_modules packages/*/node_modules /root/.bun/install/cache

FROM debian:bookworm-slim
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY --from=build --chmod=755 /workerd /usr/local/bin/workerd
COPY --from=build /app/dist dist
COPY --from=build /app/packages/web/dist packages/web/dist
COPY docker/workerd/config.capnp docker/workerd/
COPY --chmod=755 docker/workerd/entrypoint.sh /usr/local/bin/start-sugabots
COPY --chmod=755 docker/workerd/healthcheck.sh /usr/local/bin/check-sugabots
RUN install -d -m 700 -o 65532 -g 65532 /data /data/state /data/files

ARG SUGABOTS_VERSION
ARG SUGABOTS_COMMIT
ENV NODE_ENV=production PORT=3000 \
    SUGABOTS_VERSION=$SUGABOTS_VERSION SUGABOTS_COMMIT=$SUGABOTS_COMMIT
USER 65532:65532
VOLUME /data
EXPOSE 3000
HEALTHCHECK --interval=5m --start-period=30s --start-interval=2s --timeout=10s CMD ["check-sugabots"]
ENTRYPOINT ["start-sugabots"]

# Opt-in, Linux x86-64 only. Keep the normal image and installation independent.
FROM oven/bun:1.4.4-slim AS bun
FROM node:26.13.1-bookworm-slim AS tools
WORKDIR /app/docker/workerd
COPY docker/workerd/package*.json ./
RUN npm ci --ignore-scripts --no-fund --no-audit

FROM node:26.13.1-bookworm-slim AS server
WORKDIR /app
COPY package.json bun.lock tsconfig*.json ./
COPY patches patches
COPY packages packages
RUN --mount=type=bind,from=bun,source=/usr/local/bin/bun,target=/usr/local/bin/bun \
    bun install --frozen-lockfile --production --ignore-scripts --filter @sugabots/server

FROM server AS bundle
COPY --from=tools /app/docker/workerd docker/workerd
COPY docker/workerd docker/workerd
RUN node docker/workerd/build.mjs

FROM node:26.13.1-bookworm-slim AS workerd
WORKDIR /app
COPY --from=tools /app/docker/workerd/node_modules/@cloudflare/workerd-linux-64/bin/workerd /usr/local/bin/workerd
COPY --from=bundle /app/docker/workerd/dist ./
COPY packages/core/drizzle packages/core/drizzle
COPY docker/workerd/signals.sql docker/workerd/
RUN mkdir -p /data/workerd && chown node:node /data/workerd \
    && node -p 'require("node:tls").rootCertificates.join("\n")' > /app/ca.pem
ENV EMAIL_TRANSACTIONAL_FROM="Sugabots <no-reply@example.invalid>" NODE_ENV=production PORT=3000 SSL_CERT_FILE=/app/ca.pem
USER node
EXPOSE 3000
CMD ["node", "docker/workerd/serve.mjs"]

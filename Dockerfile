# syntax=docker/dockerfile:1
# Two images from one file:
#   docker build --target relay -t nomad-relay .
#   docker build --target web --build-arg NEXT_PUBLIC_RELAY_URL=wss://relay.example.com -t nomad-web .
# docker-compose.yml builds and runs both.

ARG NODE_IMAGE=node:22-alpine

FROM ${NODE_IMAGE} AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/sync/package.json packages/sync/
COPY server/package.json server/
RUN npm ci --ignore-scripts
COPY . .
# The relay address is baked into the app (and its Content-Security-Policy) at build time.
ARG NEXT_PUBLIC_RELAY_URL
ENV BUILD_STANDALONE=1 NEXT_TELEMETRY_DISABLED=1
RUN npx next build

FROM ${NODE_IMAGE} AS web
WORKDIR /app
# HOSTNAME is what the standalone server binds to; Docker sets it to the container id otherwise.
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 PORT=3000 HOSTNAME=0.0.0.0
COPY --from=build --chown=node:node /app/.next/standalone ./
COPY --from=build --chown=node:node /app/.next/static ./.next/static
COPY --from=build --chown=node:node /app/public ./public
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s CMD wget -qO /dev/null http://127.0.0.1:3000/ || exit 1
CMD ["node", "server.js"]

FROM ${NODE_IMAGE} AS relay
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/sync/package.json packages/sync/
COPY server/package.json server/
RUN npm ci --omit=dev --ignore-scripts --workspace @nomad/server && npm cache clean --force
# The relay runs its TypeScript directly and shares two dependency-free files with the app.
COPY server/src server/src
COPY packages/sync/src/room.ts packages/sync/src/token.ts packages/sync/src/
RUN mkdir /data && chown node:node /data
ENV NODE_ENV=production PORT=1234 DATA_DIR=/data
VOLUME /data
USER node
EXPOSE 1234
HEALTHCHECK --interval=30s --timeout=5s CMD wget -qO /dev/null http://127.0.0.1:1234/ || exit 1
CMD ["node", "server/src/index.ts"]

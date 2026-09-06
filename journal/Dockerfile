# Build the client and run the server on the same Bun image.
#
# The client is a build-time artefact: vite emits static files into
# client/dist and Hono serves them. There is no node_modules in the final
# image for the browser half.

FROM oven/bun:1.3-alpine AS build
WORKDIR /app

# Manifests first, so a source edit does not re-resolve the dependency tree.
COPY package.json bun.lock ./
COPY shared/package.json ./shared/
COPY server/package.json ./server/
COPY client/package.json ./client/
RUN bun install --frozen-lockfile

COPY . .
RUN bun run --cwd client build

FROM oven/bun:1.3-alpine AS run
WORKDIR /app
ENV NODE_ENV=production

COPY package.json bun.lock ./
COPY shared/package.json ./shared/
COPY server/package.json ./server/
# client/package.json is copied even though the browser half is already built:
# the root manifest declares it as a workspace, and bun refuses to resolve a
# workspace list with a member missing. Only the manifest, never its deps —
# --filter keeps react and vite out of the runtime image.
COPY client/package.json ./client/
RUN bun install --frozen-lockfile --production --filter server --filter shared

COPY shared ./shared
COPY server ./server
COPY --from=build /app/client/dist ./client/dist

EXPOSE 3000
# Migrations before the server binds, so the first request never meets a
# half-built schema. Drizzle records what it has applied, so this is a no-op on
# every boot after the first.
CMD ["sh", "-c", "bun server/src/migrate.ts && bun server/src/index.ts"]

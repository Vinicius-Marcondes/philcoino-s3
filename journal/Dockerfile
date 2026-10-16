# Build the client and run the server on the same Bun image.
#
# The client is a build-time artefact: vite emits static files into
# client/dist and Hono serves them. There is no node_modules in the final
# image for the browser half.

# The version. `pc journal build` passes the real string. Project Hub does not:
# it builds from the revision the deploy hook names and passes no build args,
# so every hub image reported "unknown" — 0.6.0 included, found by asking the
# live /api/health after the deploy. With none passed, the build stage reads it
# from the checkout's package.json instead. That is honest for the hub because
# the workflow deploys only `journal-v*` tags, and `./pc release` makes the tag
# on the commit that sets that very number.
ARG JOURNAL_VERSION=

FROM oven/bun:1.3-alpine AS build
WORKDIR /app

# Manifests first, so a source edit does not re-resolve the dependency tree.
COPY package.json bun.lock ./
COPY shared/package.json ./shared/
COPY server/package.json ./server/
COPY client/package.json ./client/
RUN bun install --frozen-lockfile

COPY . .
# Resolved once, written to /app/VERSION for the run stage, and baked into the
# bundle by client/vite.config.ts — the browser half cannot read a file at
# runtime, so this is its only chance to learn its own version.
ARG JOURNAL_VERSION
RUN v="${JOURNAL_VERSION:-$(bun -e 'console.log(require("./package.json").version)')}" \
 && printf '%s' "$v" > /app/VERSION \
 && JOURNAL_VERSION="$v" bun run --cwd client build

FROM oven/bun:1.3-alpine AS run
WORKDIR /app
ENV NODE_ENV=production

# The server reads /app/VERSION at startup (server/src/version.ts), so the
# server and the bundle report the one string the build stage resolved. The
# label carries only an explicitly passed version; it cannot read a file.
ARG JOURNAL_VERSION
LABEL org.opencontainers.image.version=$JOURNAL_VERSION
LABEL org.opencontainers.image.title="philcoino-journal"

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
COPY --from=build /app/VERSION ./VERSION

EXPOSE 3000
# Migrations before the server binds, so the first request never meets a
# half-built schema. Drizzle records what it has applied, so this is a no-op on
# every boot after the first.
CMD ["sh", "-c", "bun server/src/migrate.ts && bun server/src/index.ts"]

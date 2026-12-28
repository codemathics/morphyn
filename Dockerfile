# morphyn production image.
#
# Playwright's official image so Chromium matches the npm package (lockfile
# is 1.62.1; package.json says ^1.49.1). ffmpeg encodes the captured frames.
# One process serves the API and the built SPA, including /render, so the
# exporter loads the film on the same origin it talks to.
#
# Do not copy .env into the image. Set these on the host:
#   FIGMA_CLIENT_ID
#   FIGMA_CLIENT_SECRET
#   PUBLIC_ORIGIN          e.g. https://codemathics.design  (scheme and host only)
#   SESSION_SECRET         openssl rand -base64 48
#
# To serve from a subpath, build with --build-arg MORPH_BASE=/morphyn. The image
# remembers it, so the server and the bundle always agree.
#
# Figma callback must be exactly ${PUBLIC_ORIGIN}${MORPH_BASE}/api/auth/figma/callback
# The Figma app must be published before strangers can sign in.
#
# Optional: MORPH_SERVER_HOST (defaults to 0.0.0.0 here), PORT / MORPH_SERVER_PORT,
# MORPH_RENDER_ORIGIN (defaults to http://127.0.0.1:$PORT when serving static),
# FIGMA_OAUTH_SCOPES, MORPH_EXPORT_TIMEOUT_MS, MORPH_EXPORT_MAX_ACTIVE,
# MORPH_EXPORT_STORE (a mounted bucket for finished files),
# CLARITY_PROJECT_ID (microsoft clarity, landing and /studio only).

FROM mcr.microsoft.com/playwright:v1.62.1-jammy

RUN apt-get update \
  && apt-get install -y --no-install-recommends ffmpeg \
  && rm -rf /var/lib/apt/lists/*

RUN corepack enable && corepack prepare pnpm@9.15.9 --activate

WORKDIR /app

COPY package.json pnpm-lock.yaml ./

# Browsers ship in the base image. Re-downloading them would mismatch the tag.
ENV PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1

RUN pnpm install --frozen-lockfile

COPY . .

ARG MORPH_BASE=/
ENV MORPH_BASE=$MORPH_BASE

RUN pnpm build \
  && mkdir -p exports \
  && chown -R pwuser:pwuser /app

USER pwuser

ENV NODE_ENV=production
ENV MORPH_SERVE_STATIC=1
ENV MORPH_SERVER_HOST=0.0.0.0
# pnpm 11+ asks to purge node_modules when it thinks the store drifted.
# that prompt has no tty on a server and kills the process. CI skips it.
# start via the local tsx binary so corepack cannot download a newer pnpm.
ENV CI=true

EXPOSE 5310

CMD ["./node_modules/.bin/tsx", "server/index.ts"]

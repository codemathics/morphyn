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
#   PUBLIC_ORIGIN          e.g. https://your-app.fly.dev  (no trailing slash)
#   SESSION_SECRET         openssl rand -base64 48
#
# Figma callback must be exactly ${PUBLIC_ORIGIN}/api/auth/figma/callback
# The Figma app must be published before strangers can sign in.
#
# Optional: MORPH_SERVER_HOST (defaults to 0.0.0.0 here), PORT / MORPH_SERVER_PORT,
# MORPH_RENDER_ORIGIN (defaults to http://127.0.0.1:$PORT when serving static),
# FIGMA_OAUTH_SCOPES, MORPH_EXPORT_TIMEOUT_MS, MORPH_EXPORT_MAX_ACTIVE.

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

RUN pnpm build \
  && rm -rf node_modules/agentation \
  && mkdir -p exports \
  && chown -R pwuser:pwuser /app

# agentation is a local design-annotation aid. it is a devDependency and is
# tree-shaken from the SPA, but it must not remain in a deployed image even
# as unused node_modules: the exporter screenshots /render, and a toolbar
# package does not belong on a public host.

USER pwuser

ENV NODE_ENV=production
ENV MORPH_SERVE_STATIC=1
ENV MORPH_SERVER_HOST=0.0.0.0
# pnpm 11+ asks to purge node_modules when it thinks the store drifted.
# that prompt has no tty on fly and kills the process. CI skips it.
# start via the local tsx binary so corepack cannot download a newer pnpm.
ENV CI=true

EXPOSE 5310

CMD ["./node_modules/.bin/tsx", "server/index.ts"]

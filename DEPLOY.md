# deploy morphyn

one docker image, one process: the node server serves `/api` and the built spa
(`/`, `/studio`, `/render`). playwright loads `/render` on that same origin.
dev is unchanged: vite on 5300, api on 5310.

the landing is vendored in `site/` and ships with a normal clone. see [docs/marketing-page.md](docs/marketing-page.md) if you are updating that page.

fly and railway both run this dockerfile. fly is the better first host: 4k
exports hold a chromium and an ffmpeg for minutes, and fly's machines are
built for long requests. railway works if you raise the http timeout and give
the service enough memory (2gb is a sensible floor).

## required env

set these on the host. do not bake them into the image.

| name | why |
| --- | --- |
| `FIGMA_CLIENT_ID` | figma app client id |
| `FIGMA_CLIENT_SECRET` | figma app secret |
| `PUBLIC_ORIGIN` | public https origin, no trailing slash. oauth redirect and cors. |
| `SESSION_SECRET` | at least 32 characters. `openssl rand -base64 48` |

figma redirect url, byte for byte:

```
${PUBLIC_ORIGIN}/api/auth/figma/callback
```

example: `https://morphyn.fly.dev/api/auth/figma/callback`

the figma app stays in draft until you publish it. draft means only you and
your plan admins can sign in. strangers need a published app.

## optional env

| name | default | why |
| --- | --- | --- |
| `PORT` / `MORPH_SERVER_PORT` | 5310 | listen port. hosts inject `PORT`; it is honored in production. |
| `MORPH_SERVER_HOST` | `0.0.0.0` in prod | bind address |
| `MORPH_SERVE_STATIC` | on when `NODE_ENV=production` | set `0` to keep the process api-only |
| `MORPH_RENDER_ORIGIN` | `http://127.0.0.1:$PORT` in prod | where chromium loads `/render` |
| `FIGMA_OAUTH_SCOPES` | `file_content:read,current_user:read` | only if the figma app was approved for a different set |
| `MORPH_EXPORT_TIMEOUT_MS` | 600000 | wall-clock ceiling for one render |
| `MORPH_EXPORT_MAX_ACTIVE` | 4 | concurrent renders on the box |
| `MORPH_EXPORT_MAX_ACTIVE_PER_OWNER` | 2 | per signed-in user |
| `MORPH_EXPORT_RETENTION_MS` | 6 hours | how long a finished file stays downloadable |
| `CLARITY_PROJECT_ID` | unset | microsoft clarity. landing and `/studio` only. never `/render`. |

## restart caveat

export jobs live in memory and files land in `exports/` on the local disk.
a restart drops the job map: in-flight renders die, and a poller cannot find
a file that was still being downloaded. one box is fine for a first live
host. redis or object storage is the next pass, not this one.

sessions are cookies, not server memory, so a restart does not sign anyone out.

## run the image

```bash
docker build -t morphyn .
docker run --rm -p 5310:5310 \
  -e FIGMA_CLIENT_ID=... \
  -e FIGMA_CLIENT_SECRET=... \
  -e PUBLIC_ORIGIN=https://your-host.example \
  -e SESSION_SECRET=... \
  morphyn
```

local production without docker (after `pnpm build`):

```bash
NODE_ENV=production MORPH_SERVER_HOST=127.0.0.1 pnpm start
```

then `http://127.0.0.1:5310` is landing, `/studio` is the app, `/render` is
the export target, `/api/health` is the liveness check.

## fly

`fly.toml` is in the repo: app name `morphyn`, region `sjc`,
`shared-cpu-2x` / 2048mb, internal port 5310, https, a 10 minute idle
timeout, and a health check on `/api/health`. one machine stays up so a
playwright image does not cold-start on the first visitor.

```bash
fly auth login
fly apps create morphyn
# if that name is taken: fly apps create morphyn-codemathics
# then set app = "morphyn-codemathics" in fly.toml

# set secrets from a local .env without printing them.
# PUBLIC_ORIGIN must be the real https hostname, not localhost.
set -a && source .env && set +a
fly secrets set \
  FIGMA_CLIENT_ID="$FIGMA_CLIENT_ID" \
  FIGMA_CLIENT_SECRET="$FIGMA_CLIENT_SECRET" \
  PUBLIC_ORIGIN="https://morphyn.fly.dev" \
  SESSION_SECRET="$SESSION_SECRET"

fly deploy --remote-only
```

if the app name is `morphyn-codemathics`, use
`https://morphyn-codemathics.fly.dev` for `PUBLIC_ORIGIN` and the figma
redirect.

## railway

new service from this repo, dockerfile builder. set the four env vars.
`PUBLIC_ORIGIN` is the railway https url, no trailing slash. raise the
service timeout and memory before inviting anyone to export.

## checklist before strangers can sign in

1. pick fly or railway and create the app so you have a hostname
2. add `${PUBLIC_ORIGIN}/api/auth/figma/callback` on the figma app
3. set the four env vars on the host
4. publish the figma app

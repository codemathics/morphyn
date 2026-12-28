# deploy morphyn

live at [codemathics.design/morphyn](https://codemathics.design/morphyn).

one docker image, one process: the node server serves `/api` and the built spa
(`/`, `/studio`, `/render`). playwright loads `/render` on that same process.
dev is unchanged: vite on 5300, api on 5310.

the landing is vendored in `site/` and ships with a normal clone. see [docs/marketing-page.md](docs/marketing-page.md) if you are updating that page.

## how a request gets there

```
codemathics.design/morphyn/*  ──►  vercel rewrite  ──►  cloud run
```

the portfolio (`codemathics/my-website`) owns the domain and forwards
`/morphyn` with the path intact. the app is built with `MORPH_BASE=/morphyn`,
so every asset, api call, cookie and redirect stays inside that path.

cloud run scales to zero, so an idle month costs next to nothing. the first
visit after a quiet spell waits for a cold start.

## required env

set these on the host. do not bake them into the image.

| name | why |
| --- | --- |
| `FIGMA_CLIENT_ID` | figma app client id |
| `FIGMA_CLIENT_SECRET` | figma app secret |
| `PUBLIC_ORIGIN` | public https origin, scheme and host only. oauth redirect and cors. |
| `SESSION_SECRET` | at least 32 characters. `openssl rand -base64 48` |

figma redirect url, byte for byte:

```
${PUBLIC_ORIGIN}${MORPH_BASE}/api/auth/figma/callback
```

for the live app: `https://codemathics.design/morphyn/api/auth/figma/callback`

the figma app stays in draft until you publish it. draft means only you and
your plan admins can sign in. strangers need a published app.

## optional env

| name | default | why |
| --- | --- | --- |
| `MORPH_BASE` | `/` | subpath the app is served under. a docker build arg, because the bundle needs it too. |
| `MORPH_EXPORT_STORE` | unset | directory that outlives the machine, for finished exports |
| `PORT` / `MORPH_SERVER_PORT` | 5310 | listen port. hosts inject `PORT`; it is honored in production. |
| `MORPH_SERVER_HOST` | `0.0.0.0` in prod | bind address |
| `MORPH_SERVE_STATIC` | on when `NODE_ENV=production` | set `0` to keep the process api-only |
| `MORPH_RENDER_ORIGIN` | `http://127.0.0.1:$PORT` in prod | where chromium loads `/render` |
| `FIGMA_OAUTH_SCOPES` | `file_content:read,current_user:read` | only if the figma app was approved for a different set |
| `MORPH_EXPORT_TIMEOUT_MS` | 600000 | wall-clock ceiling for one render |
| `MORPH_EXPORT_MAX_ACTIVE` | 4 | concurrent renders on the box |
| `MORPH_EXPORT_MAX_ACTIVE_PER_OWNER` | 2 | per signed-in user |
| `MORPH_EXPORT_RETENTION_MS` | 6 hours | how long a finished file stays downloadable without a store |
| `CLARITY_PROJECT_ID` | unset | microsoft clarity. landing and `/studio` only. never `/render`. |

## large exports

cloud run refuses a response over 32 MiB when it declares its length up front.
a widescreen 4k prores clip is about 45 MiB, so `/api/file` streams instead,
and a streamed response has no such limit.

finished files go to `MORPH_EXPORT_STORE`, a private bucket mounted into the
container, along with a small record of who owns them. an idle machine can
disappear within minutes, and without the bucket it would take an unsaved
render with it. the bucket deletes everything after a day.

a render still running when the machine stops is lost. sessions are cookies,
not server memory, so a restart does not sign anyone out.

## cloud run

```bash
P=your-project
R=us-central1
IMAGE=$R-docker.pkg.dev/$P/app/morphyn:$(git rev-parse --short HEAD)

gcloud builds submit . --project $P --region $R \
  --config cloudbuild.yaml --substitutions=_IMAGE=$IMAGE

gcloud run deploy morphyn --project $P --region $R --image $IMAGE
```

a redeploy keeps the settings of the last one, so that is all it takes. the
first deploy has to set them:

```bash
gcloud run deploy morphyn --project $P --region $R --image $IMAGE \
  --service-account morphyn-run@$P.iam.gserviceaccount.com \
  --execution-environment gen2 --cpu 2 --memory 4Gi --cpu-boost \
  --no-cpu-throttling --min-instances 0 --max-instances 1 --timeout 600 \
  --add-volume "name=exports,type=cloud-storage,bucket=$P-exports,mount-options=uid=1000;gid=1000;file-mode=660;dir-mode=770" \
  --add-volume-mount volume=exports,mount-path=/exports-store \
  --set-env-vars MORPH_EXPORT_STORE=/exports-store,MORPH_EXPORT_MAX_ACTIVE=2,PUBLIC_ORIGIN=https://codemathics.design,CLARITY_PROJECT_ID=... \
  --set-secrets FIGMA_CLIENT_ID=FIGMA_CLIENT_ID:latest,FIGMA_CLIENT_SECRET=FIGMA_CLIENT_SECRET:latest,SESSION_SECRET=SESSION_SECRET:latest
```

the settings that matter:

- `--no-cpu-throttling`: a render keeps working between the studio's polls. with
  request-based cpu it would stall.
- `--max-instances 1`: a running job lives in one process's memory. it is also
  the ceiling on the bill.
- `--min-instances 0`: what makes idle free.
- `--memory 4Gi --cpu 2`: two exports at once, one of them 4k, peak near 2 GiB,
  and the container's disk is memory too.

## check it before it ships

```bash
pnpm build:hosted && pnpm hosted
```

runs the server under `/morphyn` with a store, renders a file past the 32 MiB
limit, downloads it, restarts the server and downloads it again.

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

## checklist before strangers can sign in

1. add the redirect url above on the figma app
2. set the four env vars on the host
3. publish the figma app

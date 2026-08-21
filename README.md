# morphyn

paste a before and an after figma frame. get a choreographed transition film you can export at 4k.

it reads the **real layer tree** from both frames via the figma rest api - geometry, paints, gradients, vector paths, effects, type - works out what became what, and animates the difference. nothing is screenshotted.

live: [morphyn.fly.dev](https://morphyn.fly.dev) (marketing `/`, studio `/studio`).

the marketing page is a separate repo, consumed here as the `site/` submodule. the landing ships a built-in demo clip so you can see the motion without a token. generating from live figma frames and exporting a file need the local node server (or a deployed server with oauth).

## run locally

you need [pnpm](https://pnpm.io), node 22+, and [ffmpeg](https://ffmpeg.org) on your `PATH` (export uses it).

```bash
git clone --recurse-submodules git@github.com:codemathics/morphyn.git
cd morphyn
pnpm install
pnpm dev          # landing at http://localhost:5300 · studio at /studio
```

if you already cloned without submodules:

```bash
git submodule update --init --recursive
```

for live frames, put a figma personal access token in `~/.figma-token` or `FIGMA_TOKEN`. it stays server-side and never reaches the bundle.

in figma: right-click a frame, then **copy link to selection**. both links need a `node-id`.

to run in hosted mode, where each visitor connects their own figma account, set `FIGMA_CLIENT_ID`, `FIGMA_CLIENT_SECRET`, and `PUBLIC_ORIGIN`. see `.env.example`. the personal access token is ignored once oauth is configured, so a deployed server never acts as whoever deployed it.

## marketing page

`/` is not copied into this tree. it lives in [morphyn-site](https://github.com/codemathics/morphyn-site) and is mounted at `site/`. fly still serves `/` from that package and `/studio` from this app.

the page imports film, motion, and chrome through `morphyn/host` (`src/site-host.ts`). that is why a site-only clone cannot typecheck or run by itself.

### bump after a website change

```bash
# in morphyn-site
git push origin main

# in this repo
git submodule update --remote site
git add site
git commit -m "bump the marketing page"
```

`update --remote` follows `site` on `main` as recorded in `.gitmodules`. to pin a tag, checkout that tag inside `site/` and commit the gitlink.

the submodule url is the relative sibling `../morphyn-site`, so a github clone of this repo fetches `codemathics/morphyn-site`. a fly deploy from a local checkout must run with `site/` populated (`git submodule update --init`) or the image has no landing.

## how it works

```
Figma REST ──► normalize ──► match ──► choreograph ──► sample(t) ──► render
              flatten to    what      when each        pure fn of    DOM
              absolute      became    thing moves      time
              coords        what
```

**`server/normalize.ts`** flattens figma's nested, transform-relative tree into absolutely-positioned elements. it composes `relativeTransform` down the tree rather than trusting `absoluteBoundingBox`, which is the axis-aligned bounds of an already-rotated shape and would silently square up every rotated layer.

**`src/engine/match.ts`** scores every candidate pair across seven signals - name, ancestor path, position, area, aspect, fill colour, content. figma's own smart animate matches on layer name alone, so it breaks the moment you rename something or rebuild a section. this doesn't.

**`src/engine/choreograph.ts`** decides *when* each thing moves. exits clear, surviving structure travels, new material lands into the space made for it - overlapping, not sequential. stagger is assigned per **visual unit**, so a button and its label travel together instead of coming apart mid-flight.

**`src/engine/timeline.ts`** is a pure `sample(timeline, t) → Frame`. no frame-to-frame state. the preview drives it from raf; the exporter drives it at exact frame boundaries. that's why the export is bit-identical to the preview.

## three decisions that carry the quality

**colour moves on a steeper curve than geometry.** this is the one rule that separates a morph from a dissolve. on a light to dark redesign every surface travels white to black while its text travels the opposite way; interpolated at the same rate they all arrive at mid-grey together and the frame spends a third of the transition as unreadable fog. shapes glide on their easing, colours commit quickly through the ambiguous band.

**colour interpolates in oklab.** srgb drags mid-transition values through desaturated mud - blue to orange visibly passes through grey.

**crossfades are driven by one parameter.** outgoing and incoming opacity are complementary, so the pair always sums to full strength. easing them independently leaves a window where the old has finished and the new has barely started, and content visibly drops out.

## export

frames are captured deterministically - the browser is asked for frame n and waited on, never recorded in real time - then piped to ffmpeg.

- **mp4** (h.264, crf 16) for posting · **webm** (vp9) · **prores** 10-bit 4:2:2 for editing · **gif** for pr descriptions
- 16:9, 1:1, 9:16 at hd / 2k / 4k, 30 or 60fps
- motion blur averages n sub-frames per output frame - real accumulation blur, not a directional smear. off is right for most ui; 2-3 helps fast movers.

renders land in `exports/`.

## qa

```bash
pnpm qa                       # contact sheet of the demo transition
pnpm qa <beforeUrl> <afterUrl>  # ...of real figma frames
pnpm smoke [mp4|gif|webm|prores]  # full export path
pnpm oauth                      # hosted-mode sign-in, against a stub figma
```

`pnpm qa` renders a 6×4 grid of stills across the motion window and prints the track schedule. watching a 2-second transition at speed hides everything wrong with it; the contact sheet is how the crossfade gap, the detached label and the grey-fog problem were all found.

`pnpm oauth` stands up a provider that behaves like figma's, points a throwaway server at it, and walks the whole sign-in: authorize, callback, code exchange, sealed session, an authenticated api call, then every way the exchange can fail. it needs no credentials and no network.

## authentication

two modes, chosen by whether oauth is configured.

**local (default).** the server reads a figma personal access token from `~/.figma-token` or `FIGMA_TOKEN` and acts as you. nothing to sign into, and the studio shows no connection control.

**hosted.** set `FIGMA_CLIENT_ID`, `FIGMA_CLIENT_SECRET` and `PUBLIC_ORIGIN` and each visitor connects their own figma account instead. see `.env.example`.

sessions are aes-256-gcm sealed into an `HttpOnly` cookie rather than a server-side store, so the api can run as several stateless instances and a restart does not sign anyone out. scene caching is keyed by figma user id, so two accounts never share a cached frame.

## deploy

one docker image serves `/api` and the built spa. see [DEPLOY.md](DEPLOY.md). fly is the intended host (`fly.toml` is in the repo). set `FIGMA_CLIENT_ID`, `FIGMA_CLIENT_SECRET`, `PUBLIC_ORIGIN`, and `SESSION_SECRET` on the host. do not bake them into the image.

the figma callback is `${PUBLIC_ORIGIN}/api/auth/figma/callback`. the figma app stays in draft until you publish it.

## known limits

surfaced in the ui rather than hidden:

- **substituted fonts** are reported. google fonts are fetched automatically; anything else falls back and metrics will differ from figma.
- **masks** are skipped. flatten them in figma for exact output.
- **rotated radial gradients** draw on their axis-aligned bounds - css radial gradients can't rotate. rare in product ui.
- **vector paths** tween when the two shapes share a command structure, and crossfade when they don't. arbitrary path morphing needs point correspondence.

## license

mit. see [LICENSE](LICENSE).

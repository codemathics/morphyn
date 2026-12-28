# morphyn

paste a before and an after figma frame. get a choreographed transition film you can export at 4k.

it reads the **real layer tree** from both frames via the figma rest api - geometry, paints, gradients, vector paths, effects, type - works out what became what, and animates the difference. nothing is screenshotted.

live: [codemathics.design/morphyn](https://codemathics.design/morphyn). the studio is at [/morphyn/studio](https://codemathics.design/morphyn/studio).

the landing plays a built-in demo without a token. generating from live figma frames and exporting a file need the local node server (or a deployed server with oauth).

## run locally

you need [pnpm](https://pnpm.io), node 22+, and [ffmpeg](https://ffmpeg.org) on your `PATH` (export uses it).

```bash
git clone git@github.com:codemathics/morphyn.git
cd morphyn
pnpm install
pnpm dev          # landing at http://localhost:5300 · studio at /studio
```

for live frames, put a figma personal access token in `~/.figma-token` or `FIGMA_TOKEN`. it stays server-side and never reaches the bundle.

in figma: right-click a frame, then **copy link to selection**. both links need a `node-id`.

to run in hosted mode, where each visitor connects their own figma account, set `FIGMA_CLIENT_ID`, `FIGMA_CLIENT_SECRET`, and `PUBLIC_ORIGIN`. see `.env.example`. the personal access token is ignored once oauth is configured, so a deployed server never acts as whoever deployed it.

## where to edit

- `src/engine/` - match, choreograph, timeline, colour. this is the morph.
- `src/render/` - film, stage, paints, fonts. this is what you see and export.
- `src/ui/` and `src/App.tsx` - studio chrome.
- `server/` - figma fetch, normalize, oauth, export.

new here? see [CONTRIBUTING.md](CONTRIBUTING.md).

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

running jobs live in an in-memory map, so a process restart drops in-flight work. finished files sit on the local disk, or in `MORPH_EXPORT_STORE` when a host sets one, where they survive a restart.

## qa

```bash
pnpm typecheck
pnpm build
pnpm qa                       # contact sheet of the demo transition
pnpm qa <beforeUrl> <afterUrl>  # ...of real figma frames
pnpm smoke [mp4|gif|webm|prores]  # full export path
pnpm oauth                      # hosted-mode sign-in, against a stub figma
pnpm build:hosted && pnpm hosted  # subpath, large downloads, restarts
```

`pnpm qa` renders a 6×4 grid of stills across the motion window and prints the track schedule. watching a 2-second transition at speed hides everything wrong with it; the contact sheet is how the crossfade gap, the detached label and the grey-fog problem were all found.

`pnpm oauth` stands up a provider that behaves like figma's, points a throwaway server at it, and walks the whole sign-in: authorize, callback, code exchange, sealed session, an authenticated api call, then every way the exchange can fail. it needs no credentials and no network.

## authentication

two modes, chosen by whether oauth is configured.

**local (default).** the server reads a figma personal access token from `~/.figma-token` or `FIGMA_TOKEN` and acts as you. nothing to sign into, and the studio shows no connection control.

**hosted.** set `FIGMA_CLIENT_ID`, `FIGMA_CLIENT_SECRET` and `PUBLIC_ORIGIN` and each visitor connects their own figma account instead. see `.env.example`.

sessions are aes-256-gcm sealed into an `HttpOnly` cookie rather than a server-side store, so the api can run as several stateless instances and a restart does not sign anyone out. scene caching is keyed by figma user id, so two accounts never share a cached frame.

## file structure

```
morphyn/
├── src/
│   ├── App.tsx              # studio shell
│   ├── engine/              # match, choreograph, timeline, colour, path
│   ├── render/              # Film, Stage, paints, fonts
│   ├── ui/                  # panels, fields, overlays
│   ├── site-host.ts         # what the landing is allowed to import
│   └── main.tsx             # `/` landing, `/studio` app, `/render` exporter
├── server/                  # figma, normalize, oauth, export, static spa
├── site/                    # vendored marketing page (see docs/marketing-page.md)
├── scripts/                 # qa contact sheet, export smoke, oauth roundtrip
└── docs/
```

## deploy

one docker image serves `/api` and the built spa. see [DEPLOY.md](DEPLOY.md). it runs on cloud run behind codemathics.design/morphyn. set `FIGMA_CLIENT_ID`, `FIGMA_CLIENT_SECRET`, `PUBLIC_ORIGIN`, and `SESSION_SECRET` on the host. do not bake them into the image.

the figma callback is `${PUBLIC_ORIGIN}${MORPH_BASE}/api/auth/figma/callback`. the figma app stays in draft until you publish it.

## known limits

surfaced in the ui rather than hidden:

- **substituted fonts** are reported. google fonts are fetched automatically; anything else falls back and metrics will differ from figma.
- **masks** are skipped. flatten them in figma for exact output.
- **rotated radial gradients** draw on their axis-aligned bounds - css radial gradients can't rotate. rare in product ui.
- **vector paths** tween when the two shapes share a command structure, and crossfade when they don't. arbitrary path morphing needs point correspondence.

## marketing page

`site/` is a committed copy of the landing. bump it from morphyn-site when that page changes. see [docs/marketing-page.md](docs/marketing-page.md).

## license

mit. see [LICENSE](LICENSE).

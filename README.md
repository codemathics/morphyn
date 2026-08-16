# morphyn

Paste a before and an after Figma frame. Get a choreographed transition film you can export at 4K.

It reads the **real layer tree** from both frames via the Figma REST API - geometry, paints, gradients, vector paths, effects, type - works out what became what, and animates the difference. Nothing is screenshotted.

The landing page ships a built-in demo clip so you can see the motion without a token. Generating from live Figma frames and exporting a file need the local Node server (or a deployed server with OAuth). A static build of the site alone will play the demo; it will not generate or export.

## Run locally

You need [pnpm](https://pnpm.io), Node 22+, and [ffmpeg](https://ffmpeg.org) on your `PATH` (export uses it).

```bash
pnpm install
pnpm dev          # landing at http://localhost:5300 · studio at /studio
```

For live frames, put a Figma personal access token in `~/.figma-token` or `FIGMA_TOKEN`. It stays server-side and never reaches the bundle.

In Figma: right-click a frame → **Copy link to selection**. Both links need a `node-id`.

To run in hosted mode, where each visitor connects their own Figma account, set `FIGMA_CLIENT_ID`, `FIGMA_CLIENT_SECRET`, and `PUBLIC_ORIGIN`. See `.env.example`. The personal access token is ignored once OAuth is configured, so a deployed server never acts as whoever deployed it.

## How it works

```
Figma REST ──► normalize ──► match ──► choreograph ──► sample(t) ──► render
              flatten to    what      when each        pure fn of    DOM
              absolute      became    thing moves      time
              coords        what
```

**`server/normalize.ts`** flattens Figma's nested, transform-relative tree into absolutely-positioned elements. It composes `relativeTransform` down the tree rather than trusting `absoluteBoundingBox`, which is the axis-aligned bounds of an already-rotated shape and would silently square up every rotated layer.

**`src/engine/match.ts`** scores every candidate pair across seven signals - name, ancestor path, position, area, aspect, fill colour, content. Figma's own Smart Animate matches on layer name alone, so it breaks the moment you rename something or rebuild a section. This doesn't.

**`src/engine/choreograph.ts`** decides *when* each thing moves. Exits clear, surviving structure travels, new material lands into the space made for it - overlapping, not sequential. Stagger is assigned per **visual unit**, so a button and its label travel together instead of coming apart mid-flight.

**`src/engine/timeline.ts`** is a pure `sample(timeline, t) → Frame`. No frame-to-frame state. The preview drives it from rAF; the exporter drives it at exact frame boundaries. That's why the export is bit-identical to the preview.

## Three decisions that carry the quality

**Colour moves on a steeper curve than geometry.** This is the one rule that separates a morph from a dissolve. On a light→dark redesign every surface travels white→black while its text travels the opposite way; interpolated at the same rate they all arrive at mid-grey together and the frame spends a third of the transition as unreadable fog. Shapes glide on their easing, colours commit quickly through the ambiguous band.

**Colour interpolates in OKLab.** sRGB drags mid-transition values through desaturated mud - blue to orange visibly passes through grey.

**Crossfades are driven by one parameter.** Outgoing and incoming opacity are complementary, so the pair always sums to full strength. Easing them independently leaves a window where the old has finished and the new has barely started, and content visibly drops out.

## Export

Frames are captured deterministically - the browser is asked for frame N and waited on, never recorded in real time - then piped to ffmpeg.

- **MP4** (H.264, CRF 16) for posting · **WebM** (VP9) · **ProRes** 10-bit 4:2:2 for editing · **GIF** for PR descriptions
- 16:9, 1:1, 9:16 at HD / 2K / 4K, 30 or 60fps
- Motion blur averages N sub-frames per output frame - real accumulation blur, not a directional smear. Off is right for most UI; 2-3 helps fast movers.

Renders land in `exports/`.

## QA

```bash
pnpm qa                       # contact sheet of the demo transition
pnpm qa <beforeUrl> <afterUrl>  # ...of real Figma frames
pnpm smoke [mp4|gif|webm|prores]  # full export path
pnpm oauth                      # hosted-mode sign-in, against a stub Figma
```

`pnpm qa` renders a 6×4 grid of stills across the motion window and prints the track schedule. Watching a 2-second transition at speed hides everything wrong with it; the contact sheet is how the crossfade gap, the detached label and the grey-fog problem were all found.

`pnpm oauth` stands up a provider that behaves like Figma's, points a throwaway server at it, and walks the whole sign-in: authorize, callback, code exchange, sealed session, an authenticated API call, then every way the exchange can fail. It needs no credentials and no network.

## Authentication

Two modes, chosen by whether OAuth is configured.

**Local (default).** The server reads a Figma personal access token from `~/.figma-token` or `FIGMA_TOKEN` and acts as you. Nothing to sign into, and the studio shows no connection control.

**Hosted.** Set `FIGMA_CLIENT_ID`, `FIGMA_CLIENT_SECRET` and `PUBLIC_ORIGIN` and each visitor connects their own Figma account instead. See `.env.example`.

Sessions are AES-256-GCM sealed into an `HttpOnly` cookie rather than a server-side store, so the API can run as several stateless instances and a restart does not sign anyone out. Scene caching is keyed by Figma user id, so two accounts never share a cached frame.

## Deploy

One Docker image serves `/api` and the built spa. See [DEPLOY.md](DEPLOY.md). Fly is the intended host (`fly.toml` is in the repo). Set `FIGMA_CLIENT_ID`, `FIGMA_CLIENT_SECRET`, `PUBLIC_ORIGIN`, and `SESSION_SECRET` on the host. Do not bake them into the image.

The Figma callback is `${PUBLIC_ORIGIN}/api/auth/figma/callback`. The Figma app stays in draft until you publish it.

## Known limits

Surfaced in the UI rather than hidden:

- **Substituted fonts** are reported. Google Fonts are fetched automatically; anything else falls back and metrics will differ from Figma.
- **Masks** are skipped. Flatten them in Figma for exact output.
- **Rotated radial gradients** draw on their axis-aligned bounds - CSS radial gradients can't rotate. Rare in product UI.
- **Vector paths** tween when the two shapes share a command structure, and crossfade when they don't. Arbitrary path morphing needs point correspondence.

## License

MIT. See [LICENSE](LICENSE).

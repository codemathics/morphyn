# contributing

morphyn is a paste-two-frames morph tool. the interesting code is the matcher, the choreography, and the deterministic export. the landing is a vendored copy of another repo; most studio work never touches it.

## clone and run

```bash
git clone git@github.com:codemathics/morphyn.git
cd morphyn
pnpm install
pnpm dev
```

landing: `http://localhost:5300`. studio: `http://localhost:5300/studio`.

you need node 22+, [pnpm](https://pnpm.io), and [ffmpeg](https://ffmpeg.org) on your `PATH`. for live figma frames, a personal access token in `~/.figma-token` or `FIGMA_TOKEN`. demos work without a token.

```bash
pnpm typecheck
pnpm qa            # contact sheet of the built-in demo
```

## where to make a first change

| you want to change | start here |
| --- | --- |
| matching / what became what | `src/engine/match.ts` |
| when things move | `src/engine/choreograph.ts` |
| the sampled frame | `src/engine/timeline.ts` |
| colour interpolation | `src/engine/color.ts` |
| how a frame is drawn | `src/render/Film.tsx`, `src/render/Stage.tsx` |
| studio layout and fields | `src/App.tsx`, `src/ui/` |
| figma fetch, oauth, export | `server/` |

the preview and the export call the same `sample(timeline, t)`. if those drift, you broke that contract.

## pull requests

lowercase titles and bodies, including headings. punctuate. no em dashes. no "generated with" trailers.

```markdown
## summary
<what this pr does and why.>

## what changed
- **<area>** - <what changed and why.>

## notes for reviewers
<how you checked it. `pnpm typecheck` / `pnpm qa` if the morph moved.>
```

keep the branch to the actual change. do not commit `.env`, tokens, or local tooling.

## good places to start

these are real gaps, not a wishlist. the product already pastes two frame links, morphs the layer tree, and exports mp4 / webm / prores / gif. stagger is assigned per visual unit in the engine; there is no per-layer timing editor, and that is intentional for now.

**shareable link.** right now a morph lives in one browser. a url that replays someone else's from/to (and maybe the preset) is the difference between a tool and a thing people send each other.

**one figma link.** today you paste two frame urls, each with a `node-id`. a useful path: wrap the layers you care about in one frame in figma, paste that single link, and have morphyn treat the children as the before/after set. the matcher already thinks in layers, not in "two whole pages".

**studio query params.** `/studio?from=&to=` so a figma plugin (or a share link) can open the studio with both frames filled. the studio does not read those params yet. session restore exists; inbound urls do not.

**figma plugin, phase 1.** select two frames in figma, run the plugin, land in the hosted studio with from/to already set. the plugin is a remote control. chromium and ffmpeg stay on the server. no paste.

**durable exports.** `server/export.ts` keeps jobs in a `Map` and files on local disk. a fly restart kills in-flight renders and 404s downloads. redis (or equivalent) for job state and object storage for files. related: the in-memory concurrency caps (`MORPH_EXPORT_MAX_ACTIVE`) are a start, not a queue that survives the process.

**a→b→c sequences.** the engine already builds a loop from two timelines. more than two keyframes (hold, morph, hold, morph) is a natural next film, not a new product.

**remix a shared morph.** once shareable links exist, forking someone else's from/to and preset into your own studio session.

**embed snippet.** same share payload, as an iframe or a tiny script, for READMEs and case studies.

**presets as recipes.** `PRESETS` in `src/engine/choreograph.ts` are local (`soft`, `snappy`, `cinematic`, …). making a preset part of a shareable recipe (name, config, maybe a sample) is more useful than adding a fifth undocumented slider.

leave these as follow-ups, not first issues: a custom domain (`morphyn.codemathics.design` or similar) is dns + `PUBLIC_ORIGIN` + a figma callback. see [DEPLOY.md](DEPLOY.md). it is ops, not a morph change.

## marketing page

if you are here to change `/`, stop. that page is vendored from morphyn-site. the bump steps are in [docs/marketing-page.md](docs/marketing-page.md).

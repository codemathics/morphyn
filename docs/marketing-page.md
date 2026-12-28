# marketing page

`site/` is a committed copy of the morphyn marketing landing. a normal `git clone` of this repo is enough; there is no submodule.

the source of truth is morphyn-site. edit the page there, then copy it in.

## bump

until morphyn-site is on github, copy from the local sibling:

```bash
rm -rf site/src
cp -R ../morphyn-site/src site/src
cp ../morphyn-site/package.json site/package.json
cp ../morphyn-site/tsconfig.json site/tsconfig.json
```

once it is public at `https://github.com/codemathics/morphyn-site.git`:

```bash
rm -rf site/src
git clone --depth 1 https://github.com/codemathics/morphyn-site.git /tmp/morphyn-site
cp -R /tmp/morphyn-site/src site/src
cp /tmp/morphyn-site/package.json site/package.json
cp /tmp/morphyn-site/tsconfig.json site/tsconfig.json
rm -rf /tmp/morphyn-site
```

keep `site/README.md` (this tree's note). commit the updated files.

`/morphyn` on the live site is this vendored page. `/morphyn/studio` is the app. the page imports film and chrome through `morphyn/host` (`src/site-host.ts`) so the demo clip is the same engine as the export.

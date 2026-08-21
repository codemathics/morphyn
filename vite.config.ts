import { fileURLToPath, URL } from 'node:url'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

const SERVER_PORT = Number(process.env.MORPH_SERVER_PORT ?? 5310)

/** Slash-terminated public path. Local dev stays at `/`. */
function publicBase(): string {
  const raw = process.env.MORPH_BASE ?? '/'
  if (raw === '/') return '/'
  return raw.endsWith('/') ? raw : `${raw}/`
}

export default defineConfig({
  base: publicBase(),
  plugins: [react()],
  resolve: {
    alias: {
      'morphyn/host': fileURLToPath(new URL('./src/site-host.ts', import.meta.url)),
      '@morphyn/site': fileURLToPath(new URL('./site/src', import.meta.url)),
    },
  },
  server: {
    // Pinned, because the default 'localhost' resolves to ::1 first on macOS
    // and then binds IPv6 loopback only. Browsers and curl fall back to IPv4
    // and look fine, so the failure surfaces only in things that ask for
    // 127.0.0.1 literally: port probes, launch configs, preview panes. This is
    // also why the API server pins its own host. Loopback rather than 0.0.0.0
    // deliberately: /api proxies to the process holding the Figma token, so
    // exposing this port would expose that token to the network.
    host: '127.0.0.1',
    port: 5300,
    strictPort: true,
    proxy: {
      '/api': {
        target: `http://127.0.0.1:${SERVER_PORT}`,
        changeOrigin: false,
      },
    },
  },
  build: {
    // The exporter loads the built app in a headless browser; inlining keeps
    // it to a single file: URL with no asset-resolution surprises.
    assetsInlineLimit: 1024 * 1024,
  },
})

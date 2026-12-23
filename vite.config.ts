// The UI: a static single-page app. `vite build` writes everything Cloudflare
// Pages serves into dist: index.html, the hashed files in dist/assets, what
// is in public/ (_headers, _redirects, sw.js, icons) and in static/
// (_routes.json, 404.html). The API is not built here: Pages compiles
// functions/ itself.
import react from '@vitejs/plugin-react-swc'
import { readFileSync, readdirSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig, loadEnv, type Plugin } from 'vite'
import { mergeMessages, type MessageTree } from './src/i18n/merge-messages'
import { APP_NAME } from './src/lib/app-name'

const root = dirname(fileURLToPath(import.meta.url))
const messagesDir = join(root, 'messages')
const defaultMessages = join(messagesDir, 'en-US.json')
const unixPath = (path: string) => path.replace(/\\/g, '/')

/** Whether a module is one of the per-language files, and of which language. */
function localeOfModule(id: string): string | null {
  const path = unixPath(id.split('?')[0])
  const perLanguage =
    path.includes('/messages/') || path.includes('/src/lib/currency-data/')
  return perLanguage && path.endsWith('.json') ? basename(path, '.json') : null
}

/** %APP_NAME% and %SITE_URL% in index.html. */
function htmlPlaceholders(siteUrl: string): Plugin {
  return {
    name: 'spl1t:html-placeholders',
    transformIndexHtml: {
      order: 'pre',
      handler: (html) =>
        html
          .replaceAll('%APP_NAME%', APP_NAME)
          .replaceAll('%SITE_URL%', siteUrl),
    },
  }
}

/**
 * Every translation gets the English text for the keys it lacks, here and
 * not in the browser, so one file per language is all a user downloads.
 */
function mergedMessages(): Plugin {
  return {
    name: 'spl1t:merged-messages',
    enforce: 'pre',
    transform(code, id) {
      const path = unixPath(id.split('?')[0])
      if (!path.startsWith(unixPath(messagesDir) + '/')) return null
      if (path === unixPath(defaultMessages)) return null
      this.addWatchFile(defaultMessages)
      const fallback = JSON.parse(
        readFileSync(defaultMessages, 'utf8'),
      ) as MessageTree
      const translated = JSON.parse(code) as MessageTree
      return {
        code: JSON.stringify(mergeMessages(fallback, translated)),
        map: null,
      }
    },
  }
}

/**
 * Files of the build that are not bundled code:
 *  - static/ (_routes.json, 404.html), as it is;
 *  - robots.txt and sitemap.xml, which name the site's address;
 *  - asset-manifest.json, the list the service worker caches for offline
 *    use: `app` is needed in every language, `locales` only in one.
 */
function staticFiles(siteUrl: string): Plugin {
  return {
    name: 'spl1t:static-files',
    apply: 'build',
    generateBundle(_options, bundle) {
      const staticDir = join(root, 'static')
      for (const name of readdirSync(staticDir)) {
        this.emitFile({
          type: 'asset',
          fileName: name,
          source: readFileSync(join(staticDir, name)),
        })
      }

      this.emitFile({
        type: 'asset',
        fileName: 'robots.txt',
        source: `User-Agent: *\nAllow: /\nDisallow: /groups/\n\nSitemap: ${siteUrl}/sitemap.xml\n`,
      })
      this.emitFile({
        type: 'asset',
        fileName: 'sitemap.xml',
        source: `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n<url>\n<loc>${siteUrl}</loc>\n<changefreq>yearly</changefreq>\n<priority>1</priority>\n</url>\n</urlset>\n`,
      })

      const app: string[] = []
      const locales: Record<string, string[]> = {}
      for (const file of Object.values(bundle)) {
        if (!/\.(?:js|css)$/.test(file.fileName)) continue
        if (!file.fileName.startsWith('assets/')) continue
        const url = `/${file.fileName}`
        const languages =
          file.type === 'chunk'
            ? file.moduleIds.map((id) => localeOfModule(id))
            : [null]
        const language = languages[0]
        // A chunk belongs to a language only if nothing else is in it.
        if (language && languages.every((other) => other === language)) {
          ;(locales[language] ??= []).push(url)
        } else {
          app.push(url)
        }
      }
      this.emitFile({
        type: 'asset',
        fileName: 'asset-manifest.json',
        source: JSON.stringify({ app: app.sort(), locales }),
      })
    },
  }
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, root, 'VITE_')
  const isOn = (value: string | undefined) =>
    ['true', 'yes', '1', 'on'].includes((value ?? '').toLowerCase())
  if (
    isOn(env.VITE_ENABLE_RECEIPT_EXTRACT) ||
    isOn(env.VITE_ENABLE_CATEGORY_EXTRACT)
  ) {
    throw new Error(
      'Receipt/category extract features are not supported on this deploy yet. Keep VITE_ENABLE_RECEIPT_EXTRACT and VITE_ENABLE_CATEGORY_EXTRACT unset or false.',
    )
  }
  // Where the site is reached: the share image, robots.txt and the sitemap
  // need a full address.
  const siteUrl = (
    env.VITE_BASE_URL ||
    (mode === 'development'
      ? 'http://localhost:3000'
      : 'https://split.boxtaiwan.com')
  ).replace(/\/+$/, '')
  const apiOrigin = `http://127.0.0.1:${process.env.SPL1T_API_PORT ?? '8788'}`

  return {
    root,
    plugins: [
      react(),
      htmlPlaceholders(siteUrl),
      mergedMessages(),
      staticFiles(siteUrl),
    ],
    resolve: {
      alias: { '@': resolve(root, 'src') },
    },
    define: {
      // Read by src/lib/env.ts.
      __SPL1T_ENV__: JSON.stringify(env),
    },
    server: {
      port: 3000,
      strictPort: true,
      // The API runs beside Vite (`npm run dev` starts both). Sending /api
      // through this server gives the browser one origin, so the PIN cookie
      // works as it does on Cloudflare.
      proxy: { '/api': apiOrigin },
    },
    preview: { port: 3000, strictPort: true, proxy: { '/api': apiOrigin } },
    build: {
      outDir: 'dist',
      emptyOutDir: true,
      sourcemap: false,
      // For scripts/ui-report.mjs, which removes it again.
      manifest: true,
      // Every browser that runs the app has <link rel="modulepreload">.
      modulePreload: { polyfill: false },
      // Nothing is inlined: the stylesheet of the flags (flag-icons) names
      // some 250 SVG files, and as data URIs they made it 420 kB.
      assetsInlineLimit: 0,
    },
  }
})

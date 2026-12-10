import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import optimizeLocales from '@react-aria/optimize-locales-plugin';
import { compactLocalesPlugin } from '../../scripts/lib/compact-locales.mjs';
import { PRODUCTION_SITE_ORIGIN } from '../../packages/shared/src/release';
import { supportEmail } from './src/lib/support';
import { staticPublicPages } from './src/static-public-pages';

function currentRevision() {
  if (process.env.VITE_WEB_REVISION) return process.env.VITE_WEB_REVISION;
  try {
    return execFileSync('git', ['rev-parse', '--short=12', 'HEAD'], { encoding: 'utf8' }).trim();
  } catch {
    return 'development';
  }
}

/** Injects the centrally configured production origin into index.html
 * (Open Graph URLs), so the brand URL lives only in the shared release
 * config. */
function siteOriginPlugin(): Plugin {
  return {
    name: 'wishly-site-origin',
    transformIndexHtml(html) {
      return html.replaceAll('%SITE_ORIGIN%', PRODUCTION_SITE_ORIGIN);
    }
  };
}

/** Writes the crawler-readable copies of `/`, `/privacy` and `/terms` (see src/static-public-pages.ts). */
function staticPublicPagesPlugin(): Plugin {
  let outDir = '';
  return {
    name: 'soty-static-public-pages',
    apply: 'build',
    configResolved(config) {
      outDir = path.resolve(config.root, config.build.outDir);
    },
    closeBundle() {
      const index = readFileSync(path.join(outDir, 'index.html'), 'utf8');
      for (const page of staticPublicPages(index, supportEmail)) {
        writeFileSync(path.join(outDir, page.fileName), page.html);
      }
    }
  };
}

export default defineConfig(({ mode }) => ({
  plugins: [
    // Root's I18nProvider supports uk-UA and en-GB. React Aria uses en-US as
    // the English dictionary fallback; other bundled languages are unused.
    optimizeLocales.vite({ locales: ['en-US', 'en-GB', 'uk-UA'] }),
    compactLocalesPlugin(),
    react(),
    tailwindcss(),
    siteOriginPlugin(),
    staticPublicPagesPlugin()
  ],
  envDir: '../..',
  define: { 'import.meta.env.VITE_WEB_REVISION': JSON.stringify(currentRevision()) },
  server: {
    port: 5173,
    strictPort: true,
    proxy: {
      '/api': 'http://127.0.0.1:43117',
      ...(mode === 'beta'
        ? {
            '/local-functions/team-finance-export': {
              target:
                process.env.SOTY_BETA_FINANCE_NATIVE === '1'
                  ? 'http://127.0.0.1:54329'
                  : 'http://127.0.0.1:54321',
              rewrite: () => '/functions/v1/team-finance-export'
            }
          }
        : {})
    }
  },
  build: {
    outDir: 'dist',
    manifest: true,
    rollupOptions: {
      /*
       * Two pages. The application, and the activity widget the agent opens at
       * `/local/widget` inside its menu-bar window: an entry of its own, so that window loads
       * the widget's few kilobytes and the shared React and inventory chunks — not the router,
       * the sign-in and the application's stylesheet.
       */
      input: {
        index: path.resolve(import.meta.dirname, 'index.html'),
        widget: path.resolve(import.meta.dirname, 'widget.html')
      },
      output: {
        // Keep route names for manifest diagnostics. Shared chunks use their
        // content hash without repeating a long name in every importing chunk.
        chunkFileNames: chunk =>
          chunk.isDynamicEntry ? 'assets/[name]-[hash].js' : 'assets/[hash].js',
        /**
         * Keep the heavy dependencies out of whatever chunk happens to
         * reference them first.
         *
         * Without this the bundler attaches a shared dependency to an arbitrary
         * module in the graph — the Supabase client ended up inside a chunk
         * named after the logo component, 115 kB of it, downloaded on the first
         * screen by someone who had not signed in. Naming them makes the split
         * a decision rather than an accident, and lets the browser cache them
         * across releases that do not change them.
         */
        codeSplitting: {
          groups: [
            /*
             * The dictionaries' shared key list, first (070 T072). Each language
             * imports it, and a group takes its modules' imports along with it —
             * so without its own, earlier group the keys rode inside whichever
             * language came first, and a Ukrainian reader downloaded the English
             * dictionary to get them.
             */
            { name: 'locale-keys', test: /soty:compact-locale-keys$/u, priority: 1 },
            /*
             * The bundler's own preload helper, which every `import()` calls. Left to the
             * groups below it landed in the Supabase chunk, so any page that lazy-loads a
             * dictionary downloaded the Supabase client to get a dozen lines — the widget
             * page (Finder widget) imports nothing else from it.
             */
            { name: 'preload-helper', test: /preload-helper/u, priority: 2 },
            {
              name(id: string) {
                // Dictionaries have no runtime dependencies. Keep their data separate so UI
                // component edits can reuse the unchanged dictionary chunks — one per language:
                // `dictionaries.ts` imports each on demand.
                const locale = /[\\/]src[\\/]locales[\\/](en|uk)\.ts$/u.exec(id);
                if (locale) return `locale-${locale[1]}`;
                if (!id.includes('node_modules')) return null;
                if (/[\\/]node_modules[\\/](react|react-dom|scheduler)[\\/]/u.test(id))
                  return 'react';
                if (id.includes('@supabase')) return 'supabase';
                // The component inventory is imported by every screen, so the library
                // behind it would otherwise land in whichever route chunk got there
                // first and be re-downloaded by the next one.
                if (
                  /[\\/]node_modules[\\/](@heroui|react-aria|react-aria-components|@react-aria|@react-stately|@react-types|@internationalized|tailwind-variants|tailwind-merge)[\\/]/u.test(
                    id
                  )
                ) {
                  return 'heroui';
                }
                return null;
              }
            }
          ]
        }
      }
    }
  }
}));

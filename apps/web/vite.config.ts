import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { build, defineConfig, runnerImport, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import optimizeLocales from '@react-aria/optimize-locales-plugin';
import { compactLocalesPlugin } from '../../scripts/lib/compact-locales.mjs';
import { PRODUCTION_SITE_ORIGIN } from '../../packages/shared/src/release';
import { supportEmail } from './src/lib/support';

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

/** Writes the crawler-readable copies of `/`, `/pricing`, `/install`, `/privacy` and `/terms` (see src/static-public-pages.ts). */
function staticPublicPagesPlugin(): Plugin {
  let outDir = '';
  return {
    name: 'soty-static-public-pages',
    apply: 'build',
    configResolved(config) {
      outDir = path.resolve(config.root, config.build.outDir);
    },
    async closeBundle() {
      const indexPath = path.join(outDir, 'index.html');
      // A build that failed earlier wrote no index.html. Reading it anyway replaced the real
      // error on the screen with «ENOENT dist/index.html» from this plugin; now it stays silent.
      if (!existsSync(indexPath)) return;
      const index = readFileSync(indexPath, 'utf8');
      // Loaded here and not imported above: the pages read the dictionaries, and what this file
      // imports restarts the development server on every edit.
      const { module } = await runnerImport<typeof import('./src/static-public-pages')>(
        path.join(import.meta.dirname, 'src/static-public-pages.ts')
      );
      for (const page of module.staticPublicPages(index, supportEmail)) {
        writeFileSync(path.join(outDir, page.fileName), page.html);
      }
    }
  };
}

/**
 * Leaves out of every dynamic import's preload list the chunks the page's entry imports
 * statically.
 *
 * The browser has fetched and run those before the entry's first line, so no dynamic import can
 * happen without them: asking to preload them again does nothing at run time. But Vite still
 * writes each one's file name into every chunk that has a dynamic import — the React, inventory
 * and Supabase chunks were named again in each of them, and most in the space's direct entry
 * (092), which asks for five levels at once. Only the lists get shorter; what loads, and when,
 * stays the same. The entry page's own <link rel="modulepreload"> tags are kept whole: they name the
 * entry's static closure, and dropping them turns one parallel fetch into a waterfall. With more than one entry, only the chunks every entry imports are left out.
 *
 * The same holds for the chunk that asks (096): whatever is sure to have been fetched before any
 * of its lines can run is left out of its lists too. That is its own static imports, and what
 * every way of reaching it has fetched already: a chunk is reached through the chunks that import
 * it, statically or by `import()`, and each of those had its own fetched first. The Launch board
 * named again, for the editor's chunk, forty chunks it had itself imported; the editor's chunk
 * sixty-four of its own, and the catalog video fields' list only what the editor had already.
 */
function entryPreloadPlugin() {
  let loadedWithEntry = new Set<string>();
  let fetchedBefore = (_file: string) => new Set<string>();
  const plugin: Plugin = {
    name: 'soty-entry-preload',
    apply: 'build',
    generateBundle(_options, bundle) {
      const chunks = Object.values(bundle).filter(output => output.type === 'chunk');
      const staticClosure = (root: string) => {
        const closure = new Set<string>();
        const pending = [root];
        while (pending.length) {
          const file = pending.pop()!;
          if (closure.has(file)) continue;
          closure.add(file);
          const chunk = bundle[file];
          if (chunk?.type === 'chunk') pending.push(...chunk.imports);
        }
        return closure;
      };
      const closures = new Map(
        chunks.map(chunk => [chunk.fileName, staticClosure(chunk.fileName)])
      );
      const reachedFrom = new Map<string, string[]>();
      for (const chunk of chunks)
        for (const file of new Set([...chunk.imports, ...chunk.dynamicImports]))
          reachedFrom.set(file, [...(reachedFrom.get(file) ?? []), chunk.fileName]);
      // What is surely fetched whenever a chunk's code runs; absent: not known yet. An entry, or a
      // chunk nothing in the bundle reaches, is sure of its own static imports only. The rest
      // start unknown and settle as the ways into them do (each step only removes chunks).
      const sure = new Map<string, Set<string>>();
      for (const chunk of chunks)
        if (chunk.isEntry || !reachedFrom.has(chunk.fileName))
          sure.set(chunk.fileName, closures.get(chunk.fileName)!);
      for (let changed = true; changed;) {
        changed = false;
        for (const chunk of chunks) {
          if (chunk.isEntry || !reachedFrom.has(chunk.fileName)) continue;
          const ways = reachedFrom.get(chunk.fileName)!.flatMap(file => sure.get(file) ?? []);
          if (!ways.length) continue;
          const next = new Set(closures.get(chunk.fileName));
          for (const file of ways[0]!) if (ways.every(way => way.has(file))) next.add(file);
          if (next.size !== sure.get(chunk.fileName)?.size) {
            sure.set(chunk.fileName, next);
            changed = true;
          }
        }
      }
      fetchedBefore = file => sure.get(file) ?? closures.get(file) ?? new Set();
      const entries = chunks.filter(chunk => chunk.isEntry).map(chunk => sure.get(chunk.fileName)!);
      loadedWithEntry = new Set(
        [...(entries[0] ?? [])].filter(file => entries.every(closure => closure.has(file)))
      );
    }
  };
  return {
    plugin,
    // Only the lists inside chunks (hostType 'js', the __vite__mapDeps maps). index.html's own
    // tags (hostType 'html') are the entry's static closure itself: they are what lets the browser
    // fetch those chunks in parallel instead of finding each level after parsing the one above it.
    resolveDependencies: (
      file: string,
      deps: string[],
      context?: { hostId?: string; hostType?: 'html' | 'js' }
    ) => {
      if (context?.hostType === 'html') return deps;
      const host = context?.hostId ? fetchedBefore(context.hostId) : new Set<string>();
      const kept = deps.filter(dep => !loadedWithEntry.has(dep) && !host.has(dep));
      // Only the imported chunk itself left: `import()` fetches it anyway, and Vite writes no
      // list for such an import either.
      return kept.length === 1 && kept[0] === file ? [] : kept;
    }
  };
}

/**
 * The activity widget's page (Finder widget), built after the site as a build of its own.
 *
 * The agent opens it at `/local/widget` inside its menu-bar window. As a second entry of the
 * site's build it shared chunks with the site, and the bundler re-cut the site's common chunks
 * around it: every Launch chunk gained an import (+71 B gzip on the Launch graph) though the site
 * never loads the widget. Built apart, the site's chunks stay exactly as they were; the widget
 * carries its own copy of React and the inventory, which costs nothing from localhost. Its files
 * go to `widget.html` and `widget-assets/`, outside the `assets/` the site's budget measures.
 */
function widgetPagePlugin(mode: string, revision: string): Plugin {
  let outDir = '';
  return {
    name: 'soty-widget-page',
    apply: 'build',
    configResolved(config) {
      outDir = path.resolve(config.root, config.build.outDir);
    },
    async closeBundle() {
      await build({
        configFile: false,
        root: import.meta.dirname,
        mode,
        envDir: '../..',
        publicDir: false,
        logLevel: 'warn',
        define: { 'import.meta.env.VITE_WEB_REVISION': JSON.stringify(revision) },
        plugins: [
          optimizeLocales.vite({ locales: ['en-US', 'en-GB', 'uk-UA'] }),
          compactLocalesPlugin(),
          react(),
          tailwindcss()
        ],
        build: {
          outDir,
          emptyOutDir: false,
          assetsDir: 'widget-assets',
          manifest: false,
          rollupOptions: { input: { widget: path.resolve(import.meta.dirname, 'widget.html') } }
        }
      });
    }
  };
}

const entryPreload = entryPreloadPlugin();

/** The beta's agent accepts only 127.0.0.1; a page opened by the other name stood without Soty. */
const betaHostPlugin = (mode: string): Plugin => ({
  name: 'soty-beta-host',
  apply: 'serve',
  configureServer(server) {
    if (mode !== 'beta') return;
    server.middlewares.use((request, response, next) => {
      const port = /^localhost:(\d+)$/.exec(request.headers.host ?? '')?.[1];
      if (!port || !request.headers.accept?.includes('text/html')) return next();
      response.writeHead(302, { Location: `http://127.0.0.1:${port}${request.url ?? '/'}` });
      response.end();
    });
  }
});

export default defineConfig(({ mode }) => ({
  plugins: [
    // Root's I18nProvider supports uk-UA and en-GB. React Aria uses en-US as
    // the English dictionary fallback; other bundled languages are unused.
    optimizeLocales.vite({ locales: ['en-US', 'en-GB', 'uk-UA'] }),
    compactLocalesPlugin(),
    react(),
    betaHostPlugin(mode),
    tailwindcss(),
    siteOriginPlugin(),
    staticPublicPagesPlugin(),
    widgetPagePlugin(mode, currentRevision()),
    entryPreload.plugin
  ],
  envDir: '../..',
  define: {
    'import.meta.env.VITE_WEB_REVISION': JSON.stringify(currentRevision()),
    // A literal, so a build without the side panel carries none of its code (`side-panel-flag.ts`).
    'import.meta.env.VITE_SIDE_PANEL': JSON.stringify(mode === 'beta'),
    // The beta's files host answers `/s/…`; any other build says so in its environment.
    ...(mode === 'beta' && { 'import.meta.env.VITE_PUBLIC_FILE_LINKS': '"on"' })
  },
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
    modulePreload: { resolveDependencies: entryPreload.resolveDependencies },
    rollupOptions: {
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
             * 094 — the knowledge guide's small modules, one chunk. Its lazy entries (the root,
             * the pins' layer, the popover and atlas, the menu's atlas, the account switch)
             * each share a different subset of them, and left alone every subset became a
             * chunk of a few hundred bytes. Only these modules, not what they import: the read
             * the shell makes (`knowledge-read.ts`) stays in the shell's chunk.
             */
            {
              name: 'knowledge',
              test: /[\\/](?:src[\\/]knowledge[\\/](?:knowledge-store|knowledge-marks|atlas-state|atlas|LazyKnowledge|KnowledgeRoot|KnowledgeGuidesSwitch|KnowledgeGlyph)\.tsx?|src[\\/]api[\\/]knowledge(?:-writes)?\.ts|shared[\\/](?:src|dist)[\\/]knowledge\.[jt]s)$/u,
              includeDependenciesRecursively: false,
              priority: 1
            },
            /*
             * lucide-react's icons, in two chunks. Each icon is its own tiny module and, left
             * alone, each shared by a different set of lazy entries became a chunk of a few
             * hundred bytes: dozens of requests on the first screen of a space. `icons-entry`
             * holds the library's runtime and the icons the entry's static imports use, so
             * the sign-in screen does not download the rest; `icons` holds every other icon.
             * Only the library's own modules are grouped, not what they import, and which
             * chunk imports which icon is unchanged, so the loading order is too.
             */
            {
              name: 'icons-entry',
              test: /node_modules[\\/]lucide-react[\\/]dist[\\/]esm[\\/](?:(?!icons[\\/])|icons[\\/](?:arrow-down|arrow-up|audio-lines|chevron-down|chevron-left|chevron-right|circle-alert|combine|dices|eye|folder|grip-vertical|key-round|lock|play|search|shrink|sliders-horizontal|triangle-alert|x)\.mjs$)/u,
              includeDependenciesRecursively: false,
              priority: 2
            },
            {
              name: 'icons',
              test: /node_modules[\\/]lucide-react[\\/]dist[\\/]esm[\\/]icons[\\/]/u,
              includeDependenciesRecursively: false,
              priority: 1
            },
            /*
             * The header's language switch stays out of the entry file (it used to be two
             * switches; the theme one is gone). The entry imports it statically anyway
             * (AuthScreens), and the bundler used to leave it in a shared chunk; once
             * PublicHomePage went lazy it folded it into `index-*.js`. The budget test
             * measures that one file and its base was taken with the switch outside it.
             * For loading nothing changes: the chunk is named in index.html's modulepreload.
             * The toast is here too: the switch says with it that a language did not load, and from
             * `space-small` it would bring the space's code to the sign-in screen.
             */
            {
              name: 'header-switches',
              test: /[\\/]src[\\/]components[\\/](?:LanguageFailure|LanguageSwitch|toast)\.tsx$/u,
              includeDependenciesRecursively: false,
              priority: 1
            },
            /*
             * 090 — the space's small modules, one chunk. A signed-in space draws the shell and
             * the explorer at once, and the pieces that come later (the trash, the selection
             * bar, a task, a launch, the palette) each share a different handful of the same
             * small modules with them — so the bundler gave every handful a file of its own:
             * thirty-nine chunks of one or two modules, each a request on the cold entry and a
             * wrapper around a few hundred bytes.
             *
             * What belongs here: a small module (under 3 kB) that loads only with a space and
             * always on its first screen. A module that is wanted outside a space does not —
             * it would drag this chunk onto a page that has no space. Nor does a module that a
             * chunk this one imports from imports back: `materials/download-material.ts` is
             * left out because the action registry's chunk reads it and holds an icon this chunk
             * draws, and the two files would load in a circle. Nor does a module somebody
             * imports on demand: sign-out fetches `useFolderResync.ts` and
             * `workspaceOperationJournal.ts` to clear what they remember, and from inside this
             * chunk that fetch would bring the chunk and everything it imports. Only these
             * modules, not what they import. `tests/space-core-chunk.test.ts` holds what this
             * must not break: the chunk stays out of the entry's static closure, nothing
             * imports it on demand, it is in no circle of static imports, and the explorer's
             * lazy pieces stay files of their own.
             */
            {
              name: 'space-core',
              test: /[\\/]src[\\/](?:analytics[\\/]file-attempt-errors|api[\\/]recovery|team[\\/](?:notFoundNotice|useScopedRefresh|useScopedRows)|team[\\/]catalog[\\/](?:housekeeping|useCatalogSearch|useMaterialActions|useVisibleSerialRead)|team[\\/]catalog-updater[\\/](?:CatalogGrowCount|analytics|captureCatalogMutationOwner|catalogCommandCoordinator|catalogCommandJournal|catalogRowActivity|updateSoty|useCatalogUpdater)|team[\\/]explorer[\\/](?:BulkTrashPanel|ExplorerProvider|KindIcon|TileHoverFrames|bulkTrashPanelShown|readSettle|selectionGestures|uploadVideoChoice|useSelectionDownload|useSelectionGestures)|team[\\/]labels[\\/]MaterialTags|team[\\/]launches[\\/]quickLaunchHost|team[\\/]materials[\\/]restore-batch|team[\\/]palette[\\/](?:keys|recent|shortcuts)|team[\\/]preview[\\/]useFreshAddress|team[\\/]processing[\\/]processScope|team[\\/]product-catalog[\\/](?:CatalogFeedAddress|useProductCountMax)|team[\\/]restitch[\\/](?:images|screens)|team[\\/]storage[\\/](?:SpaceStorageWarning|useSpaceStorage)|team[\\/]tasks[\\/](?:TaskStatusControl|useCreateTaskForThing)|team[\\/]workspace[\\/](?:mutationJournal|operationAnalytics)|team[\\/]workspace[\\/]restitch[\\/]restitch-row)\.tsx?$/u,
              includeDependenciesRecursively: false,
              priority: 1
            },
            /*
             * Everything a deletion needs, one chunk that comes when a file's menu opens: the
             * window, the catalogs it names, the erasing for good, a result taking the original's
             * place. The windows that ask it and
             * the trash each want a different part. Only these modules, not what they import.
             */
            {
              name: 'delete-window',
              test: /[\\/]src[\\/](?:api[\\/]space-deletion|team[\\/](?:DeleteItemsDialog|deleteForeverPreference|deletionEffect|explorer[\\/]originalsPlace|useErasedAlong))\.tsx?$/u,
              includeDependenciesRecursively: false,
              priority: 1
            },
            /*
             * How a launch and a batch of launches read, one chunk: the batch's model stands on the
             * presentation, the presentation on the stages, and nothing here on any other of ours. Who
             * wants the first loads the rest anyway.
             */
            {
              name: 'launch-reading',
              test: /[\\/]src[\\/]team[\\/]launches[\\/](?:durableBatchModel|launchPresentation|progress)\.ts$/u,
              includeDependenciesRecursively: false,
              priority: 1
            },
            /*
             * What the space's screens want of a team's pool, one chunk on demand
             * (`team/pool/pieces.ts`), with what the pool's own section and the catalog's window
             * share with it. The space's first screen keeps only the way here, in `space-small`.
             * Only these modules, not what they import.
             */
            {
              name: 'team-pool',
              test: /(?:[\\/]src[\\/](?:api[\\/]team-pool|team[\\/]pool[\\/](?:HelperField|MoreShare|PoolNews|PoolSettingsLink|RefusalRoom|ShareAsk|SpacePlanSection|pieces|poolMath|quotaRefusal|useHelperChoice|usePoolNews|usePoolWords|useTeamPool))|shared[\\/]dist[\\/]team[\\/]team-pool)\.(?:tsx?|js)$/u,
              includeDependenciesRecursively: false,
              priority: 1
            },
            /*
             * What the queue tools share around their files (the free-tools redesign), one chunk:
             * each piece is wanted by a different two or three of the tools. Only these modules.
             */
            {
              name: 'tool-bench',
              test: /[\\/]src[\\/](?:components[\\/](?:BatchBar|FileRow|batch-next|useSettingsOpen)|lib[\\/](?:use-tool-readiness|use-tool-state-read)|tools[\\/]FileList)\.tsx?$/u,
              includeDependenciesRecursively: false,
              priority: 1
            },
            /*
             * Leaves the entry always loads, which import nothing of ours: no circle to make. A dozen
             * other chunks want two or three of them, and each paid an import and a preload for every one.
             */
            {
              name: 'first-leaves',
              test: /(?:[\\/]src[\\/](?:api[\\/]recovery-installation|auth[\\/]sign-out-gate|lib[\\/](?:before-change|browser|feature-flags|fetch-activity|motion-registry))|shared[\\/]dist[\\/](?:release|stitcher|team[\\/](?:catalog-publication|contract|launches[\\/]naming)))\.(?:tsx?|js)$/u,
              includeDependenciesRecursively: false,
              priority: 1
            },
            /*
             * What nearly every part of a space reads first, and a visitor never does: whose cache
             * this is, what the person may do, a launch's defaults and what a search is. They import
             * only libraries, the shared contract, the leaves above and each other: `tariffs` stands between `access` and `recovery`, and
             * from a file of its own it made the two load in a circle.
             */
            {
              name: 'space-leaves',
              test: /(?:[\\/]src[\\/](?:credits[\\/]access|team[\\/]private-cache-scope)|shared[\\/]dist[\\/](?:media-file-names|team[\\/](?:catalog-search|launches[\\/]defaults|recovery|space-share-refusal|tariffs)))\.(?:ts|js)$/u,
              includeDependenciesRecursively: false,
              priority: 1
            },
            /*
             * The tools' registry, the way back after signing in, and the screens that survive a chunk
             * that did not load, one chunk of the entry. The bundler joined them by itself until a
             * lazy chunk wanted only the last of them: the split cost everybody's first screen a request.
             */
            {
              name: 'tool-registry',
              test: /[\\/]src[\\/]lib[\\/](?:healModuleCache|recoverable-lazy|redirects|tool-registry)\.tsx?$/u,
              includeDependenciesRecursively: false,
              priority: 1
            },
            /*
             * What the signed-in page keeps awake for updates and news, one chunk: the reload
             * watcher, who may take a candidate and the press that opens the news. The first screen
             * loads all three; the update window and the news want different pairs of them, and each
             * pair became a file of a few hundred bytes. Nothing they import imports them back.
             */
            {
              name: 'page-watch',
              test: /[\\/]src[\\/](?:lib[\\/]release-tester|updates[\\/](?:webAutoReload|whats-new[\\/]open))\.ts$/u,
              includeDependenciesRecursively: false,
              priority: 1
            },
            /* The home page's 2FA strip and a space's accounts draw the same code, one chunk. */
            {
              name: 'two-factor-code',
              test: /(?:[\\/]src[\\/]two-factor[\\/](?:clipboard|clock-skew|totp-clock)|shared[\\/]dist[\\/]totp)\.(?:ts|js)$/u,
              includeDependenciesRecursively: false,
              priority: 1
            },
            /*
             * The entry's small modules, one chunk. The sign-in screen's static closure had
             * a dozen files of a few hundred bytes to two kilobytes (the logo, the loader, the
             * modal, the theme and navigation helpers, the shared contract's small modules), each
             * a request before the first paint of any page.
             *
             * What belongs here: a module under 6 kB that the entry's static closure loads
             * always, and that nobody imports on demand. Only modules of the entry's own closure,
             * so the chunk adds nothing to what a visitor already downloads; no library code
             * (the libraries have chunks of their own). A module whose chunk is imported by
             * something this chunk imports is left out, or the two files would load in a circle.
             * Only these modules, not what they import.
             */
            {
              name: 'app-entry',
              test: /[\\/](?:src[\\/](?:api[\\/]entitlement-retirement|auth[\\/]session-liveness|components[\\/](?:EnvironmentBadge|Modal|SotyLoader|SotyLogo)|dictionaries|i18n|lib[\\/](?:acquisition|auto-crossfade|plural-rules|repaint|root-mark|theme))|shared[\\/]dist[\\/](?:))\.(?:tsx?|js)$/u,
              includeDependenciesRecursively: false,
              priority: 1
            },
            /*
             * The space's modules that sit between the small ones and the big route
             * chunks, one chunk. Opening a space downloaded sixty-odd shared files of a few
             * hundred bytes to thirty kilobytes, each shared by a different handful of the
             * lazy pieces; `space-core` took the smallest, this takes the rest of that band.
             *
             * What belongs here: a chunk of the space's static closure under 30 kB (raw) that
             * only a space wants — not the sign-in screen, and not the public pages (the pricing
             * page, the install page and the home page still import `lib/support`,
             * `lib/tariff-plans`, `lib/copy-site-link`, `InstallStepsMac` and
             * `native-app-updates`, which stay out) — and that no one imports on demand.
             * Modules whose chunk is imported by something this chunk imports are left out,
             * or the two files would load in a circle; so are the modules of the other groups.
             * Only these modules, not what they import. `tests/space-core-chunk.test.ts` holds
             * the same four rules for it as for `space-core`.
             */
            {
              name: 'space-small',
              test: /[\\/](?:src[\\/](?:AgentContext|agent-lock[\\/](?:AgentLockProvider|AgentLockedState)|analytics[\\/](?:errors|link|readiness|tools)|api[\\/](?:agent-link|assistant|event-stream|over-link|reconcile-queue|stream-client|useAgentEventStream|useSubresourceUrl)|components[\\/](?:ui[\\/](?:SidePanel|useSidePanelWidth)|ChunkFailedWindow|DropZone|ImageEmbeddingSection|InstallerDownload|LabeledSkeleton|LocalAppDialog|ReconnectAction|SettingsPanelHeader|StatusBadge|SupportDialog|UserAvatar|useIntakeHeight)|credits[\\/](?:CreditsButton|store)|format|lib[\\/](?:agent-mode|end-video-pool-session|install-handoff|layout-move|layoutFallback|link-loss|realtimeTopic|useMediaQuery|useSustained)|queue-ui|stitcher[\\/]api|studio[\\/](?:activity|availability|tools)|team[\\/](?:TeamContext|deletionAnswer|catalog[\\/](?:CatalogFreshness|FolderPicker|material-actions-client)|catalog-updater[\\/](?:LazyCatalogUpdaterDialog|backgroundSetupAnalytics)|catalogEventDomains|drive[\\/](?:BetaFolderPicker|BetaStorageNotice|DriveDataUseNotice|authorizationReturn|commercialDiagnostics|resumableUpload)|errors|explorer[\\/](?:ProcessPanel|agentQueueParts|cancel-until-heard|explorerCommands|moveCoordinator|queueFailure|r2ResultPictures|rowKinds|sort|tileRetry|trashTruth|useAgentQueue|useLocalRunProgress|useQueueHold|useQueueWait|useThumbnailSession|compressPlan)|labels[\\/](?:MaterialTagChips|TaskLabelChip|materialTagStore)|lobby[\\/](?:InvitationList|day-and-month|enter-space|invitation-answer|SpaceCard|SpaceRemovalDialog)|materials[\\/](?:actions|browser-download|download-material|file-operation-outcome|materialActionAnalytics|openLinks|OpenLinkMark|tail)|members[\\/]OwnershipTransferDialog|persistedView|pool[\\/](?:LazyPool|PoolSkeleton|RefusalAlert|refusal)|library[\\/](?:LibraryProcessingProvider|process-library-contract)|processing[\\/](?:AgentQueueProvider|agent-run|interrupted-run|useTeamOperation)|restitch[\\/](?:restitch-version|useRestitchPreparation)|routes|space-folder[\\/]useFolderMac|storage[\\/](?:loadPicker|spaceCache|spaceDerivatives|spaceHash|spaceSignals|spaceUpload|spaceUploadJournal)|tariffs[\\/](?:ContactAdminButton|TariffBanner|contactLinks|format|useSpaceAccess)|tasks[\\/](?:AttachmentGridMotion|TaskAttachmentPicker|taskAnalytics|taskAttachmentEvents|useCoalescedWrite)|useTeamRealtime|useWakeCatalogSync|workspace[\\/](?:SettingsSection|history-rules|restitch[\\/]useRestitchReadiness))|transcription[\\/](?:LanguageCombobox|language)|translation[\\/](?:TextVariantViews|TranslateLauncher|TranslationProgress|analytics|api|useTextVariants)|updates[\\/]openNativeAppUpdate)|shared[\\/]dist[\\/](?:lifecycle|team[\\/](?:ai-credits|assistant|space-storage-md5|transcript-translation)))\.(?:tsx?|js)$/u,
              includeDependenciesRecursively: false,
              priority: 1
            },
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

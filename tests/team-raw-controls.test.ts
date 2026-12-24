import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * Raw controls in the team workspace (070, FR-041; from 024 T137).
 *
 * Every `<button>`, `<input>`, `<select>` and `<textarea>` written by hand
 * under `apps/web/src/team/` is a control that draws its own focus ring, its
 * own height and its own disabled look — the reason two buttons side by side
 * did not line up. The inventory has one of each.
 *
 * **A gate since 070 T065.** It ran in report mode while the screens moved to
 * the inventory one phase at a time; from T065 one raw control outside
 * `ALLOWED` fails the suite.
 */

/**
 * Raw on purpose, each with its reason. An entry names the file and how many
 * raw controls it may hold — one more `<button>` than that still fails.
 */
const ALLOWED: Record<string, { count: number; reason: string }> = {
  // The schedule picker's cadence tiles, its custom tile, the weekday keys and the time
  // field's clock, as the owner drew them: `SegmentedControl` drew the tiles as a cramped
  // strip, and the owner asked for the tiles back (070, phase 9д).
  'apps/web/src/team/catalog-updater/UpdaterIntervalPicker.tsx': {
    count: 4,
    reason: "the owner's schedule tiles and weekday keys (070 findings, phase 9д)"
  },
  // «Кошик» under the folder tree is a row of that tree: the same height, hover and focus as
  // «Усі файли» and the folders above it, and a place files are dropped on (090, FR-029). The
  // tree's rows are native buttons for the same reason — the inventory `Button` brings its own
  // height, and React Aria's press handling sits between the row and the native drag events.
  'apps/web/src/team/explorer/FolderTree.tsx': {
    count: 1,
    reason: 'the trash row under the tree: a drop target shaped like the tree rows beside it (090)'
  },
  // A launch-name block is a sortable item: dnd-kit's pointer sensor takes the drag from the
  // element's own pointerdown, and React Aria's press handling on the inventory `Button`
  // stops that event, so a block drawn as `Button` cannot be dragged (079, name templates).
  'apps/web/src/team/launches/LaunchNameSettings.tsx': {
    count: 1,
    reason: 'a sortable name-template block dragged by dnd-kit (079, name templates)'
  },
  // An address chip inside a brief's text on a task card: it sits in a line of running text
  // and is as tall as that line (089, b111ff5a7); the inventory `Button` brings its own
  // height and would push the line apart. The same chip in the editor is a DOM node, not JSX.
  'apps/web/src/team/tasks/TaskNoteEditor.tsx': {
    count: 1,
    reason: "an inline address chip as tall as the brief's text line (089)"
  }
};

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TEAM = path.join(ROOT, 'apps/web/src/team');
/** A path from the repository root with `/`, as the allowlists spell it, on Windows too. */
const fromRoot = (file: string) => path.relative(ROOT, file).split(path.sep).join('/');
const RAW = /<(button|input|select|textarea)(?=[\s/>])/gu;

/** Comments go first: prose that names `<button>` is not a button. */
function withoutComments(source: string): string {
  return source
    .replace(/\{\s*\/\*[\s\S]*?\*\/\s*\}/gu, match => match.replace(/[^\n]/gu, ' '))
    .replace(/\/\*[\s\S]*?\*\//gu, match => match.replace(/[^\n]/gu, ' '))
    .replace(
      /(^|[^:'"`])\/\/[^\n]*/gu,
      (match, lead: string) => lead + ' '.repeat(match.length - lead.length)
    );
}

type RawControl = { file: string; line: number; element: string };

function rawControls(source: string, file = '<source>'): RawControl[] {
  const clean = withoutComments(source);
  const found: RawControl[] = [];
  for (const match of clean.matchAll(RAW)) {
    const line = clean.slice(0, match.index).split('\n').length;
    found.push({ file, line, element: match[1]! });
  }
  return found;
}

function sources(directory: string, pattern = /\.tsx$/u): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) return sources(full, pattern);
    return pattern.test(entry.name) ? [full] : [];
  });
}

describe('raw controls under team/', () => {
  it('finds each of the four, and not the inventory or prose', () => {
    const sample = [
      '<button type="button">a</button>',
      '<input value="" />',
      '<select>',
      '<textarea\n  rows={2}\n/>',
      '<Button>inventory</Button>',
      '<buttonish />',
      '/* a <button> in a comment */',
      '{/* <input> in JSX prose */}',
      '// <select> after a slash'
    ].join('\n');
    expect(rawControls(sample).map(control => control.element)).toEqual([
      'button',
      'input',
      'select',
      'textarea'
    ]);
  });

  it('has none outside the allowlist', () => {
    const found = sources(TEAM).flatMap(file =>
      rawControls(readFileSync(file, 'utf8'), fromRoot(file))
    );
    const byFile = new Map<string, RawControl[]>();
    for (const control of found) {
      byFile.set(control.file, [...(byFile.get(control.file) ?? []), control]);
    }
    const unexpected = [...byFile].filter(
      ([file, controls]) => controls.length > (ALLOWED[file]?.count ?? 0)
    );
    const report = unexpected
      .sort((a, b) => b[1].length - a[1].length)
      .map(
        ([file, controls]) =>
          `  ${controls.length}  ${file}  ${controls.map(c => `${c.line}:${c.element}`).join(' ')}`
      )
      .join('\n');
    expect(unexpected, `raw controls under team/:\n${report}`).toEqual([]);
    // The scan has to be looking at something for its silence to mean anything.
    expect(sources(TEAM).length).toBeGreaterThan(50);
  });

  it('keeps the allowlist honest: every entry still has its raw controls', () => {
    for (const [file, { count }] of Object.entries(ALLOWED)) {
      const found = rawControls(readFileSync(path.join(ROOT, file), 'utf8'), file);
      expect(found.length, `${file} — drop or lower its allowlist entry`).toBe(count);
    }
  });
});

/**
 * The same fence around the rest of the web app (070 T035–T038, phase 9г): the tools, the
 * cabinet, the shell. `components/ui/` is the inventory itself and `team/` has its own gate
 * above. The survivors, each with its reason.
 */
const OUTSIDE_TEAM_ALLOWED: Record<string, { count: number; reason: string }> = {
  'apps/web/src/auth/AuthScreens.tsx': {
    count: 1,
    reason: "Google's sign-in button, drawn to Google's brand rules"
  },
  'apps/web/src/landing-viewer/internal/GalleryIconButton.tsx': {
    count: 1,
    reason: "the landing viewer toolbar's own control set (findings, phase 9г)"
  },
  // A block on the Studio's strip is grabbed and dragged along it with the pointer (pointer
  // capture from `pointerdown`) and nudged with the arrow keys. React Aria's press handling owns
  // `pointerdown`, the same reason as the colour tag in `team/`.
  'apps/web/src/studio/timeline/Clip.tsx': {
    count: 1,
    reason: 'a block on the strip, dragged with pointer capture'
  },
  'apps/web/src/studio/timeline/Phrases.tsx': {
    count: 1,
    reason: 'hundreds of phrases on the strip'
  },
  'apps/web/src/studio/montage/ClipsPanel.tsx': {
    count: 1,
    reason: "a clip's picture as a tile"
  },
  'apps/web/src/studio/montage/CaptionList.tsx': {
    count: 1,
    reason: 'hundreds of lines of captions'
  },
  // A whole row that opens or picks what it shows: a person, a date, an amount and a state in the
  // columns of the list, or a code and its count. The inventory `Button` puts everything in one
  // label with its own height, so the columns of the rows would not line up.
  'apps/web/src/pages/admin/ReferralsAdmin.tsx': {
    count: 2,
    reason: 'a row of the requests and a row of the partners, each with four columns'
  },
  'apps/web/src/referral/Codes.tsx': {
    count: 2,
    reason: 'the heading that folds the earlier codes, and an earlier code as a row to pick'
  },
  // The live demos on the open start page (src/start). They are drawings of the tools and of the
  // space, smaller than the real controls, redrawn on every frame of their story and copied as
  // plain DOM when a tab changes: a copy of a React Aria control would repeat its ids. They also
  // load before anyone signs in, so they carry no component library with them.
  'apps/web/src/start/CatalogsScene.tsx': { count: 1, reason: 'start page demo: a tick' },
  'apps/web/src/start/FilesScene.tsx': { count: 1, reason: 'start page demo: a task state' },
  'apps/web/src/start/LandingScene.tsx': { count: 1, reason: 'start page demo: the headline' },
  'apps/web/src/start/LaunchesScene.tsx': { count: 1, reason: 'start page demo: a creative' },
  'apps/web/src/start/Showcase.tsx': { count: 2, reason: 'start page demo: the ticks of the list' },
  'apps/web/src/start/ShowcasePreview.tsx': {
    count: 6,
    reason: 'start page demo: the previewer, its pages and its search'
  },
  'apps/web/src/start/SwapTabs.tsx': { count: 1, reason: 'start page demo: a tab over the stage' },
  'apps/web/src/start/scene-kit.tsx': { count: 1, reason: 'start page demo: the scene button' },
  'apps/web/src/start/showcase-kit.tsx': {
    count: 3,
    reason: "start page demo: the tools' button, icon button and drop zone"
  },
  'apps/web/src/updates/whats-new/WhatsNew.tsx': {
    count: 1,
    reason: 'the dots beside the scenes: a 9px mark, with no label and no face of a button'
  },
  // The navigation prototypes under `/design/nav` (development only: `import.meta.env.DEV`,
  // mock data, never in a production bundle). Their icon-only controls are the inventory's
  // `IconButton`. What is left here is a row with words in the shell's own navigation — the
  // space with its name, the search and command fields, a row of the lower block, «Ще» among
  // the tabs, a menu row — and it stands in a list of `<a>` rows it has to match in height,
  // hover and focus; the inventory `Button` brings its own height and wraps its label. They are
  // mock-ups for the owner to choose from: the chosen shell is rebuilt in `team/workspace/` on
  // the inventory, and these entries go with the prototypes.
  'apps/web/src/dev/nav/shared/identity.tsx': {
    count: 1,
    reason: 'nav prototype (dev only): the stack of avatars as one pressable row'
  },
  'apps/web/src/dev/nav/shared/menu.tsx': {
    count: 1,
    reason: 'nav prototype (dev only): a menu row shaped like the link rows beside it'
  },
  'apps/web/src/dev/nav/variants/ShellA.tsx': {
    count: 4,
    reason:
      'nav prototype (dev only): the space, search and person rows and a row that opens a panel, among link rows'
  },
  'apps/web/src/dev/nav/variants/ShellB.tsx': {
    count: 2,
    reason: 'nav prototype (dev only): the space and the search field in the bar, each with words'
  },
  'apps/web/src/dev/nav/variants/ShellC.tsx': {
    count: 2,
    reason:
      'nav prototype (dev only): the command field in the top bar, and «Ще» as a cell of the rail'
  },
  'apps/web/src/dev/nav/variants/b-tabs.tsx': {
    count: 1,
    reason: 'nav prototype (dev only): «Ще» as one of the tab row'
  }
};

describe('raw controls outside team/ and the inventory', () => {
  const WEB = path.join(ROOT, 'apps/web/src');
  const outside = sources(WEB).filter(
    file =>
      !file.startsWith(path.join(WEB, 'team') + path.sep) &&
      !file.startsWith(path.join(WEB, 'components/ui') + path.sep)
  );

  it('has none outside the allowlist', () => {
    const unexpected = outside
      .map(file => ({
        file: fromRoot(file),
        controls: rawControls(readFileSync(file, 'utf8'))
      }))
      .filter(({ file, controls }) => controls.length > (OUTSIDE_TEAM_ALLOWED[file]?.count ?? 0))
      .map(
        ({ file, controls }) =>
          `  ${controls.length}  ${file}  ${controls.map(c => `${c.line}:${c.element}`).join(' ')}`
      );
    expect(unexpected, `raw controls outside team/:\n${unexpected.join('\n')}`).toEqual([]);
    expect(outside.length).toBeGreaterThan(100);
  });

  it('keeps its allowlist honest', () => {
    for (const [file, { count }] of Object.entries(OUTSIDE_TEAM_ALLOWED)) {
      const found = rawControls(readFileSync(path.join(ROOT, file), 'utf8'), file);
      expect(found.length, `${file} — drop or lower its allowlist entry`).toBe(count);
    }
  });
});

/**
 * The other two counts of SC-002 (070 T065): the pre-021 shim is gone, and so
 * is the `data-tip` attribute `HintLayer` replaced. Both stay gone.
 */
describe('the shim and data-tip under apps/web/src', () => {
  const WEB = path.join(ROOT, 'apps/web/src');
  const code = sources(WEB, /\.(ts|tsx)$/u).map(file => ({
    file: fromRoot(file),
    source: withoutComments(readFileSync(file, 'utf8'))
  }));

  it('has no components/ui.tsx: `components/ui` is the inventory', () => {
    // With the file back, `components/ui` would resolve to it before the
    // directory's index — the two generations side by side again.
    expect(existsSync(path.join(WEB, 'components/ui.tsx'))).toBe(false);
    expect(code.length).toBeGreaterThan(200);
  });

  it('writes no data-tip', () => {
    const found = code.filter(({ source }) => /data-tip\b/u.test(source)).map(({ file }) => file);
    expect(found).toEqual([]);
  });
});

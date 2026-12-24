import {
  ArrowLeft,
  ArrowRight,
  Ban,
  FolderOpen,
  Image,
  LayoutDashboard,
  LayoutGrid,
  Monitor,
  RefreshCw,
  Smartphone,
  X
} from 'lucide-react';
import { Fragment, useLayoutEffect, useRef, type ReactNode } from 'react';
import { cx } from './scene-kit';
import { Action, DropZone, Tool, Track, type Change, type Say, type Words } from './showcase-kit';
import { isBusy, pages, type Row, type Story } from './showcase-story';

/** Every example page has its own pair of colours: the accent and the light ground. */
const COLOURS = [
  ['#ffb51b', '#ffebc4'],
  ['#34d058', '#e2f6e3'],
  ['#f472b6', '#fde6f1'],
  ['#6ba5ee', '#e4eefc'],
  ['#a98bf5', '#eee7fd'],
  ['#22d3ee', '#def6fa'],
  ['#f5826b', '#fde8e3'],
  ['#d99a1f', '#fdf3d7']
] as const;
const INK = '#333';
const TEXT = '#888';
const BLOCK = '#eee';
const HEAD = '#232323';

type Box = readonly [x: number, y: number, w: number, h: number, round: number, fill: string];

function boxes(phone: boolean, accent: string, ground: string): readonly Box[] {
  return phone
    ? [
        [0, 0, 300, 44, 0, HEAD],
        [16, 14, 70, 16, 3, accent],
        [0, 44, 300, 300, 0, ground],
        [24, 64, 252, 130, 10, accent],
        [24, 214, 220, 24, 4, INK],
        [24, 250, 170, 12, 3, TEXT],
        [24, 284, 130, 36, 6, accent],
        [24, 366, 252, 60, 8, BLOCK],
        [24, 440, 252, 60, 8, BLOCK]
      ]
    : [
        [0, 0, 880, 56, 0, HEAD],
        [36, 18, 110, 20, 4, accent],
        [0, 56, 880, 330, 0, ground],
        [60, 130, 380, 38, 5, INK],
        [60, 186, 290, 16, 4, TEXT],
        [60, 238, 160, 46, 8, accent],
        [530, 100, 280, 240, 14, accent],
        [60, 430, 230, 110, 10, BLOCK],
        [325, 430, 230, 110, 10, BLOCK],
        [590, 430, 230, 110, 10, BLOCK]
      ];
}

function Page({ index, phone, zoom = 75 }: { index: number; phone: boolean; zoom?: number }) {
  const [accent, ground] = COLOURS[index % COLOURS.length] ?? COLOURS[0];
  return (
    <span className={cx('show-page', phone && 'is-phone')} style={{ zoom: zoom / 75 }}>
      <svg viewBox={phone ? '0 0 300 520' : '0 0 880 560'} aria-hidden="true">
        {boxes(phone, accent, ground).map(([x, y, width, height, rx, fill], at) => (
          <rect key={at} x={x} y={y} width={width} height={height} rx={rx} fill={fill} />
        ))}
      </svg>
    </span>
  );
}

function Choice({
  label,
  hidden,
  children
}: {
  label: string;
  hidden?: boolean;
  children: ReactNode;
}) {
  return (
    <div className={cx('show-seg', hidden && 'is-hidden')} role="group" aria-label={label}>
      {children}
    </div>
  );
}

/** The folder of landing pages: a grid of pictures being drawn, or one page up close. */
export function ShowcasePreview({
  story,
  word,
  total,
  calm,
  change,
  say
}: {
  story: Story;
  word: Words;
  total: string;
  calm: boolean;
  change: Change;
  say: Say;
}) {
  const { rows, current, grid, phone, zoom, query, shown } = story;
  const stage = useRef<HTMLDivElement>(null);
  const looked = useRef({ current, phone, zoom, grid });

  useLayoutEffect(() => {
    const was = looked.current;
    looked.current = { current, phone, zoom, grid };
    const page = stage.current?.querySelector<HTMLElement>(':scope > .show-page');
    if (!page?.animate) return;
    if (was.zoom !== zoom)
      page.animate(
        [
          { transformOrigin: 'top center', transform: `scale(${was.zoom / zoom})` },
          { transformOrigin: 'top center', transform: 'none' }
        ],
        { duration: 240, easing: 'ease-out' }
      );
    else if (was.current !== current || was.phone !== phone || was.grid !== grid)
      page.animate(
        [
          { opacity: 0.25, transform: 'translateY(8px)' },
          { opacity: 1, transform: 'none' }
        ],
        { duration: 240, easing: 'ease-out' }
      );
  }, [current, phone, zoom, grid]);

  const render = (now: Story) => {
    now.rows = pages();
    now.empty = false;
    now.lead = 0.2;
    now.shown = 0;
    now.query = '';
    now.current = 0;
  };
  if (story.empty)
    return (
      <>
        <DropZone
          title={word('landingGalleryDropTitle')}
          formats={word('previewFormats')}
          big={word('landingGalleryOpenFolder')}
          onDrop={own => (own ? say('ownFile') : change(render))}
        />
        <section className="show-card show-spaces">
          <b>{word('accountSpacesTitle')}</b>
          {(['launchesCreatives', 'space2', 'space3'] as const).map(space => (
            <Action key={space} Icon={LayoutDashboard} tone="small" onClick={() => change(render)}>
              {word(space)}
            </Action>
          ))}
        </section>
      </>
    );

  const ready = rows.filter(row => row.phase === 'done').length;
  const busy = rows.filter(isBusy).length;
  const stopped = rows.some(row => row.phase === 'stop');
  const found = (row: Row) => row.name.includes(query.trim().toLowerCase());
  const state = (row: Row) =>
    row.phase === 'run'
      ? 'landingGalleryStatusRendering'
      : row.phase === 'stop'
        ? 'stitcherCancelled'
        : 'landingGalleryStatusQueued';
  const turn = (way: number) =>
    change(now => {
      now.current = (now.current + way + now.rows.length) % now.rows.length;
    });
  const look = (index: number) =>
    change(now => {
      now.current = index;
      now.grid = false;
    });
  const waiting = (row: Row) => (
    <span className={cx('show-waiting', phone && 'is-phone')}>
      {word(state(row))}
      <Track value={row.p} label={row.name} />
    </span>
  );
  const shownRow = rows[current];

  return (
    <>
      <section className="show-card show-bar">
        <div className="show-bar-row is-whole">
          <Tool Icon={ArrowLeft} label={word('previous')} onClick={() => turn(-1)} />
          <b className="show-place">{word('of', { n: current + 1, all: rows.length })}</b>
          <Tool Icon={ArrowRight} label={word('next')} onClick={() => turn(1)} />
          <div className="show-counts">
            <span>{total}</span>
            {busy > 0 && <span className="is-busy">{word('working', { n: busy })}</span>}
            <span className="is-done">{word('finished', { n: ready })}</span>
          </div>
          <span className="show-gap" />
          <Choice label={word('landingGalleryZoom')} hidden={grid}>
            {([-25, 0, 25] as const).map(by => (
              <button
                key={by}
                type="button"
                aria-label={by ? word(by < 0 ? 'zoomOut' : 'zoomIn') : undefined}
                title={by ? undefined : word('landingGalleryFitWidth')}
                onClick={() =>
                  change(now => {
                    now.zoom = by ? Math.min(150, Math.max(25, now.zoom + by)) : 75;
                  })
                }
              >
                {by ? (by < 0 ? '−' : '+') : word('percent', { n: zoom })}
              </button>
            ))}
          </Choice>
          <Choice label={word('teamExplorerViewLabel')}>
            {([false, true] as const).map(all => {
              const Icon = all ? LayoutGrid : Image;
              const name = word(all ? 'landingGalleryViewGrid' : 'landingGalleryViewSingle');
              return (
                <button
                  key={name}
                  type="button"
                  aria-label={name}
                  title={name}
                  aria-pressed={grid === all}
                  onClick={() =>
                    change(now => {
                      now.grid = all;
                    })
                  }
                >
                  <Icon aria-hidden="true" />
                </button>
              );
            })}
          </Choice>
          <Choice label={word('teamLandingViewerDevice')}>
            {([false, true] as const).map(small => {
              const Icon = small ? Smartphone : Monitor;
              return (
                <button
                  key={String(small)}
                  type="button"
                  aria-pressed={phone === small}
                  onClick={() =>
                    change(now => {
                      now.phone = small;
                    })
                  }
                >
                  <Icon aria-hidden="true" />
                  {word(small ? 'landingEditorPhone' : 'landingEditorDesktop')}
                </button>
              );
            })}
          </Choice>
          {busy > 0 ? (
            <Action
              Icon={Ban}
              tone="danger"
              onClick={() =>
                change(now => {
                  for (const row of now.rows) if (isBusy(row)) row.phase = 'stop';
                })
              }
            >
              {word('batchStop')}
            </Action>
          ) : (
            <Action
              Icon={RefreshCw}
              tone="main"
              onClick={() => {
                change(render);
                if (calm) say('teamTaskStatusDone');
              }}
            >
              {word('landingGalleryRefreshFolder')}
            </Action>
          )}
          <Tool
            Icon={FolderOpen}
            label={word('landingGalleryChooseAnother')}
            onClick={() =>
              change(now => {
                now.empty = true;
              })
            }
          />
        </div>
        <div className="show-sum">
          <span>{word('of', { n: ready, all: rows.length })}</span>
          <Track value={shown} label={word('landingOverallProgress')} />
          <span className="show-percent">
            {stopped && !busy
              ? word('stitcherCancelled')
              : word('percent', { n: Math.floor(shown) })}
          </span>
        </div>
      </section>
      <section className="show-view">
        <nav className="show-card show-side" aria-label={word('landings')}>
          <input
            type="search"
            placeholder={word('catalogImagesSearch')}
            aria-label={word('landingGallerySearch')}
            value={query}
            onChange={event => {
              const { value } = event.target;
              change(now => {
                now.query = value;
              });
            }}
          />
          {rows.map((row, index) => (
            <Fragment key={row.name}>
              {index % 4 === 0 && rows.slice(index, index + 4).some(found) && (
                <h3>{word(index ? 'group2' : 'group1')}</h3>
              )}
              <button
                type="button"
                hidden={!found(row)}
                aria-current={index === current}
                onClick={() => look(index)}
              >
                <FolderOpen aria-hidden="true" />
                <span>{row.name}</span>
                {row.phase === 'done' ? (
                  <i role="img" aria-label={word('teamTaskStatusDone')} />
                ) : (
                  <small>{word(state(row))}</small>
                )}
              </button>
            </Fragment>
          ))}
        </nav>
        <div ref={stage} className="show-card show-stage">
          {!rows.some(found) ? (
            <div className="show-nothing">
              <b>{word('landingGallerySearchEmpty')}</b>
              <Action
                Icon={X}
                tone="small"
                onClick={() =>
                  change(now => {
                    now.query = '';
                  })
                }
              >
                {word('catalogUpdaterClearSearch')}
              </Action>
            </div>
          ) : grid ? (
            <div className="show-grid">
              {rows.map((row, index) => (
                <button
                  key={row.name}
                  type="button"
                  hidden={!found(row)}
                  aria-current={index === current}
                  onClick={() => look(index)}
                >
                  {row.phase === 'done' ? <Page index={index} phone={phone} /> : waiting(row)}
                  <b>{row.name}</b>
                </button>
              ))}
            </div>
          ) : shownRow?.phase === 'done' ? (
            <Page index={current} phone={phone} zoom={zoom} />
          ) : (
            shownRow && waiting(shownRow)
          )}
        </div>
      </section>
    </>
  );
}

import { Copy, Monitor, Pause, Smartphone, Upload } from 'lucide-react';
import type { ReactNode } from 'react';
import { Badges, Bar, cx, Picture, type PictureName } from './kit';
import type { ShowWord, ShowWords } from './show-words';
import type { ToolShowId } from './stories';

type Row = {
  file: string;
  still: PictureName;
  detail: ReactNode;
  thumb?: ReactNode;
  work: ReactNode;
};

/** The list every queueing tool shares: the drop zone, the summary and four files. */
function Queue({
  words,
  drop,
  count,
  working,
  rows
}: {
  words: ShowWords;
  drop: string;
  count: string;
  working: string;
  rows: readonly Row[];
}) {
  return (
    <div className="hs-queue">
      <div className="hs-drop">
        <Upload />
        <b>{drop}</b>
      </div>
      <div className="hs-sum">
        <span className="hs-count">
          <b>{count}</b>
          <span className="hs-amber">
            <span data-part="busy">0</span> {words.inWork}
          </span>
          <span className="hs-good">
            <span data-part="ready">4</span> {words.ready}
          </span>
        </span>
        <span className="hs-button">
          <Pause />
          {words.pause}
        </span>
        <Bar part="all" />
        <span className="hs-percent" data-part="percent">
          100 %
        </span>
      </div>
      {rows.map(({ file, still, detail, thumb, work }) => (
        <div key={file} className="hs-row" data-part="row">
          <i className="hs-edge" data-part="edge" />
          <span className="hs-thumb">{thumb ?? <Picture name={still} />}</span>
          <div className="hs-name">
            <span className="hs-title">
              <b>{file}</b>
              <Badges queued={words.queued} working={working} done={words.done} />
            </span>
            <small>{detail}</small>
          </div>
          <div className="hs-work">{work}</div>
        </div>
      ))}
    </div>
  );
}

/** A bar while the file is worked on, then what it weighed and what it weighs. */
function Lighter({
  words,
  from,
  to,
  less
}: {
  words: ShowWords;
  from: number;
  to: number;
  less: number;
}) {
  return (
    <>
      <div className="hs-run" data-part="run">
        <Bar part="bar" />
        <span className="hs-percent" data-part="share">
          100 %
        </span>
      </div>
      <div className="hs-result" data-part="result">
        <s>
          {from} {words.mb}
        </s>
        <b>
          {to} {words.mb}
        </b>
        <em>−{less} %</em>
      </div>
    </>
  );
}

function Compress({ words }: { words: ShowWords }) {
  const rows = [
    ['dune', 'pustelia-01.mp4', '0:42', 148, 43, 71],
    ['watch', 'watch-02.mp4', '1:01', 212, 66, 69],
    ['coffee', 'coffee-03.mp4', '0:28', 96, 33, 66],
    ['aurora', 'aurora-04.mp4', '0:50', 184, 52, 72]
  ] as const;
  return (
    <Queue
      words={words}
      drop={words.dropVideo}
      count={words.fourFiles}
      working={words.compressing}
      rows={rows.map(([still, file, length, from, to, less]) => ({
        file,
        still: `stills/${still}`,
        detail: `1080×1920 · ${length}`,
        work: <Lighter words={words} from={from} to={to} less={less} />
      }))}
    />
  );
}

/** How many frames of the video stand between the two screens. */
const FRAMES = [0, 1, 2, 3, 4, 5, 6];

function Cover({ words }: { words: ShowWords }) {
  const rows = [
    ['ocean', 'ocean-01.mp4', '0:42', 'phones', 'cream'],
    ['city', 'city-02.mp4', '1:01', 'coffee', 'citrus'],
    ['silk', 'silk-03.mp4', '0:28', 'watch', 'serum'],
    ['dune', 'pustelia-04.mp4', '0:50', 'citrus', 'phones']
  ] as const;
  return (
    <Queue
      words={words}
      drop={words.dropVideo}
      count={words.fourFiles}
      working={words.stitching}
      rows={rows.map(([still, file, length, old, fresh]) => {
        const screen = (
          <span className="hs-swap">
            <Picture name={`stills/${old}`} />
            <Picture name={`stills/${fresh}`} part="screen" />
          </span>
        );
        return {
          file,
          still: `stills/${still}`,
          detail: `1080×1920 · ${length}`,
          work: (
            <div className="hs-film">
              {screen}
              <span className="hs-frames">
                {FRAMES.map(frame => (
                  <Picture key={frame} name={`stills/${still}`} />
                ))}
                <i className="hs-scan" data-part="scan" />
              </span>
              {screen}
            </div>
          )
        };
      })}
    />
  );
}

const STROKES = Array.from({ length: 44 }, (_, index) => index);

/** One file's sound; `row` gives each file a wave of its own. */
function Wave({ row, part }: { row: number; part?: string }) {
  return (
    <span className={cx(part !== undefined && 'is-heard')} data-part={part}>
      {STROKES.map(index => {
        const swing = Math.sin(index * 0.9 + row * 2) * Math.sin(index * 0.37 + row);
        return <i key={index} style={{ height: `${Math.round(18 + 78 * Math.abs(swing))}%` }} />;
      })}
    </span>
  );
}

function Transcribe({ words }: { words: ShowWords }) {
  const rows = [
    [
      'cream',
      'krem-tr.mp4',
      '0:42',
      'turkish',
      'Merhaba, bugün size yeni kremimizi tanıtmak istiyorum.'
    ],
    ['watch', 'zegarek-pl.mp4', '1:01', 'polish', 'Ten zegarek noszę codziennie od roku.'],
    ['coffee', 'cafe-es.mp4', '0:28', 'spanish', 'El café de la mañana me sabe mucho mejor.'],
    ['phones', 'cuffie-it.mp4', '0:50', 'italian', 'Le ascolto ogni giorno mentre lavoro.']
  ] as const;
  return (
    <Queue
      words={words}
      drop={words.dropAudio}
      count={words.fourFiles}
      working={words.transcribing}
      rows={rows.map(([still, file, length, language, text], row) => ({
        file,
        still: `stills/${still}`,
        detail: `${words[language]} · ${length}`,
        work: (
          <>
            <div className="hs-wave" data-part="wave">
              <Wave row={row} />
              <Wave row={row} part="heard" />
            </div>
            <div className="hs-text">
              <p data-part="line" data-text={text}>
                {text}
              </p>
              <span className="hs-button is-small" data-part="copy">
                <Copy />
              </span>
            </div>
          </>
        )
      }))}
    />
  );
}

/** A landing seen from afar: its picture, a few lines and a button. */
function Page({ still, wide }: { still: string; wide?: boolean }) {
  return (
    <span className={cx('hs-page', wide && 'is-wide')}>
      <Picture name={`stills/${still}`} />
      <u />
      <u />
      <em />
      <u />
      <u />
      <u />
    </span>
  );
}

function Landopt({ words }: { words: ShowWords }) {
  const rows = [
    ['serum', 'serum-promo', 6, 1, 31, 9, 71],
    ['watch', 'watch-sale', 9, 0, 18, 4, 78],
    ['cream', 'cream-story', 12, 2, 64, 21, 67],
    ['phones', 'phones-quiz', 5, 1, 27, 8, 70]
  ] as const;
  const inside = (images: number, videos: number) =>
    `${images} ${words.images}` +
    (videos ? `, ${videos} ${videos > 1 ? words.videos : words.video}` : '');
  return (
    <Queue
      words={words}
      drop={words.dropLanding}
      count={words.fourLandings}
      working={words.optimizing}
      rows={rows.map(([still, file, images, videos, from, to, less]) => ({
        file,
        still: `stills/${still}`,
        detail: inside(images, videos),
        thumb: <Page still={still} />,
        work: <Lighter words={words} from={from} to={to} less={less} />
      }))}
    />
  );
}

function Landview({ words }: { words: ShowWords }) {
  const pages = [
    ['serum', 'promo-a'],
    ['cream', 'promo-b'],
    ['watch', 'sale-1'],
    ['phones', 'sale-2'],
    ['citrus', 'quiz-1'],
    ['coffee', 'review-1'],
    ['ocean', 'story-1'],
    ['silk', 'story-2']
  ] as const;
  return (
    <div className="hs-queue is-gallery">
      <div className="hs-sum">
        <span className="hs-count">
          <b>{words.eightLandings}</b>
          <span className="hs-good">
            <span data-part="ready">8</span> {words.ready}
          </span>
        </span>
        <span className="hs-switch">
          <i data-part="knob" />
          <span>
            <Monitor />
            <b>{words.desktop}</b>
          </span>
          <span>
            <Smartphone />
            <b>{words.phone}</b>
          </span>
        </span>
        <Bar part="all" />
      </div>
      <div className="hs-grid">
        {pages.map(([still, name]) => (
          <div key={name} className="hs-card">
            <div className="hs-view">
              <span className="hs-wait" data-part="wait">
                <i data-part="waitBar" />
              </span>
              <span className="hs-desk" data-part="desk">
                <Page still={still} wide />
              </span>
              <span className="hs-phone" data-part="phone">
                <Page still={still} />
              </span>
            </div>
            <small>{name}</small>
          </div>
        ))}
      </div>
    </div>
  );
}

/** Each tool's show, the picture of the cell it opens from, and its words. */
export const TOOL_VIEWS: Readonly<
  Record<
    ToolShowId,
    {
      View: (props: { words: ShowWords }) => ReactNode;
      seed: PictureName;
      name: ShowWord;
      line: ShowWord;
      alt: ShowWord;
    }
  >
> = {
  compress: {
    View: Compress,
    seed: 'stills/dune',
    name: 'compress',
    line: 'compressLine',
    alt: 'compressAlt'
  },
  cover: {
    View: Cover,
    seed: 'stills/cream',
    name: 'cover',
    line: 'coverLine',
    alt: 'coverAlt'
  },
  transcribe: {
    View: Transcribe,
    seed: 'stills/voice',
    name: 'transcribe',
    line: 'transcribeLine',
    alt: 'transcribeAlt'
  },
  landopt: {
    View: Landopt,
    seed: 'stills/serum',
    name: 'landopt',
    line: 'landoptLine',
    alt: 'landoptAlt'
  },
  landview: {
    View: Landview,
    seed: 'stills/citrus',
    name: 'landview',
    line: 'landviewLine',
    alt: 'landviewAlt'
  }
};

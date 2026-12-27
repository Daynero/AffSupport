import { Check, Clock, Copy, Folder, Link, Rocket } from 'lucide-react';
import type { ReactNode } from 'react';
import { Badges, Bar, cx, Picture, type PictureName } from './kit';
import type { ShowWord, ShowWords } from './show-words';
import type { SpaceShowId } from './stories';

type ViewProps = { words: ShowWords; calm: boolean };

const times = (count: number) => Array.from({ length: count }, (_, index) => index);

/** The spoken phrase: each word, its share of the track, and the clip a key word calls. */
const PHRASE = [
  ['sayMorning', 8],
  ['sayCoffee', 12, 'coffee'],
  ['sayThen', 8],
  ['sayWatch', 15, 'watch'],
  ['sayTake', 8],
  ['sayHeadphones', 17, 'headphones'],
  ['sayGo', 11],
  ['saySunrise', 15, 'sunrise']
] as const satisfies ReadonlyArray<readonly [ShowWord, number, string?]>;
const LIBRARY = ['coffee', 'bag', 'watch', 'headphones', 'parcel', 'sunrise'] as const;

function Studio({ words, calm }: ViewProps) {
  return (
    <div className="hs-studio">
      <div className="hs-library">
        <small>{words.clips}</small>
        <div>
          {LIBRARY.map(clip => (
            <span key={clip} className="hs-clip" data-from={clip}>
              <Picture name={`clips/${clip}`} />
            </span>
          ))}
        </div>
      </div>
      <div className="hs-preview">
        <div className="hs-shots">
          <Picture name="stills/voice" />
          {PHRASE.map(([word, , clip]) =>
            clip ? (
              <Picture key={word} name={`clips/${clip}`} part="shot" className="hs-shot">
                {/* With reduced motion the still frame is the whole picture. */}
                {!calm && (
                  <video
                    muted
                    loop
                    playsInline
                    preload="none"
                    tabIndex={-1}
                    data-src={`/home/clips/${clip}.mp4`}
                  />
                )}
              </Picture>
            ) : null
          )}
          <span className="hs-caption">
            {PHRASE.map(([word, , clip]) => (
              <b key={word} className={cx(clip && 'is-key')} data-part="caption">
                {words[word]}
              </b>
            ))}
          </span>
        </div>
      </div>
      <div className="hs-timeline">
        <div className="hs-words">
          {PHRASE.map(([word, share, clip]) => (
            <span
              key={word}
              className={cx(clip && 'is-key')}
              style={{ flexGrow: share }}
              data-part="word"
              data-key={clip}
            >
              {words[word]}
            </span>
          ))}
        </div>
        <div className="hs-inserts">
          {PHRASE.map(([word, share, clip]) => (
            <span key={word} className={cx(clip && 'is-key')} style={{ flexGrow: share }}>
              {clip && (
                <span className="hs-insert" data-part="insert" data-clip={clip}>
                  {times(3).map(index => (
                    <Picture key={index} name={`clips/${clip}`} />
                  ))}
                </span>
              )}
            </span>
          ))}
        </div>
        <div className="hs-strip" data-part="strip">
          {times(18).map(index => (
            <Picture key={index} name="stills/voice" />
          ))}
        </div>
        <i className="hs-playhead" data-part="playhead" />
      </div>
    </div>
  );
}

function Launches({ words }: ViewProps) {
  const creatives = [
    ['sunrise', '0:42'],
    ['coffee', '1:01'],
    ['watch', '0:28'],
    ['parcel', '0:50'],
    ['bag', '0:36']
  ] as const;
  return (
    <div className="hs-launch">
      <div className="hs-creatives">
        {creatives.map(([clip, length]) => (
          <div key={clip} className="hs-creative" data-part="creative">
            <Picture name={`clips/${clip}`} />
            <i className="hs-ring" data-part="ring" />
            <span className="hs-tick" data-part="tick">
              <Check />
            </span>
            <small>{length}</small>
          </div>
        ))}
      </div>
      <div className="hs-launchbar">
        <span className="hs-button is-large" data-part="go">
          <Rocket />
          {words.launch}
        </span>
        <div className="hs-steps">
          {(['restitch', 'catalog', 'link'] as const).map(step => (
            <span key={step} className="hs-step">
              <i className="hs-dot" data-part="dot">
                <Check />
              </i>
              <b>{words[step]}</b>
              <Bar part="stepBar" />
            </span>
          ))}
        </div>
        <span className="hs-link" data-part="link">
          <Link />
          <b>{words.linkReady}</b>
          <span className="hs-link-copy">
            <Copy />
          </span>
        </span>
      </div>
    </div>
  );
}

const PRODUCTS = [
  'serum',
  'watch',
  'coffee',
  'phones',
  'cream',
  'citrus',
  'ocean',
  'silk',
  'aurora',
  'dune',
  'city'
] as const;
const product = (index: number): PictureName => `stills/${PRODUCTS[index % PRODUCTS.length]!}`;

function Catalogs({ words }: ViewProps) {
  return (
    <div className="hs-queue">
      <div className="hs-sum is-roomy">
        <span className="hs-count">
          <b>{words.fourCatalogs}</b>
        </span>
        <span className="hs-clock">
          <Clock />
          {words.daily} <b data-part="clock">09:00</b>
        </span>
      </div>
      {['TR_01', 'TR_02', 'PH_01', 'PH_02'].map((name, row) => (
        <div key={name} className="hs-catalog">
          <div className="hs-name">
            <b>{name}</b>
            <Badges queued={words.scheduled} working={words.updating} done={words.updated} />
          </div>
          <div className="hs-products">
            {times(9).map(index => (
              <span key={index} className="hs-swap">
                <Picture name={product(index + row * 3)} />
                <Picture name={product(index + row * 3 + 4)} part="product" />
              </span>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

/** One language of the shown page; the second lies over the first. */
function PageText({
  title,
  by,
  order,
  price,
  children
}: {
  title: string;
  by: string;
  order: string;
  price: string;
  children: ReactNode;
}) {
  return (
    <div className="hs-layer" data-part="layer">
      <strong>{title}</strong>
      <p>
        {by}{' '}
        <mark className="hs-mark" data-part="mark">
          {children}
        </mark>
      </p>
      <span className="hs-buy">
        <b>{order}</b>
        <span>{price}</span>
      </span>
    </div>
  );
}

function Landings({ words }: ViewProps) {
  const photos = ['clips/watch', 'stills/watch', 'clips/bag', 'clips/coffee'] as const;
  return (
    <div className="hs-landing">
      <div className="hs-site">
        <div className="hs-sitebar">
          <i />
          <i />
          <i />
        </div>
        <div className="hs-sitebody">
          <div className="hs-layers">
            <PageText
              title={words.pageTitle}
              by={words.pageBy}
              order={words.pageOrder}
              price={words.pagePrice}
            >
              <span className="hs-names">
                <span data-part="oldName">{words.oldName}</span>
                <span data-part="newName">{words.newName}</span>
              </span>
            </PageText>
            <PageText
              title="Un reloj para cada día"
              by="Lo recomienda"
              order="Pedir ahora"
              price="55 €"
            >
              Olena Shevchenko
            </PageText>
          </div>
          <div className="hs-sitephoto">
            <Picture name="clips/watch" />
            <Picture name="stills/watch" part="newPhoto" />
          </div>
        </div>
      </div>
      <div className="hs-fields">
        <div className="hs-field" data-part="field">
          <small>{words.name}</small>
          <span className="hs-input">
            {/* Typed by the story, letter by letter. */}
            <span data-part="typed" />
            <i className="hs-caret" data-part="caret" />
          </span>
        </div>
        <div className="hs-field" data-part="field">
          <small>{words.photo}</small>
          <span className="hs-input is-photos">
            {photos.map(photo => (
              <span key={photo} data-part="pick">
                <Picture name={photo} />
              </span>
            ))}
          </span>
        </div>
        <div className="hs-field" data-part="field">
          <small>{words.language}</small>
          <span className="hs-input is-languages">
            <span data-part="language">{words.ownLanguage}</span>
            <span data-part="language">Español</span>
          </span>
        </div>
      </div>
    </div>
  );
}

function Files({ words }: ViewProps) {
  const creatives = [
    'clips/sunrise',
    'clips/coffee',
    'clips/watch',
    'clips/bag',
    'stills/silk',
    'clips/parcel'
  ] as const;
  return (
    <div className="hs-files">
      <div className="hs-folder">
        <small>
          <Folder />
          {words.creatives}
        </small>
        <div>
          {creatives.map(name => (
            <span
              key={name}
              className="hs-file"
              data-from={name === 'clips/coffee' ? 'coffee' : undefined}
            >
              <Picture name={name} />
            </span>
          ))}
        </div>
      </div>
      <div className="hs-task">
        <div className="hs-taskhead">
          <strong>{words.task}</strong>
          <span className="hs-avatar">
            <Picture name="stills/silk" />
          </span>
        </div>
        <div className="hs-states">
          <i data-part="knob" />
          {(['toDo', 'inProgress', 'taskDone'] as const).map(state => (
            <span key={state} data-part="state">
              {words[state]}
            </span>
          ))}
        </div>
        <div className="hs-slots">
          <div className="hs-slot">
            <small>{words.source}</small>
            <span className="hs-box">
              <span className="hs-fly" data-part="fly">
                <Picture name="clips/coffee" />
              </span>
            </span>
          </div>
          <div className="hs-slot">
            <small>{words.result}</small>
            <span className="hs-box">
              <span className="hs-made" data-part="result">
                <Picture name="clips/coffee" />
                <i className="hs-play" />
                <em>{words.sayCoffee}</em>
                <Bar part="resultBar" />
                <b data-part="ok">
                  <Check />
                </b>
              </span>
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}

/** Each section's show, the picture of the cell it opens from, and its words. */
export const SPACE_VIEWS: Readonly<
  Record<
    SpaceShowId,
    {
      View: (props: ViewProps) => ReactNode;
      seed: PictureName;
      name: ShowWord;
      line: ShowWord;
      alt: ShowWord;
    }
  >
> = {
  studio: {
    View: Studio,
    seed: 'stills/voice',
    name: 'studio',
    line: 'studioLine',
    alt: 'studioAlt'
  },
  launches: {
    View: Launches,
    seed: 'stills/phones',
    name: 'launches',
    line: 'launchesLine',
    alt: 'launchesAlt'
  },
  catalogs: {
    View: Catalogs,
    seed: 'stills/watch',
    name: 'catalogs',
    line: 'catalogsLine',
    alt: 'catalogsAlt'
  },
  landings: {
    View: Landings,
    seed: 'stills/watch',
    name: 'landings',
    line: 'landingsLine',
    alt: 'landingsAlt'
  },
  files: {
    View: Files,
    seed: 'stills/coffee',
    name: 'files',
    line: 'filesLine',
    alt: 'filesAlt'
  }
};

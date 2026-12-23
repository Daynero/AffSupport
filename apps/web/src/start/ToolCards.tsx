import {
  ArrowRight,
  AudioLines,
  Check,
  Combine,
  Eye,
  Files,
  Image,
  KeyRound,
  Play,
  Shrink,
  SlidersHorizontal,
  type LucideIcon
} from 'lucide-react';
import type { CSSProperties, ReactNode } from 'react';
import { useI18n } from '../i18n';
import { homeWords, type HomeWord } from './home-words';

/** Colours of the drawn examples and of the tools' own icons: content, not Soty's palette. */
const paint = (values: Record<`--${string}`, string>) => values as CSSProperties;

export const TOOL_LOOK = {
  compressor: { Icon: Shrink, tint: '#a98bf5' },
  stitcher: { Icon: Combine, tint: '#f472b6' },
  transcription: { Icon: AudioLines, tint: '#22d3ee' },
  landing: { Icon: SlidersHorizontal, tint: '#34d058' },
  preview: { Icon: Eye, tint: '#f5c451' },
  codes: { Icon: KeyRound, tint: '#6ba5ee' }
} as const satisfies Partial<Record<HomeWord, { Icon: LucideIcon; tint: string }>>;

export type HomeTool = keyof typeof TOOL_LOOK;

const WAVE = [18, 34, 52, 28, 64, 44, 22, 56, 36, 18];
const FILMS = [
  'linear-gradient(165deg,#6842d9,#b7562f)',
  'linear-gradient(165deg,#2f9e6e,#6ba5ee)'
];
const PAGES = [
  { '--page': '#ffebc6', '--mark': '#ffb51b' },
  { '--page': '#ffffff', '--mark': '#9b7aee' },
  { '--page': '#e4f5ec', '--mark': '#2f9e6e' }
] as const;

const film = (index: 0 | 1) => (
  <i className="home-film" style={paint({ '--film': FILMS[index] ?? '' })} />
);

function picture(tool: HomeTool, words: Record<HomeWord, string>): ReactNode {
  switch (tool) {
    case 'compressor':
      return (
        <div className="home-press">
          <span>{words.before}</span>
          <i />
          <i />
          <span>{words.after}</span>
        </div>
      );
    case 'stitcher':
      return (
        <>
          {film(0)}
          <ArrowRight />
          {film(1)}
        </>
      );
    case 'transcription':
      return (
        <>
          <span className="home-say">
            {WAVE.map((height, index) => (
              <i key={index} style={{ height, background: TOOL_LOOK.transcription.tint }} />
            ))}
          </span>
          <ArrowRight />
          <span className="home-lines">
            <i />
            <i />
            <i />
            <i />
          </span>
        </>
      );
    case 'landing':
      return (
        <div className="home-zip">
          {(
            [
              [Image, 'images'],
              [Play, 'video'],
              [Files, 'links']
            ] as const
          ).map(([Icon, word]) => (
            <div key={word}>
              <Icon />
              {words[word]}
              <Check />
            </div>
          ))}
        </div>
      );
    case 'preview':
      return PAGES.map(page => (
        <i key={page['--mark']} className="home-page" style={paint(page)}>
          <i />
        </i>
      ));
    case 'codes':
      return (
        <div className="home-code">
          <span>
            <KeyRound />
            ••••••••••••
          </span>
          <b>482 913</b>
        </div>
      );
  }
}

/** The six tools, each with a small drawing of what it does. */
export function ToolCards() {
  const words = homeWords[useI18n().language];
  return (
    <ul className="home-tools">
      {(Object.keys(TOOL_LOOK) as HomeTool[]).map(tool => {
        const { Icon, tint } = TOOL_LOOK[tool];
        return (
          <li key={tool} className="home-tool">
            <div className="home-vis" style={{ background: '#231a3d' }} aria-hidden="true">
              {picture(tool, words)}
            </div>
            <h3>
              <Icon aria-hidden="true" style={{ color: tint }} />
              {words[tool]}
            </h3>
            <p>{words[`${tool}Text`]}</p>
          </li>
        );
      })}
    </ul>
  );
}

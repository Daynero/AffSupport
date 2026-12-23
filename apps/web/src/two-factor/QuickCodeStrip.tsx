/**
 * The 2FA line on the home page: a key goes in, the code that is good now comes out.
 *
 * Nothing here is stored or sent. The key lives in this component's state, and it goes with
 * Escape, with the page, and by itself five minutes after it was last used. The key's field stays
 * on screen the whole time, so the next key is pasted over the last one with no step between.
 */

import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent,
  type CSSProperties,
  type MouseEvent
} from 'react';
import { Check, Copy, KeyRound, QrCode, X } from 'lucide-react';
import {
  generateTotp,
  parseTwoFactorKey,
  type TwoFactorKey,
  type TwoFactorKeyError
} from '@video-compressor/shared';
import { analytics } from '../analytics/service';
import { ICON_STROKE } from '../components/icons';
import {
  Alert,
  Button,
  FileTrigger,
  IconButton,
  Input,
  type FileTriggerHandle
} from '../components/ui/index';
import { useI18n, type TranslationKey } from '../i18n';
import { copyText } from './clipboard';
import { measureClockSkew } from './clock-skew';
import { useTotpStep } from './totp-clock';

/** A key left on a screen is a key left on a desk. */
const FORGET_AFTER_MS = 5 * 60_000;
/** As long as the plate's own animation, `--motion-catalog-success`. */
const SAID_FOR_MS = 1500;

const KEY_ERRORS: Record<Exclude<TwoFactorKeyError, 'EMPTY'>, TranslationKey> = {
  NOT_A_KEY: 'quickCodeNotAKey',
  A_CODE: 'quickCodeIsACode',
  TOO_SHORT: 'quickCodeTooShort',
  BROKEN_LINK: 'quickCodeBrokenLink',
  LINK_WITHOUT_KEY: 'quickCodeLinkWithoutKey',
  MANY_ACCOUNTS: 'quickCodeManyAccounts',
  COUNTER_BASED: 'quickCodeCounterBased',
  ALGORITHM: 'quickCodeAlgorithm',
  PARAMETERS: 'quickCodeParameters'
};

type Picture = 'none' | 'reading' | 'no-qr' | 'unreadable';

const PICTURE_TEXT: Record<Exclude<Picture, 'none'>, TranslationKey> = {
  reading: 'quickCodeReadingQr',
  'no-qr': 'quickCodeNoQr',
  unreadable: 'quickCodeQrUnreadable'
};

const imageIn = (files: FileList | readonly File[]) =>
  Array.from(files).find(file => file.type.startsWith('image/'));

export function QuickCodeStrip() {
  const { t } = useI18n();
  const [value, setValue] = useState('');
  const [picture, setPicture] = useState<Picture>('none');
  const [over, setOver] = useState(false);
  /** Typed by hand and still going: too short is not a mistake yet. */
  const [typing, setTyping] = useState(false);
  const [usedAt, setUsedAt] = useState(0);
  const [clockOffBy, setClockOffBy] = useState<number | null>(null);
  const field = useRef<HTMLInputElement>(null);
  const strip = useRef<HTMLElement>(null);
  const picker = useRef<FileTriggerHandle>(null);
  /** Only the latest picture may answer: a slow one must not write over what came after it. */
  const reading = useRef(0);

  const parsed = useMemo(() => parseTwoFactorKey(value), [value]);
  const error = parsed.ok || parsed.error === 'EMPTY' ? null : parsed.error;

  const take = (next: string, byHand = false) => {
    reading.current += 1;
    setPicture('none');
    setTyping(byHand);
    setValue(next);
    setUsedAt(Date.now());
  };

  useEffect(() => {
    if (value === '') return;
    const forget = () => {
      if (Date.now() - usedAt >= FORGET_AFTER_MS) setValue('');
    };
    const timer = window.setTimeout(forget, usedAt + FORGET_AFTER_MS - Date.now() + 20);
    // A sleeping laptop stops the timer, not the clock.
    document.addEventListener('visibilitychange', forget);
    window.addEventListener('focus', forget);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', forget);
      window.removeEventListener('focus', forget);
    };
  }, [value, usedAt]);

  const readPicture = async (file: File) => {
    take('');
    const turn = reading.current;
    setPicture('reading');
    // The reader is code nobody needs until they hold a picture.
    const result = await import('./read-qr')
      .then(module => module.readQrFrom(file))
      .catch(() => ({ ok: false, reason: 'UNREADABLE_PICTURE' }) as const);
    if (turn !== reading.current) return;
    if (result.ok) take(result.text);
    else setPicture(result.reason === 'NO_QR' ? 'no-qr' : 'unreadable');
  };

  const onPaste = (event: ClipboardEvent<HTMLInputElement>) => {
    const image = imageIn(event.clipboardData.files);
    if (image) {
      event.preventDefault();
      void readPicture(image);
      return;
    }
    // A key pasted after a whole one replaces it; after the first half of one it joins it.
    const text = event.clipboardData.getData('text');
    if (!text || value === '' || error === 'TOO_SHORT') return;
    event.preventDefault();
    take(text);
  };

  const working = parsed.ok;
  useEffect(() => {
    if (!working) return;
    const controller = new AbortController();
    void measureClockSkew(controller.signal).then(skew => {
      if (controller.signal.aborted) return;
      setClockOffBy(skew?.warn ? Math.round(Math.abs(skew.offsetMs) / 1000) : null);
    });
    return () => controller.abort();
  }, [working]);

  const readRef = useRef(readPicture);
  readRef.current = readPicture;
  // A file lands anywhere on the page: a picture is read here, and nothing opens in place of Soty.
  useEffect(() => {
    const held = (event: DragEvent) =>
      !event.defaultPrevented &&
      Array.from(event.dataTransfer?.types ?? []).includes('Files') &&
      !(event.target instanceof HTMLInputElement && event.target.type === 'file');
    const onOver = (event: DragEvent) => {
      if (!held(event)) return setOver(false);
      event.preventDefault();
      // The type is not always told before the drop; one that is told decides.
      setOver(
        // A picture dragged from another page brings its address along, as text.
        Array.from(event.dataTransfer?.items ?? []).every(
          item => item.kind === 'string' || item.type === '' || item.type.startsWith('image/')
        )
      );
    };
    const onLeave = (event: DragEvent) => {
      if (event.relatedTarget === null) setOver(false);
    };
    const onDrop = (event: DragEvent) => {
      setOver(false);
      if (!held(event)) return;
      event.preventDefault();
      const image = imageIn(event.dataTransfer?.files ?? []);
      if (image) void readRef.current(image);
      else if (event.target instanceof Node && strip.current?.contains(event.target)) {
        take('');
        setPicture('unreadable');
      }
    };
    window.addEventListener('dragover', onOver);
    window.addEventListener('dragleave', onLeave);
    window.addEventListener('drop', onDrop);
    return () => {
      window.removeEventListener('dragover', onOver);
      window.removeEventListener('dragleave', onLeave);
      window.removeEventListener('drop', onDrop);
    };
  }, []);

  const quiet = error === 'TOO_SHORT' && typing;
  const note = picture !== 'none' ? t(PICTURE_TEXT[picture]) : error && t(KEY_ERRORS[error]);

  return (
    <section
      ref={strip}
      className={over ? 'home-code is-over' : 'home-code'}
      aria-label={t('quickCodeTitle')}
      onKeyDown={event => {
        if (event.key !== 'Escape' || (value === '' && picture === 'none')) return;
        take('');
        field.current?.focus();
      }}
    >
      <span className="home-code-title">{t('quickCodeTitle')}</span>
      <Input
        ref={field}
        size="lg"
        className="home-code-field"
        type="text"
        value={value}
        invalid={error !== null && !quiet}
        spellCheck={false}
        autoComplete="off"
        autoCapitalize="off"
        data-1p-ignore=""
        data-lpignore="true"
        aria-label={t('quickCodeField')}
        placeholder={t('quickCodePlaceholder')}
        onFocus={event => event.currentTarget.select()}
        onPaste={onPaste}
        onChange={event => {
          const kind = (event.nativeEvent as InputEvent).inputType;
          take(event.target.value, kind === 'insertText' || kind?.startsWith('delete'));
        }}
        leading={<KeyRound size={18} strokeWidth={ICON_STROKE} />}
        trailing={
          <IconButton size="sm" label={t('quickCodePickQr')} onClick={() => picker.current?.open()}>
            <QrCode size={18} strokeWidth={ICON_STROKE} aria-hidden="true" />
          </IconButton>
        }
      />
      <FileTrigger
        ref={picker}
        label={t('quickCodePickQr')}
        allowsMultiple={false}
        acceptedFileTypes={['image/*']}
        onSelect={([file]) => file && void readPicture(file)}
      />
      <div className="home-code-place">
        {parsed.ok ? (
          <CodePlate key={value} read={parsed.key} onCopied={() => setUsedAt(Date.now())} />
        ) : (
          <div
            className={
              picture === 'no-qr' || picture === 'unreadable' || (error && !quiet)
                ? 'home-code-note is-error'
                : 'home-code-note'
            }
            aria-hidden="true"
          >
            {note ?? '••• •••'}
          </div>
        )}
        {/* One region that outlives both faces of the plate, or the change is never read out. */}
        <span className="visually-hidden" role="status">
          {parsed.ok ? t('quickCodeReady') : note}
        </span>
      </div>
      {working && clockOffBy !== null && (
        <Alert className="home-code-clock" color="warning" variant="soft">
          {t('twoFactorClockOff', { seconds: clockOffBy })}
        </Alert>
      )}
    </section>
  );
}

interface Said {
  /** Counts the presses, so the effect starts again when the plate is pressed again. */
  press: number;
  copied: boolean;
  x: string;
  y: string;
}

/** The code, and the button that copies it: one plate, never a pixel wider or taller. */
function CodePlate({ read, onCopied }: { read: TwoFactorKey; onCopied: () => void }) {
  const { t } = useI18n();
  const { secret, digits: length, periodSeconds } = read;
  const step = useTotpStep(periodSeconds);
  const digits = useMemo(
    () => generateTotp(secret, step.startedAt, length, periodSeconds),
    [secret, length, periodSeconds, step]
  );
  // Where the line already is when it is drawn; the animation does the rest.
  const elapsed = useMemo(() => Math.max(Date.now() - step.startedAt, 0), [step]);
  const [said, setSaid] = useState<Said | null>(null);
  const presses = useRef(0);
  const counted = useRef(false);

  useEffect(() => {
    if (!said) return;
    const timer = window.setTimeout(() => setSaid(null), SAID_FOR_MS);
    return () => window.clearTimeout(timer);
  }, [said]);

  const copy = (event: MouseEvent<HTMLButtonElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    // A press from the keyboard has no place of its own: it starts in the middle.
    const byPointer = event.detail > 0 && box.width > 0;
    const x = byPointer ? `${event.clientX - box.left}px` : '50%';
    const y = byPointer ? `${event.clientY - box.top}px` : '50%';
    const press = (presses.current += 1);
    void copyText(digits).then(copied => {
      if (press !== presses.current) return;
      setSaid({ press, copied, x, y });
      if (!copied) return;
      onCopied();
      if (counted.current) return;
      counted.current = true;
      analytics.track('feature_enabled', {
        tool_identifier: 'two-factor',
        feature_identifier: 'home-code'
      });
    });
  };

  const middle = length / 2;
  const shown = `${digits.slice(0, middle)} ${digits.slice(middle)}`;
  const state = !said ? '' : said.copied ? ' is-copied' : ' is-refused';
  const Mark = !said ? Copy : said.copied ? Check : X;

  const answer = said && t(said.copied ? 'quickCodeCopied' : 'quickCodeNotCopied');

  return (
    <>
      <Button
        color="secondary"
        variant="soft"
        className={`home-code-plate${state}`}
        aria-label={t('quickCodeCopy', { code: shown })}
        onClick={copy}
      >
        <span className="home-code-layer" aria-hidden="true">
          {said && (
            <span
              key={said.press}
              className="home-code-fill"
              style={{ '--home-code-x': said.x, '--home-code-y': said.y } as CSSProperties}
            />
          )}
          <span
            key={`life-${step.counter}`}
            className="home-code-life"
            style={
              {
                '--home-code-period': `${periodSeconds}s`,
                animationDelay: `-${elapsed}ms`
              } as CSSProperties
            }
          />
        </span>
        <Mark className="home-code-mark" size={18} strokeWidth={ICON_STROKE} aria-hidden="true" />
        <span className="home-code-digits">{shown}</span>
        <span className="home-code-said" aria-hidden="true">
          {answer}
        </span>
      </Button>
      {/* Beside the button, not in it: what is inside a button is read as its name. */}
      <span className="visually-hidden" role="status">
        {answer}
      </span>
    </>
  );
}

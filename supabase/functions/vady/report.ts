/**
 * The report a «Звіт» button sends to the owner's chat: short, Ukrainian, plain text. Pure: no
 * network, no database, no Deno.
 *
 * The messages go out WITHOUT a parse mode, so Telegram reads nothing in them as markup and there is
 * nothing to escape; what is done instead is to keep the text plain (no control characters, no email)
 * and to cut it only where no word or link is broken. Telegram's own limit is 4096 characters.
 */
import { kyivDateTime, readable, scrub } from './packet.ts';
import { countOf, inSpaces, OBJECT } from './plural.ts';
import { stateLine } from './telegram.ts';

export const TELEGRAM_LIMIT = 4096;
/** «(10/12)\n» is eight characters; two more for safety. */
const PREFIX_ROOM = 10;

/** What `public.service_vady_report` returns. */
export interface ReportData {
  finding_id: string;
  class: string;
  title: string;
  status: string;
  status_at: string | null;
  owner_line: string | null;
  open_subjects: number;
  teams: number;
  peak_subjects: number;
  first_seen_at: string;
  last_seen_at: string;
  cleared_at: string | null;
  reopened_count: number;
  fix_sha: string | null;
  report_model: string | null;
  report_at: string | null;
  report_json: unknown;
  catalogs: number | string;
  spaces: Array<{ name: string; count: number | string }>;
  spaces_total: number | string;
}

const CONFIDENCE: Record<string, string> = { high: 'висока', medium: 'середня', low: 'низька' };

// eslint-disable-next-line no-control-regex -- the point is to remove them
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f]/gu;

/** Plain text for Telegram: no email, no control characters, no run of blank lines. */
export function plain(value: string): string {
  return scrub(value)
    .replace(CONTROL, ' ')
    .replace(/[ \t]+\n/gu, '\n')
    .replace(/\n{3,}/gu, '\n\n')
    .trim();
}

const whole = (value: unknown): number => {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
};
const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

export function reportText(data: ReportData, siteUrl: string): string {
  const stored =
    data.report_json && typeof data.report_json === 'object'
      ? (data.report_json as Record<string, unknown>)
      : null;
  const template = !stored || stored.template === true || data.report_model === 'template';
  const lines: string[] = [];
  const title = plain(data.title || data.class);

  lines.push(`📋 Звіт: ${title}`);
  const line = plain(text(data.owner_line));
  if (line && line !== title) lines.push('', `Що: ${line}`);

  const spaces = data.spaces.map(space => `${plain(String(space.name))} (${whole(space.count)})`);
  const more = Math.max(0, whole(data.spaces_total) - spaces.length);
  const catalogs = whole(data.catalogs);
  const where = [
    spaces.length > 0 ? `простори: ${spaces.join(', ')}${more > 0 ? ` і ще ${more}` : ''}` : '',
    catalogs > 0 ? `каталогів: ${catalogs}` : ''
  ].filter(Boolean);
  lines.push(`Де: ${where.length > 0 ? where.join('; ') : 'не визначено'}`);
  lines.push(
    `Скільки: ${countOf(whole(data.open_subjects), OBJECT)} (пік ${whole(data.peak_subjects)}), ${inSpaces(whole(data.teams))}${
      data.cleared_at ? '. Зараз детектор цього вже не бачить' : ''
    }`
  );
  lines.push(
    `Відколи: ${kyivDateTime(data.first_seen_at)} (Київ), востаннє ${kyivDateTime(data.last_seen_at)}`
  );
  if (whole(data.reopened_count) > 0)
    lines.push(
      `Повертається після виправлення: ${whole(data.reopened_count)}${
        data.fix_sha ? `, востаннє після ${data.fix_sha.slice(0, 7)}` : ''
      }`
    );

  if (stored && !template) {
    const hypothesis = plain(readable(text(stored.hypothesis)));
    const summary = plain(readable(text(stored.summary)));
    const confidence = CONFIDENCE[text(stored.confidence)];
    if (hypothesis)
      lines.push(
        '',
        `Ймовірна причина${confidence ? ` (впевненість ${confidence})` : ''}: ${hypothesis}`
      );
    else if (summary) lines.push('', `Що відбувається: ${summary}`);
    const steps = Array.isArray(stored.next_steps)
      ? stored.next_steps.filter(
          (step): step is string => typeof step === 'string' && step.trim() !== ''
        )
      : [];
    if (steps.length > 0)
      lines.push(
        '',
        'Що пропонуємо:',
        ...steps.map((step, i) => `${i + 1}. ${plain(readable(step))}`)
      );
    if (data.report_model === 'fake')
      lines.push('', '(Тестовий режим: це не справжня відповідь моделі.)');
  } else if (stored) {
    lines.push(
      '',
      'Звіт без моделі: ключа Claude немає, бюджет вичерпано або модель не відповіла, тому причина поки невідома. Вище лише те, що відомо з бази.',
      '',
      'Що пропонуємо: відкрити повний звіт із сирими даними та досьє класу за посиланням нижче.'
    );
  } else {
    lines.push('', 'Звіт ще не написано: вада щойно знайдена. Спробуйте за кілька хвилин.');
  }

  const state = stateLine(data.status, data.status_at);
  if (state) lines.push('', `Стан: ${state}`);
  lines.push('', `Повний звіт: ${siteUrl.replace(/\/+$/u, '')}/admin?vady=${data.finding_id}`);
  return lines.join('\n');
}

/** Cuts a piece that fits nowhere else at a code point, never inside a surrogate pair. */
function hardCut(value: string, room: number): string[] {
  const out: string[] = [];
  let current = '';
  for (const point of value) {
    if (current.length + point.length > room) {
      out.push(current);
      current = '';
    }
    current += point;
  }
  if (current) out.push(current);
  return out;
}

const SEPARATORS = ['\n\n', '\n', ' '] as const;

function pack(value: string, room: number, level: number): string[] {
  if (value.length <= room) return [value];
  const separator = SEPARATORS[level];
  if (separator === undefined) return hardCut(value, room);
  const out: string[] = [];
  let current = '';
  for (const part of value.split(separator)) {
    if (part.length > room) {
      if (current) out.push(current);
      current = '';
      out.push(...pack(part, room, level + 1));
    } else if (current === '') {
      current = part;
    } else if (current.length + separator.length + part.length <= room) {
      current += separator + part;
    } else {
      out.push(current);
      current = part;
    }
  }
  if (current) out.push(current);
  return out;
}

/**
 * One message when it fits. Otherwise several, cut at a blank line first, then at a line, then at a
 * space, and only a single word longer than a message is cut inside; each is numbered «(1/3)».
 */
export function splitMessage(value: string, limit = TELEGRAM_LIMIT): string[] {
  if (value.length <= limit) return [value];
  const chunks = pack(value, limit - PREFIX_ROOM, 0)
    .map(chunk => chunk.trim())
    .filter(chunk => chunk !== '');
  if (chunks.length <= 1) return chunks.length === 1 ? [chunks[0]!] : [''];
  return chunks.map((chunk, i) => `(${i + 1}/${chunks.length})\n${chunk}`);
}

/** The messages to send, in order; the admin link is the last line of the last one. */
export const reportMessages = (data: ReportData, siteUrl: string): string[] =>
  splitMessage(reportText(data, siteUrl));

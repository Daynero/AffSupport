import type { OutdatedMark } from './update-reminder';

/** What this browser keeps about updates (098), so a reload or another tab starts from it. */
const SEEN = 'soty.update.seen.v1';
const BEHIND = 'soty.update.behind.v1';
const SHOWN = 'soty.update.shown.v1';
const INSTALLER = 'soty.update.installer.v1';

export type Os = 'macos' | 'windows';
/** The last app that answered here: a computer whose Soty is closed is told which one it was. */
export interface SeenApp {
  version: string | null;
  os: Os | null;
}
/** An installer downloaded here and the day of it. */
export interface DownloadedInstaller {
  version: string;
  day: string;
  /** Its name in Downloads; null when kept by a page that did not know it. */
  file: string | null;
}

function read(key: string): Record<string, unknown> | null {
  try {
    const value = JSON.parse(localStorage.getItem(key) ?? 'null') as unknown;
    return value && typeof value === 'object' ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function write(key: string, value: object): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Storage blocked: this page remembers, the next one starts over.
  }
}

export function readSeenApp(): SeenApp | null {
  const kept = read(SEEN);
  if (!kept) return null;
  return {
    version: typeof kept.version === 'string' ? kept.version : null,
    os: kept.os === 'macos' || kept.os === 'windows' ? kept.os : null
  };
}
export const keepSeenApp = (app: SeenApp) => write(SEEN, app);

export function readOutdated(): OutdatedMark | null {
  const kept = read(BEHIND);
  return typeof kept?.version === 'string' && Number.isFinite(kept.since)
    ? { version: kept.version, since: Number(kept.since) }
    : null;
}
export const keepOutdated = (mark: OutdatedMark) => write(BEHIND, mark);

export function readInstaller(): DownloadedInstaller | null {
  const kept = read(INSTALLER);
  return typeof kept?.version === 'string' && typeof kept.day === 'string'
    ? {
        version: kept.version,
        day: kept.day,
        file: typeof kept.file === 'string' ? kept.file : null
      }
    : null;
}
export const keepInstaller = (installer: DownloadedInstaller) => write(INSTALLER, installer);

/** Where nothing can be kept, a page still reminds once and not every few seconds. */
let shownHere: string | null = null;

export function reminderShownOn(): string | null {
  try {
    return localStorage.getItem(SHOWN) ?? shownHere;
  } catch {
    return shownHere;
  }
}

/** Takes today's window for this tab, or answers that another tab already has it. */
export async function claimReminder(day: string): Promise<boolean> {
  const take = () => {
    if (reminderShownOn() === day) return false;
    shownHere = day;
    try {
      localStorage.setItem(SHOWN, day);
    } catch {
      // `shownHere` keeps it for this page.
    }
    return true;
  };
  if (!navigator.locks) return take();
  return navigator.locks.request('soty.update.reminder', take);
}

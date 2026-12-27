import { compareProductVersions, type ToolContractName } from '@video-compressor/shared';
import { END_VIDEO_SINCE } from './end-video-since';

/**
 * 098 — what the installed Soty cannot do yet, as the person would name it.
 *
 * The page is always new and the app on the computer may not be. «Improvements» never made
 * anyone update; «це відео не збережеться у ваш простір» does. The reasons are read from what
 * the app itself announced (contracts and capabilities), never from its version number, so a
 * beta build or a hotfix is not told it lacks something it has.
 *
 * Add an entry with the release that brings the ability. `since` is the first published
 * version that has it; null keeps it out of every promise until that version exists.
 */
export interface AppAbility {
  id: string;
  since: string | null;
  needs: { contract: ToolContractName; min: number } | { capability: string };
  /** Only one system has it; the other is never told it is missing. */
  platform?: 'macos' | 'windows';
  /** Without it everyday work in a space fails: reason enough for the daily reminder. */
  core?: boolean;
  /** Finishes «На цій версії не працює: …». */
  uk: string;
  en: string;
}

// Ordered by how much the person loses: windows show the first two or three.
export const APP_ABILITIES: readonly AppAbility[] = [
  {
    id: 'space-storage',
    since: '1.8.0',
    needs: { contract: 'teamWorkspace', min: 3 },
    core: true,
    uk: 'обробка відео у просторах Soty',
    en: 'processing videos in Soty spaces'
  },
  {
    id: 'reinsert',
    since: '1.8.7',
    needs: { contract: 'reinsert', min: 1 },
    uk: 'заміна вставок у готовому відео',
    en: 'replacing inserts in a finished video'
  },
  {
    id: 'inserts-export',
    since: '1.8.7',
    needs: { contract: 'inserts', min: 1 },
    uk: 'збереження відео зі Студії',
    en: 'exporting a video from the Studio'
  },
  {
    id: 'space-folder',
    // Null also once a version has it: the folder is switched on space by space, and only the server knows for
    // whom. This window knows no space, and asking would cost everybody's first screen. The version goes here
    // on the day the switch is on for all.
    since: null,
    needs: { capability: 'space-folder-v1' },
    platform: 'macos',
    uk: 'папка простору у Finder',
    en: 'a space as a folder in Finder'
  },
  {
    id: 'end-video',
    since: END_VIDEO_SINCE,
    needs: { capability: 'compressor-end-video-v1' },
    uk: 'відео в кінці ролика',
    en: 'a video at the end of a clip'
  },
  {
    id: 'upload-trim',
    since: '1.8.0',
    needs: { contract: 'teamUploadTrim', min: 1 },
    uk: 'обрізання відео під час завантаження',
    en: 'trimming a video while uploading'
  },
  {
    id: 'folder-delivery',
    since: '1.8.0',
    needs: { contract: 'teamFolderDelivery', min: 1 },
    uk: 'скачування цілої теки',
    en: 'downloading a whole folder'
  },
  {
    id: 'restitch-parallel',
    since: '1.8.2',
    needs: { contract: 'teamRestitchParallel', min: 1 },
    uk: 'перезашивка кількох відео одночасно',
    en: 're-stitching several videos at once'
  },
  {
    id: 'clean-delivery',
    since: '1.7.0',
    needs: { contract: 'teamCleanDelivery', min: 1 },
    uk: 'скачування без метаданих',
    en: 'downloading without metadata'
  },
  {
    id: 'finder-actions',
    since: '1.8.4',
    needs: { capability: 'finder-compression' },
    platform: 'macos',
    uk: 'стискання й транскрибація просто з Finder',
    en: 'compressing and transcribing right from Finder'
  }
];

export interface InstalledApp {
  platform: string | null;
  capabilities: readonly string[];
  toolContracts: Partial<Record<string, number>> | null;
}

function has(app: InstalledApp, ability: AppAbility): boolean {
  return 'contract' in ability.needs
    ? (app.toolContracts?.[ability.needs.contract] ?? 0) >= ability.needs.min
    : app.capabilities.includes(ability.needs.capability);
}

/**
 * What an update to `offered` would really bring to this app. An ability the offered version
 * does not have either is left out: the window never promises what the download will not do.
 */
export function abilitiesGained(
  app: InstalledApp,
  offered: string | null,
  abilities: readonly AppAbility[] = APP_ABILITIES
): AppAbility[] {
  // An app that has not said what it can do is unknown, not incapable.
  if (!offered || !app.toolContracts) return [];
  return abilities.filter(ability => {
    if (ability.platform && ability.platform !== app.platform) return false;
    if (!ability.since) return false;
    const order = compareProductVersions(ability.since, offered);
    return order !== null && order <= 0 && !has(app, ability);
  });
}

/**
 * Whether a missing ability is missing because the app is old. Asked the moment a person
 * presses the action: «update» is said only when the offered version really does it.
 */
export function updateBrings(
  id: string,
  app: InstalledApp,
  offered: string | null,
  abilities: readonly AppAbility[] = APP_ABILITIES
): AppAbility | null {
  return abilitiesGained(app, offered, abilities).find(ability => ability.id === id) ?? null;
}

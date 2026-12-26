import type { InterfaceLanguage } from '@video-compressor/shared';

/**
 * Every word the agent itself puts on the person's screen: the file dialogs it opens
 * (files/picker.ts). What it answers over HTTP is codes, and the page has the words for them.
 */
export const agentWords = {
  pickVideos: { en: 'Select videos to compress', uk: 'Виберіть відео для стиснення' },
  pickMedia: {
    en: 'Select audio or video to transcribe',
    uk: 'Виберіть аудіо чи відео для транскрибування'
  },
  pickLandingZips: { en: 'Select landing ZIP archives', uk: 'Виберіть ZIP-архіви лендінгів' },
  pickLandingFolder: { en: 'Choose a landing folder', uk: 'Виберіть папку лендінгу' },
  pickLandingFolders: { en: 'Choose landing folders', uk: 'Виберіть папки лендінгів' },
  pickLandingsRoot: {
    en: 'Choose a folder that contains landings',
    uk: 'Виберіть папку, у якій лежать лендінги'
  },
  pickIntakeFolder: {
    en: 'Choose a folder to add to the team workspace',
    uk: 'Виберіть папку, яку додати в простір команди'
  },
  pickOutputFolder: { en: 'Choose output folder', uk: 'Виберіть папку для результатів' },
  filterVideos: { en: 'Videos', uk: 'Відео' },
  filterMedia: { en: 'Audio and video', uk: 'Аудіо та відео' },
  filterZips: { en: 'ZIP archives', uk: 'ZIP-архіви' },
  filterAll: { en: 'All files', uk: 'Усі файли' }
} as const satisfies Record<string, Record<InterfaceLanguage, string>>;

export type AgentWord = keyof typeof agentWords;

let read: () => InterfaceLanguage = () => 'en';

/** Set once at boot; a dialog asks at the moment it opens. */
export function setAgentLanguage(reader: () => InterfaceLanguage): void {
  read = reader;
}

export function say(word: AgentWord): string {
  return agentWords[word][read()];
}

import { useCallback } from 'react';
import { translate, useI18n, type Language, type TranslationKey } from '../i18n';

/**
 * The words of the update button, its window and the administrator's card (098).
 *
 * Not in the site's locale files: every reader downloads those before the first screen, and
 * these are read only once the button's own code is here.
 */
const en = {
  updateButtonVersion: 'Soty {version}',
  updateButtonUpdate: 'Update',
  updateButtonUpdateTo: 'Update to {version}',
  updateButtonDownload: 'Download update',
  updateButtonBack: 'Return to {version}',
  updateButtonDownloading: 'Downloading',
  updateButtonProgress: 'Downloading {percent}%',
  updateButtonWaiting: 'Finishing tasks',
  updateButtonInstalling: 'Updating',
  updateButtonRestart: 'Restart',
  updateButtonInstall: 'Install',
  updateButtonFailed: 'Update failed',
  updateButtonOffline: 'Soty is not running',
  updateHintLatest: 'Soty {version} is connected. Latest version',
  updateHintUnverified: 'Soty {version} is connected. Updates not checked',
  updateHintBack: 'Return to Soty {version}',
  updateHintAvailable: 'A new version is out: Soty {version}',
  updateHintRestart: 'Restart Soty and update',
  updateHintInstall: 'Install Soty {version}',
  updateWindowAsked: '{action} — in Soty {version}',
  updateWindowBack: 'Return to Soty {version}',
  updateWindowReady: 'Soty {version} is ready',
  updateWindowInstall: 'Install Soty {version}',
  updateWindowDownloading: 'Downloading Soty {version}',
  updateWindowWaiting: 'Soty is finishing tasks',
  updateWindowInstalling: 'Installing Soty {version}',
  updateWindowFailed: 'Soty did not update',
  updateWindowLatest: 'You have the latest version',
  updateWindowVersion: 'You have Soty {version}',
  updateWindowYouHave: 'You have {version}',
  updateWindowRecalled: 'Version {version} was recalled.',
  updateWindowMissing: 'Does not work in your version',
  updateWindowMissingToo: 'Also does not work in your version',
  updateWindowWhatsNew: 'What’s new',
  updateWindowUnverified: 'Could not check whether there is a newer one.',
  updateWindowWaitingBody: 'Then it updates and opens by itself.',
  updateWindowInstallingBody: 'Soty opens by itself.',
  updateWindowReadyBody: 'Soty finishes the current tasks, restarts and opens by itself.',
  updateWindowMacQuit: 'Right-click the Soty icon in the menu bar, then “Quit Soty”.',
  updateWindowWindowsQuit: 'Click the Soty icon in the tray by the clock, then “Quit”.',
  updateWindowOpenFile: 'Open the file {file} from Downloads.',
  updateWindowMacReplace: 'Drag Soty into Applications and click “Replace”.',
  updateWindowWindowsRun: 'In the blue window click “More info”, then “Run anyway”.',
  updateWindowByFile: 'Install Soty from the file.',
  updateWindowNoInternet: 'Check the internet connection and try again.',
  updateWindowNoSpace: 'The computer is out of free space. Free some up and try again.',
  updateWindowTryAgain: 'Try again.',
  updateWindowOpenMac: 'Open Soty from the Applications folder.',
  updateWindowOpenWindows: 'Open Soty from the Start menu.',
  updateWindowWas: 'It was version {version}',
  updateActCheck: 'Check again',
  updateActDownload: 'Download',
  updateActDownloadApp: 'Download Soty',
  updateActDownloadAgain: 'Download again',
  updateActDefer: 'Put off',
  adminUpdatePolicyTitle: 'Remind about the update every day',
  adminUpdatePolicyBelow: 'Versions older than',
  adminUpdatePolicyNobody: 'None',
  adminUpdatePolicyExample: 'For example, 1.8.5',
  adminUpdatePolicyDays: 'After how many days without an update',
  adminUpdatePolicySave: 'Save',
  adminUpdatePolicyLoadError: 'Could not load. Reload the page.',
  adminUpdatePolicyError: 'Could not save. Try again.'
};

const uk: Record<keyof typeof en, string> = {
  updateButtonVersion: 'Soty {version}',
  updateButtonUpdate: 'Оновити',
  updateButtonUpdateTo: 'Оновити до {version}',
  updateButtonDownload: 'Скачати оновлення',
  updateButtonBack: 'Повернути {version}',
  updateButtonDownloading: 'Завантажується',
  updateButtonProgress: 'Завантажується {percent}%',
  updateButtonWaiting: 'Завершує задачі',
  updateButtonInstalling: 'Оновлюється',
  updateButtonRestart: 'Перезапустити',
  updateButtonInstall: 'Встановити',
  updateButtonFailed: 'Не оновилось',
  updateButtonOffline: 'Soty не запущено',
  updateHintLatest: 'Soty {version} підключено. Остання версія',
  updateHintUnverified: 'Soty {version} підключено. Оновлення не перевірено',
  updateHintBack: 'Повернутися на Soty {version}',
  updateHintAvailable: 'Є нова версія Soty {version}',
  updateHintRestart: 'Перезапустити Soty й оновити',
  updateHintInstall: 'Встановити Soty {version}',
  updateWindowAsked: '{action} — у Soty {version}',
  updateWindowBack: 'Поверніться на Soty {version}',
  updateWindowReady: 'Soty {version} готова',
  updateWindowInstall: 'Встановіть Soty {version}',
  updateWindowDownloading: 'Завантажується Soty {version}',
  updateWindowWaiting: 'Soty завершує задачі',
  updateWindowInstalling: 'Встановлюється Soty {version}',
  updateWindowFailed: 'Soty не оновилась',
  updateWindowLatest: 'У вас остання версія',
  updateWindowVersion: 'У вас Soty {version}',
  updateWindowYouHave: 'У вас {version}',
  updateWindowRecalled: 'Версію {version} відкликано.',
  updateWindowMissing: 'Не працює на вашій версії',
  updateWindowMissingToo: 'Ще не працює на вашій версії',
  updateWindowWhatsNew: 'Що нового',
  updateWindowUnverified: 'Не вдалося дізнатися, чи є новіша.',
  updateWindowWaitingBody: 'Потім оновиться й відкриється сама.',
  updateWindowInstallingBody: 'Soty відкриється сама.',
  updateWindowReadyBody: 'Soty завершить поточні задачі, перезапуститься й відкриється сама.',
  updateWindowMacQuit: 'Натисніть значок Soty в рядку меню правою кнопкою, потім «Quit Soty».',
  updateWindowWindowsQuit: 'У треї біля годинника натисніть значок Soty, потім «Вийти».',
  updateWindowOpenFile: 'Відкрийте файл {file} із «Завантажень».',
  updateWindowMacReplace: 'Перетягніть Soty у «Програми» й натисніть «Замінити».',
  updateWindowWindowsRun:
    'У синьому вікні натисніть «Докладніше», потім «Виконати в будь-якому разі».',
  updateWindowByFile: 'Встановіть Soty з файлу.',
  updateWindowNoInternet: 'Перевірте інтернет і спробуйте ще раз.',
  updateWindowNoSpace: 'На комп’ютері бракує вільного місця. Звільніть місце і спробуйте ще раз.',
  updateWindowTryAgain: 'Спробуйте ще раз.',
  updateWindowOpenMac: 'Відкрийте Soty з теки «Програми».',
  updateWindowOpenWindows: 'Відкрийте Soty з меню «Пуск».',
  updateWindowWas: 'Була версія {version}',
  updateActCheck: 'Перевірити ще раз',
  updateActDownload: 'Скачати',
  updateActDownloadApp: 'Скачати Soty',
  updateActDownloadAgain: 'Скачати ще раз',
  updateActDefer: 'Відкласти',
  adminUpdatePolicyTitle: 'Нагадувати про оновлення щодня',
  adminUpdatePolicyBelow: 'Версіям, старшим за',
  adminUpdatePolicyNobody: 'Нікому',
  adminUpdatePolicyExample: 'Наприклад, 1.8.5',
  adminUpdatePolicyDays: 'Через скільки днів без оновлення',
  adminUpdatePolicySave: 'Зберегти',
  adminUpdatePolicyLoadError: 'Не вдалося завантажити. Оновіть сторінку.',
  adminUpdatePolicyError: 'Не вдалося зберегти. Спробуйте ще раз.'
};

export const updateWords = { en, uk };

export type UpdateWord = keyof typeof en;

/** `t` of the site, which also knows the words above. */
export type UpdateTranslate = (
  key: UpdateWord | TranslationKey,
  values?: Record<string, string | number>
) => string;

const own = (key: string): key is UpdateWord => Object.hasOwn(en, key);

export function translateUpdate(
  language: Language,
  key: UpdateWord | TranslationKey,
  values: Record<string, string | number> = {}
): string {
  if (!own(key)) return translate(language, key, values);
  return Object.entries(values).reduce(
    (text, [name, value]) => text.replaceAll(`{${name}}`, String(value)),
    updateWords[language][key]
  );
}

export function useUpdateWords(): { t: UpdateTranslate; language: Language } {
  const { language } = useI18n();
  const t = useCallback<UpdateTranslate>(
    (key, values) => translateUpdate(language, key, values),
    [language]
  );
  return { t, language };
}

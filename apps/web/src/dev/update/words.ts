import type { UpdateButtonState } from '../../updates/update-button';
import type { Os } from './model';

/** The mock's Ukrainian. It moves to the dictionaries with the components, once approved. */
export const WHATS_NEW = [
  'Замінюйте вставки у готовому відео',
  'Зберігайте відео зі Студії на комп’ютер',
  'Додавайте відео в кінець ролика'
];

export function buttonLabel(state: UpdateButtonState): string {
  switch (state.kind) {
    case 'latest':
      return 'Остання версія';
    case 'unverified':
      return `Soty ${state.version}`;
    case 'available':
      if (state.back) return `Повернути ${state.version ?? 'стабільну'}`;
      return state.how === 'native' ? 'Оновити' : 'Скачати оновлення';
    case 'downloading':
      return state.fraction === null
        ? 'Завантажується'
        : `Завантажується ${Math.round(state.fraction * 100)}%`;
    case 'installing':
      return state.waiting ? 'Завершує задачі' : 'Оновлюється';
    case 'ready':
      return state.how === 'native' ? 'Перезапустити' : 'Встановити';
    case 'failed':
      return 'Не оновилось';
    case 'offline':
      return 'Soty не запущено';
  }
}

/** The whole fact for a phone, where the button is only its icon, and for a screen reader. */
export function buttonHint(state: UpdateButtonState): string {
  switch (state.kind) {
    case 'latest':
      return `Остання версія, Soty ${state.version}`;
    case 'unverified':
      return `Soty ${state.version}. Оновлення не перевірено`;
    case 'available':
      if (state.back) return `Повернутися на Soty ${state.version ?? ''}`.trim();
      return `Є нова версія Soty ${state.version ?? ''}`.trim();
    case 'ready':
      return state.how === 'native'
        ? 'Перезапустити Soty й оновити'
        : `Встановити Soty ${state.version ?? ''}`.trim();
    default:
      return buttonLabel(state);
  }
}

export const FAILURES: Record<string, string> = {
  APP_UPDATE_DOWNLOAD_FAILED: 'Перевірте інтернет і спробуйте ще раз.',
  APP_UPDATE_DISK_FULL: 'На комп’ютері бракує вільного місця. Звільніть місце і спробуйте ще раз.'
};

export const installerName = (os: Os, version: string) =>
  os === 'macos' ? `Soty-v${version}-macOS-arm64.dmg` : `Soty-v${version}-Windows-x64.exe`;

import { counted } from '../../billing/counted';
import { translate, type Language } from '../../i18n';

/**
 * «Побачать 2 простори · ваших кліпів: 5»: who reads the inserts of a space once it gives them.
 * `spaces` are all the spaces of the team, this one among them.
 */
export const readersText = (language: Language, spaces: number, clips: number): string =>
  translate(language, 'crewReaders', {
    spaces: counted(language, 'space', Math.max(0, spaces - 1)),
    count: clips
  });

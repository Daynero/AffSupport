import { pluralCategory, type Language } from '../i18n';

/** 094 — what the atlas says of чарунки for a watched video. */
const plural = (language: Language, count: number, one: string, few: string, many: string) =>
  ({ one, few, many })[pluralCategory(language, count)];

const en = {
  noun: (cells: number) => plural('en', cells, 'credit', 'credits', 'credits'),
  left: (length: string) => `${length} left`,
  paid: 'Received',
  all: 'All credits received',
  more: (videos: number, cells: number) =>
    `${videos} more ${plural('en', videos, 'video', 'videos', 'videos')}, +${cells} ${en.noun(cells)}`
};
const uk: typeof en = {
  noun: cells => plural('uk', cells, 'чарунка', 'чарунки', 'чарунок'),
  left: length => `Ще ${length}`,
  paid: 'Отримано',
  all: 'Усі чарунки отримано',
  more: (videos, cells) =>
    `Ще ${videos} ${plural('uk', videos, 'ролик', 'ролики', 'роликів')}, +${cells} ${uk.noun(cells)}`
};

export const rewardWords: Record<Language, typeof en> = { en, uk };

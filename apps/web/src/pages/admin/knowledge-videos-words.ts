/** 094 — the words of the owner's lists of videos; they come with the administrator's page. */
const en = {
  adminKnowledgeTitle: 'Video hints',
  adminKnowledgeLink: 'YouTube link',
  adminKnowledgeDuration: 'Length, s',
  adminKnowledgePreview: 'Preview',
  adminKnowledgeSave: 'Save',
  adminKnowledgeBadLink: 'Not a YouTube video link',
  adminKnowledgeBadDuration: 'From 1 to 900 s',
  adminKnowledgeLoadFailed: 'Could not load the video hints.',
  adminKnowledgeSaveFailed: 'Could not save. Try again.',
  adminKnowledgeSaved: 'Saved',
  adminKnowledgeRefresh: 'Refresh',
  adminKnowledgeTitleUk: 'Title in Ukrainian',
  adminKnowledgeTitleEn: 'Title in English',
  adminKnowledgeOrder: 'No.',
  adminKnowledgeAdd: 'Add a video',
  adminKnowledgeUp: 'Move up',
  adminKnowledgeDown: 'Move down',
  adminKnowledgeRemove: 'Remove',
  adminKnowledgeRemoveTitle: 'Remove the video from the Atlas?',
  adminKnowledgeRemoveBody: '“{title}” leaves the Atlas for everyone. The video stays on YouTube.',
  adminKnowledgeRepeated: 'This place already has this video.'
};

const uk: Record<keyof typeof en, string> = {
  adminKnowledgeTitle: 'Відеопідказки',
  adminKnowledgeLink: 'Посилання YouTube',
  adminKnowledgeDuration: 'Довжина, с',
  adminKnowledgePreview: 'Прев’ю',
  adminKnowledgeSave: 'Зберегти',
  adminKnowledgeBadLink: 'Це не посилання на відео YouTube',
  adminKnowledgeBadDuration: 'Від 1 до 900 с',
  adminKnowledgeLoadFailed: 'Не вдалося завантажити відеопідказки.',
  adminKnowledgeSaveFailed: 'Не вдалося зберегти. Спробуйте ще раз.',
  adminKnowledgeSaved: 'Збережено',
  adminKnowledgeRefresh: 'Оновити',
  adminKnowledgeTitleUk: 'Назва українською',
  adminKnowledgeTitleEn: 'Назва англійською',
  adminKnowledgeOrder: '№',
  adminKnowledgeAdd: 'Додати відео',
  adminKnowledgeUp: 'Вище',
  adminKnowledgeDown: 'Нижче',
  adminKnowledgeRemove: 'Прибрати',
  adminKnowledgeRemoveTitle: 'Прибрати відео з Атласу?',
  adminKnowledgeRemoveBody: '«{title}» зникне з Атласу в усіх. На YouTube відео лишиться.',
  adminKnowledgeRepeated: 'Це відео вже є в цьому місці.'
};

export const knowledgeVideosWords = { en, uk };

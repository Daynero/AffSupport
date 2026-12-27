/**
 * The widget's words, in its own small dictionary (Finder widget).
 *
 * Not in the site's locale files: every reader of the site downloads those, and the site never
 * shows these words. Kept here, the site's chunks stay byte for byte what they were, and the
 * widget needs no lazy dictionary load before its first paint.
 */
const uk = {
  widgetCount: '{done} з {total}',
  widgetPreviews: 'Прев’ю',
  widgetPreviewsCount: 'Прев’ю · {done} з {total}',
  widgetEta: '≈ {minutes} хв',
  widgetPercent: '{percent} %',
  widgetDone: 'Готово',
  widgetFinishAfterThis: 'Завершити після цього',
  widgetCancelAll: 'Скасувати',
  widgetCancelItem: 'Скасувати',
  widgetRemoveItem: 'Прибрати',
  widgetRetry: 'Ще раз',
  widgetRevealFinder: 'Показати у Finder',
  widgetRevealExplorer: 'Показати в Провіднику',
  widgetCollapse: 'Згорнути',
  widgetExpand: 'Розгорнути',
  widgetClose: 'Закрити',
  widgetKindTranscription: 'Транскрибація',
  widgetKindCompress: 'Стиснення',
  widgetKindCompressTrim: 'Стиснення й обрізка',
  widgetKindConversion: 'Конвертація',
  widgetUnreachable: 'Soty не відповідає',
  widgetIdle: 'Немає задач'
};

export type WidgetKey = keyof typeof uk;

const en: Record<WidgetKey, string> = {
  widgetCount: '{done} of {total}',
  widgetPreviews: 'Previews',
  widgetPreviewsCount: 'Previews · {done} of {total}',
  widgetEta: '≈ {minutes} min',
  widgetPercent: '{percent}%',
  widgetDone: 'Done',
  widgetFinishAfterThis: 'Finish after this',
  widgetCancelAll: 'Cancel',
  widgetCancelItem: 'Cancel',
  widgetRemoveItem: 'Remove',
  widgetRetry: 'Try again',
  widgetRevealFinder: 'Show in Finder',
  widgetRevealExplorer: 'Show in Explorer',
  widgetCollapse: 'Collapse',
  widgetExpand: 'Expand',
  widgetClose: 'Close',
  widgetKindTranscription: 'Transcription',
  widgetKindCompress: 'Compression',
  widgetKindCompressTrim: 'Compression and trim',
  widgetKindConversion: 'Conversion',
  widgetUnreachable: 'Soty is not responding',
  widgetIdle: 'No tasks'
};

export const widgetStrings: Record<'uk' | 'en', Record<WidgetKey, string>> = { uk, en };

export type WidgetTranslate = (key: WidgetKey, values?: Record<string, string | number>) => string;

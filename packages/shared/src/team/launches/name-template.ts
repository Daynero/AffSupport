export type LaunchNameBlock<Field extends string> =
  | { kind: 'field'; field: Field }
  | { kind: 'text'; text: string }
  | { kind: 'separator'; text: string };

export function renderLaunchName<Field extends string>(
  blocks: readonly LaunchNameBlock<Field>[],
  values: Readonly<Partial<Record<Field, string>>>,
  maxLength: number
): { name: string; truncated: boolean } {
  let name = '';
  let separator = '';
  for (const block of blocks) {
    if (block.kind === 'separator') {
      if (name && !separator) separator = block.text;
      continue;
    }
    const value = block.kind === 'field' ? values[block.field] : block.text;
    if (!value?.trim()) continue;
    name += separator + value;
    separator = '';
  }

  name = name.trim();
  const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
  for (const { index, segment } of segmenter.segment(name)) {
    if (index + segment.length > maxLength) {
      return { name: name.slice(0, index).trimEnd(), truncated: true };
    }
  }

  return { name, truncated: false };
}

/**
 * `IN 40.mp4`, variation 2 → `IN 40_v2_catalog`: the one naming rule for a catalog sheet (024,
 * US15). The owner names the catalog on Meta the same way, so the sheet, the product and the ad
 * account all say which video and which variation it is.
 */
export function productCatalogName(videoName: string, variant: number, others = 0): string {
  const stem = videoName.replace(/\.[^.]+$/u, '');
  /* 062: a catalog of several creatives is named for the first, `+N` for the rest. */
  const more = Number.isSafeInteger(others) && others > 0 ? `+${others}` : '';
  return `${stem.length > 0 ? stem : videoName}${more}_v${variant}_catalog`;
}

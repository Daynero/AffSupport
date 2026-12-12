import {
  catalogFileName,
  catalogNameValues,
  renderLaunchName,
  type CatalogNameField,
  type LaunchNameBlock
} from '@video-compressor/shared';

/*
 * The result's catalog name as the Edge Function will write it. The server's `get_launch` knows
 * the video, the variation and the creative count but not the team's name template, so it
 * previews the default `<video>+N_v<N>_catalog` while the sheet is named by the template. With a
 * template the preview is the same render the server does (`renderLaunchName` with
 * `catalogNameValues`), fed by what the server did send.
 */
const PENDING = /^(.*)_v(\d+)_catalog$/su;

export function previewCatalogName(input: {
  pending: string | null | undefined;
  template: readonly LaunchNameBlock<CatalogNameField>[] | null | undefined;
  creativeCount: number;
  date?: string;
  offer?: string;
  buyer?: string;
}): string | null {
  const { pending, template } = input;
  if (!pending || !template) return pending ?? null;
  const parsed = PENDING.exec(pending);
  if (!parsed) return pending;
  const extra = input.creativeCount > 1 ? `+${input.creativeCount - 1}` : '';
  let stem = parsed[1] ?? '';
  if (extra && stem.endsWith(extra)) stem = stem.slice(0, -extra.length);
  const { name } = renderLaunchName(
    template,
    catalogNameValues({
      // A stem has had its extension cut; a dot inside it must not be cut again.
      fileName: `${stem}.mp4`,
      creativeCount: input.creativeCount,
      variant: Number(parsed[2]),
      ordinal: 1,
      date: input.date,
      offer: input.offer,
      buyer: input.buyer
    }),
    512
  );
  return name ? catalogFileName(name) : pending;
}

/**
 * The variation number is not right after the `_v` marker, or the marker is there and the number
 * is not: `…+1` `1` `_v` reads «ID_3+11_v_catalog» (Goor, 2026-12-08).
 */
export function catalogVariantMisplaced(
  blocks: readonly LaunchNameBlock<CatalogNameField>[]
): boolean {
  const marker = blocks.findIndex(block => block.kind === 'text' && /v$/iu.test(block.text.trim()));
  if (marker < 0) return false;
  const next = blocks[marker + 1];
  return !(next?.kind === 'field' && next.field === 'variant');
}

/**
 * The same blocks with the variation number put right after the `_v` marker: the number moves
 * from where it stood (before the marker) or is added when the template has none.
 */
export function catalogVariantAfterMarker(
  blocks: readonly LaunchNameBlock<CatalogNameField>[]
): LaunchNameBlock<CatalogNameField>[] {
  const marker = blocks.findIndex(block => block.kind === 'text' && /v$/iu.test(block.text.trim()));
  if (marker < 0) return [...blocks];
  const number = blocks.find(
    (block): block is Extract<LaunchNameBlock<CatalogNameField>, { kind: 'field' }> =>
      block.kind === 'field' && block.field === 'variant'
  ) ?? { kind: 'field' as const, field: 'variant' as const };
  const rest = blocks.filter(block => block !== number);
  const at = rest.findIndex(block => block.kind === 'text' && /v$/iu.test(block.text.trim()));
  return [...rest.slice(0, at + 1), number, ...rest.slice(at + 1)];
}

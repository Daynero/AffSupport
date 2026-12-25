import {
  CATALOG_VARIANT_COUNT_MAX,
  addCreatives,
  creativesPatch,
  draftCreatives,
  launchCreativeAlias,
  type LaunchCreativeKind,
  type LaunchDraft
} from '@video-compressor/shared';

/** 064: the shape lives in shared so the launch assistant stores creatives exactly like the form. */
export { creativesPatch, draftCreatives, withVariationCount } from '@video-compressor/shared';

export type PickedCreative = { id: string; name: string; kind: LaunchCreativeKind };
export type CreativeRefusal = 'selection' | 'mixed' | 'duplicate' | 'limit';

/**
 * What a settled choice changes in the draft as it stands now: the draft may have moved while
 * the files were on their way. A file already in it is never added twice.
 */
export function addPickedCreatives(
  draft: LaunchDraft,
  picked: readonly PickedCreative[]
): { patch: LaunchDraft | null; refusal: CreativeRefusal | null } {
  const [first] = picked;
  if (!first) return { patch: null, refusal: null };
  if (draft.method !== 'catalog') {
    if (picked.length !== 1) return { patch: null, refusal: 'selection' };
    return {
      patch: {
        materialId: first.id,
        creativeAlias: launchCreativeAlias(first.name),
        creatives: undefined,
        creativeKind: undefined,
        creativeLabel: undefined
      },
      refusal: null
    };
  }
  const current = draftCreatives(draft);
  const known = new Set(current.map(creative => creative.materialId));
  const fresh = picked.filter(item => !known.has(item.id));
  if (fresh.length === 0) return { patch: null, refusal: 'duplicate' };
  if (current.length > 0 && draft.creativeKind && draft.creativeKind !== first.kind)
    return { patch: null, refusal: 'mixed' };
  if (current.length + fresh.length > CATALOG_VARIANT_COUNT_MAX)
    return { patch: null, refusal: 'limit' };
  const next = addCreatives(
    current,
    fresh.map(item => ({ materialId: item.id, alias: launchCreativeAlias(item.name) })),
    draft.catalog?.productCount ?? current.length
  );
  return {
    patch: creativesPatch(draft, next.creatives, first.kind, next.productCount),
    refusal: fresh.length < picked.length ? 'duplicate' : null
  };
}

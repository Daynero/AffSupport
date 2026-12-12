import {
  catalogUpdateFieldAllowed,
  type CatalogUpdateField,
  type CatalogUpdateProfile
} from '@video-compressor/shared';

/** The ticks of a catalog's update: the shared five, and whether the update changes IDs. */
export type CatalogToggleField = CatalogUpdateField | 'changeIds';

/**
 * Whether a catalog offers a tick. Keeping IDs is offered to every catalog — several videos or
 * pictures change nothing about what an ID is — but only where the server says the choice: an
 * older one changes IDs at every update and has no field to switch.
 */
export function catalogFieldAllowed(
  profile: Pick<CatalogUpdateProfile, 'creativeKind' | 'creatives' | 'changeIds'> &
    Partial<Pick<CatalogUpdateProfile, 'restitch'>>,
  field: CatalogToggleField,
  space: { r2?: boolean } = {}
): boolean {
  return field === 'changeIds'
    ? profile.changeIds !== undefined
    : catalogUpdateFieldAllowed(profile, field, space);
}

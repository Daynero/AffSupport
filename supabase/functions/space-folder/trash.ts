/**
 * What a person throws away in the folder, and how it comes back. The database judges it; nothing is erased
 * for good from a folder, only in Soty.
 */
import { isRecord } from '../_shared/validation.ts';
import { replyTo } from './answers.ts';
import {
  badField,
  count,
  HASH,
  intent,
  jsonBody,
  OP,
  optional,
  pass,
  text,
  UUID,
  type Route
} from './request.ts';

/** A larger gesture comes in several requests with one `group`. */
export const MAX_TRASHED_ITEMS = 500;
/** That many items with their versions are more than a usual body. */
const MAX_BODY_BYTES = 128 * 1024;

/** The database takes an `integer` here, and would answer a larger number with an error of its own. */
const MOST_CONFIRMED = 2 ** 31 - 1;

const few = (value: unknown, field: string): unknown[] => {
  if (!Array.isArray(value) || !value.length || value.length > MAX_TRASHED_ITEMS)
    throw badField(field);
  return value;
};
/** The same row twice would say two things about it. */
const once = (ids: string[], field: string) => {
  if (new Set(ids.map(id => id.toLowerCase())).size !== ids.length) throw badField(field);
};
const group = (value: unknown) => text(value, OP, 'group');

export const trashItems: Route = async (request, _url, deps) => {
  const args = await pass(request);
  const body = await jsonBody(request, MAX_BODY_BYTES);
  const items = few(body.items, 'items').map(item => {
    if (!isRecord(item)) throw badField('items');
    return {
      id: text(item.id, UUID, 'id'),
      // What the person saw. Without it a file of a colleague would go with the folder, unseen.
      seen: count(item.seen, 'seen'),
      baseContentV: optional(item.baseContentV, value => text(value, HASH, 'baseContentV'))
    };
  });
  once(
    items.map(item => item.id),
    'items'
  );
  return replyTo(
    await deps.rpc('service_space_folder_trash', {
      ...args,
      p_op: intent(body.op),
      p_epoch: text(body.epoch, UUID, 'epoch'),
      p_group: group(body.group),
      p_items: items,
      p_confirmed: optional(body.confirmed, value => count(value, 'confirmed', MOST_CONFIRMED))
    })
  );
};

export const restoreItems: Route = async (request, _url, deps) => {
  const args = await pass(request);
  const body = await jsonBody(request, MAX_BODY_BYTES);
  const ids = optional(body.ids, value => few(value, 'ids').map(id => text(id, UUID, 'ids')));
  if (ids) once(ids, 'ids');
  const gesture = optional(body.group, group);
  // Either the rows or the gesture: together they could mean two things.
  if ((ids === null) === (gesture === null)) throw badField(ids ? 'group' : 'ids');
  return replyTo(
    await deps.rpc('service_space_folder_restore', {
      ...args,
      p_op: intent(body.op),
      p_ids: ids,
      p_group: gesture
    })
  );
};

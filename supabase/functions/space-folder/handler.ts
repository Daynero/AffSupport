/**
 * space-folder: a space of Soty as a folder on a computer. Everything is decided by the database
 * (`service_space_folder_*`); this function checks the form of a request, turns the secret into its hash
 * and the answer into HTTP (`answers.ts`).
 *
 * `/available`, `/mount` and `/sign-out` are asked in the session of a person, by a page of Soty or by the
 * program before it has a pass. All the others are asked by the program on the computer: `Authorization: Bearer <token of the
 * folder>` and the hash of the hardware in `x-soty-host-hash`. No page may read their answers, so they send no
 * CORS header.
 *
 *   POST /available    {team} → `folder`: may this person have this space as a folder, or why not
 *   POST /mount        {team, installation, hostHash, tokenHash} → the pass; the token stays on the computer
 *   GET  /snapshot     ?after&cursor → a page of the list
 *   GET  /changes      ?epoch&since[&missed=true] → the changes and the name of the channel
 *   POST /check        {spaces: [{token, epoch, seq, channelHash}]} → 204, or the spaces that need something
 *   POST /folders      {op, parent, name} → the new folder, or `existing: true` and the one that is there
 *   POST /items/update {op, id, name?, parent?, baseMetaV?} → the row renamed, moved, or both
 *   POST /items/trash  {op, epoch, group, confirmed?, items: [{id, seen, baseContentV?}]} → into the trash of
 *                      Soty, with `refused` for what stayed and `usedIn` for the open launches and tasks
 *   POST /items/restore {op, ids | group} → back from the trash: these rows, or what one gesture threw away
 *   POST /uploads      {op, parent, name, size, contentId, savedAt, contentType?, itemId?, baseContentV?,
 *                      mayAlreadyExist?} → `done: true` with the change, or the plan of the parts
 *   POST /uploads/parts    {id, parts: [{n, md5}]} → an address for each of them
 *   POST /uploads/complete {id, parent?} → the change, with `conflict` when it went beside the file
 *   POST /uploads/abort    {id}
 *   POST /download     {id, contentV?} → the row and an address for ten minutes
 *   POST /token/renew  {tokenHash} → the new term of the pass
 *   POST /unmount      → the computer has left
 *   POST /sign-out     {installation, hostHash} → the folders of this person on this computer are over
 *
 * A request that changes something brings `op`, made once for one intent of the person. The same one again
 * is answered with `repeat: true` and changes nothing. Whatever is null in a body is not there.
 *
 * A token, its hash, the name of a channel and an address of R2 open a space, so none of them goes into a
 * log or an error.
 */
import { TeamFunctionError } from '../_shared/errors.ts';
import { isRecord } from '../_shared/validation.ts';
import { INTERNAL, refusal, replyTo, storageReply, UNAUTHORIZED, type Reply } from './answers.ts';
import {
  badField,
  count,
  digits,
  HASH,
  hostHash,
  INSTALLATION,
  intent,
  jsonBody,
  newName,
  optional,
  pass,
  Refused,
  sha256,
  SpaceFolderDatabaseError,
  text,
  TOKEN,
  UUID,
  type Route,
  type SpaceFolderDeps
} from './request.ts';
import { abortUpload, completeUpload, download, signParts, startUpload } from './transfer.ts';
import { restoreItems, trashItems } from './trash.ts';

/** One computer asks about all its spaces at once. */
export const MAX_CHECKED_SPACES = 100;
/** `busy` is somebody else opening the same space; it is over in a moment. */
export const BUSY_REPEATS = 5;

async function signedIn(request: Request, deps: SpaceFolderDeps): Promise<string> {
  const person = await deps.person(request);
  if (!person) throw new Refused(UNAUTHORIZED);
  return person;
}

const available: Route = async (request, _url, deps) => {
  const person = await signedIn(request, deps);
  const { team } = await jsonBody(request);
  return replyTo(
    await deps.rpc('service_space_folder_available', {
      p_actor: person,
      p_team: text(team, UUID, 'team')
    })
  );
};

const mount: Route = async (request, _url, deps) => {
  const person = await signedIn(request, deps);
  const body = await jsonBody(request);
  const reply = replyTo(
    await deps.rpc('service_space_folder_mount', {
      p_actor: person,
      p_team: text(body.team, UUID, 'team'),
      p_installation: text(body.installation, INSTALLATION, 'installation'),
      p_host_hash: text(body.hostHash, HASH, 'hostHash'),
      p_token_hash: text(body.tokenHash, HASH, 'tokenHash')
    })
  );
  if (reply.status !== 200) return reply;
  return { status: 200, body: { ...reply.body, person } };
};

const snapshot: Route = async (request, url, deps) => {
  const [after, cursor] = [url.searchParams.get('after'), url.searchParams.get('cursor')];
  // One without the other is a page of nothing: a list with a hole, or a cursor nobody gave.
  if ((after === null) !== (cursor === null)) throw badField(after === null ? 'after' : 'cursor');
  return replyTo(
    await deps.rpc('service_space_folder_snapshot', {
      ...(await pass(request)),
      p_after: after === null ? null : text(after, UUID, 'after'),
      p_cursor: cursor === null ? null : digits(cursor, 'cursor')
    })
  );
};

const changes: Route = async (request, url, deps) =>
  replyTo(
    await deps.rpc('service_space_folder_changes', {
      ...(await pass(request)),
      p_epoch: text(url.searchParams.get('epoch'), UUID, 'epoch'),
      p_since: digits(url.searchParams.get('since'), 'since'),
      p_missed: url.searchParams.get('missed') === 'true'
    })
  );

const check: Route = async (request, _url, deps) => {
  const host = hostHash(request);
  const { spaces } = await jsonBody(request);
  if (!Array.isArray(spaces) || !spaces.length || spaces.length > MAX_CHECKED_SPACES)
    throw badField('spaces');
  const asked = await Promise.all(
    spaces.map(async (space: unknown) => {
      if (!isRecord(space)) throw badField('spaces');
      return {
        token: await sha256(text(space.token, TOKEN, 'token')),
        epoch: text(space.epoch, UUID, 'epoch').toLowerCase(),
        seq: count(space.seq, 'seq'),
        channelHash: text(space.channelHash, HASH, 'channelHash')
      };
    })
  );
  const answers = await deps.rpc('service_space_folder_check', {
    p_host_hash: host,
    p_spaces: asked
  });
  if (!Array.isArray(answers)) return INTERNAL;
  if (!answers.length) return { status: 204, body: {} };
  const told: Record<string, unknown>[] = [];
  for (const answer of answers) {
    if (!isRecord(answer) || !Number.isSafeInteger(answer.place)) return INTERNAL;
    const { place, kind, epoch } = answer;
    // By its place in the question: a token has no business in an answer. The same `error` as a request
    // about that one space would get; without one the space has something new.
    if (kind === 'behind') told.push({ place, epoch });
    else if (kind === 'closed' || kind === 'unknown') {
      const reply = replyTo(answer);
      if (reply.status === 500) return INTERNAL;
      told.push({ place, ...reply.body });
    } else return INTERNAL;
  }
  return { status: 200, body: { spaces: told } };
};

const createFolder: Route = async (request, _url, deps) => {
  const args = await pass(request);
  const body = await jsonBody(request);
  return replyTo(
    await deps.rpc('service_space_folder_create', {
      ...args,
      p_op: intent(body.op),
      p_parent: text(body.parent, UUID, 'parent'),
      p_name: newName(body.name)
    })
  );
};

const updateItem: Route = async (request, _url, deps) => {
  const args = await pass(request);
  const body = await jsonBody(request);
  // That is /items/trash, which asks for more. A program that sent it here must not hear that all went well.
  if (optional(body.trash, value => value) !== null) throw badField('trash');
  return replyTo(
    await deps.rpc('service_space_folder_update', {
      ...args,
      p_op: intent(body.op),
      p_id: text(body.id, UUID, 'id'),
      p_name: optional(body.name, newName),
      p_parent: optional(body.parent, value => text(value, UUID, 'parent')),
      p_base_meta_v: optional(body.baseMetaV, value => count(value, 'baseMetaV'))
    })
  );
};

const renew: Route = async (request, _url, deps) => {
  const args = await pass(request);
  const { tokenHash } = await jsonBody(request);
  return replyTo(
    await deps.rpc('service_space_folder_renew', {
      ...args,
      p_new_token_hash: text(tokenHash, HASH, 'tokenHash')
    })
  );
};

/** To leave is what was asked for, so `closed` is a success here, also the second time. */
const unmount: Route = async (request, _url, deps) => {
  const reply = replyTo(await deps.rpc('service_space_folder_unmount', await pass(request)));
  return reply.body.error === 'MOUNT_CLOSED'
    ? { status: 200, body: { reason: reply.body.reason } }
    : reply;
};

/**
 * «Вийти» on the page: whatever the program there says, its next request about any space of this person
 * hears `MOUNT_CLOSED {reason: SIGNED_OUT, epoch}`. Nothing open is a success too.
 */
const signOut: Route = async (request, _url, deps) => {
  const person = await signedIn(request, deps);
  const body = await jsonBody(request);
  return replyTo(
    await deps.rpc('service_space_folder_sign_out', {
      p_actor: person,
      p_installation: text(body.installation, INSTALLATION, 'installation'),
      p_host_hash: text(body.hostHash, HASH, 'hostHash')
    })
  );
};

/** `page`: a page of Soty may read the answer. */
const ROUTES = new Map<string, { method: 'GET' | 'POST'; answer: Route; page?: true }>([
  ['/available', { method: 'POST', answer: available, page: true }],
  ['/mount', { method: 'POST', answer: mount, page: true }],
  ['/snapshot', { method: 'GET', answer: snapshot }],
  ['/changes', { method: 'GET', answer: changes }],
  ['/check', { method: 'POST', answer: check }],
  ['/folders', { method: 'POST', answer: createFolder }],
  ['/items/update', { method: 'POST', answer: updateItem }],
  ['/items/trash', { method: 'POST', answer: trashItems }],
  ['/items/restore', { method: 'POST', answer: restoreItems }],
  ['/uploads', { method: 'POST', answer: startUpload }],
  ['/uploads/parts', { method: 'POST', answer: signParts }],
  ['/uploads/complete', { method: 'POST', answer: completeUpload }],
  ['/uploads/abort', { method: 'POST', answer: abortUpload }],
  ['/download', { method: 'POST', answer: download }],
  ['/token/renew', { method: 'POST', answer: renew }],
  ['/unmount', { method: 'POST', answer: unmount }],
  ['/sign-out', { method: 'POST', answer: signOut, page: true }]
]);

export function spaceFolderPath(url: URL): string {
  const marker = '/space-folder';
  const index = url.pathname.indexOf(marker);
  return index < 0 ? '/' : url.pathname.slice(index + marker.length) || '/';
}

const response = ({ status, body, headers }: Reply, cors: Record<string, string>) =>
  new Response(status === 204 ? null : JSON.stringify(body), {
    status,
    headers: {
      'cache-control': 'no-store',
      ...(status === 204 ? {} : { 'content-type': 'application/json; charset=utf-8' }),
      ...headers,
      ...cors
    }
  });

export async function handleSpaceFolder(
  request: Request,
  deps: SpaceFolderDeps
): Promise<Response> {
  const path = spaceFolderPath(new URL(request.url));
  const route = ROUTES.get(path);
  // A path nobody knows can be anything, a token by mistake too, so it is not repeated in the log.
  const name = route ? path : 'unknown';
  const page = route?.page === true && request.headers.has('origin');
  const cors = page ? deps.cors(request) : {};
  let reply: Reply;
  try {
    if (!route) reply = refusal(404, 'NOT_FOUND');
    else if (!cors) reply = refusal(403, 'ORIGIN_NOT_ALLOWED');
    else if (page && request.method === 'OPTIONS') reply = { status: 204, body: {} };
    else if (request.method !== route.method)
      reply = refusal(405, 'METHOD_NOT_ALLOWED', {}, { allow: route.method });
    else reply = await route.answer(request, new URL(request.url), patient(deps));
  } catch (error) {
    if (error instanceof Refused) reply = error.reply;
    else {
      reply = error instanceof TeamFunctionError ? storageReply(error) : INTERNAL;
      deps.log({
        route: name,
        failure: error instanceof Error ? error.name : typeof error,
        code:
          error instanceof SpaceFolderDatabaseError || error instanceof TeamFunctionError
            ? error.code
            : undefined
      });
    }
  }
  if (reply.status >= 400)
    deps.log({
      route: name,
      status: reply.status,
      error: reply.body.error,
      reason: reply.body.reason,
      field: reply.body.field
    });
  return response(reply, cors ?? {});
}

/** The same requests, with `busy` asked again: each time in a new transaction, as the database wants. */
function patient(deps: SpaceFolderDeps): SpaceFolderDeps {
  return {
    ...deps,
    rpc: async (name, args) => {
      for (let repeat = 0; ; repeat += 1) {
        const answer = await deps.rpc(name, args);
        if (!isRecord(answer) || answer.kind !== 'busy' || repeat === BUSY_REPEATS) return answer;
        await deps.pause(100 + Math.random() * 200);
      }
    }
  };
}

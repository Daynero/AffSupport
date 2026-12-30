/** Files of a space: find, link, rename, move, copy, put into the trash, and upload. */
// @deno-types="../../../../packages/shared/dist/team/space-storage-md5.d.ts"
import { spaceMd5HexToBase64 } from '../../../../packages/shared/dist/team/space-storage-md5.js';
import {
  spaceContentId,
  spacePartBytes,
  spacePartCount
} from '../../../../packages/shared/dist/team/space-storage.js';
import { TeamFunctionError } from '../../_shared/errors.ts';
import { spaceRpcError } from '../../space-storage/handler.ts';
import { mutateMaterials, parseMutateCommand } from '../../space-storage/mutate.ts';
import { issueShareLink } from '../../space-storage/read.ts';
import {
  admitUpload,
  completeUpload,
  parseAdmitCommand,
  parsePartsCommand,
  signUploadParts
} from '../../space-storage/uploads.ts';
import { ToolError } from '../access.ts';
import type { InputSchema } from '../input-schema.ts';
import type { Args, Tool, ToolContext } from '../tool.ts';
import {
  CURSOR,
  findFile,
  findOne,
  fromCursor,
  id,
  isRow,
  isUuid,
  limit,
  pageSize,
  pick,
  requireSotyStorage,
  rows,
  toCursor,
  words,
  type Row
} from './common.ts';

const KINDS = ['folder', 'video', 'image', 'landing', 'archive', 'transcript', 'document', 'other'];
const FILES: InputSchema = {
  type: 'array',
  items: { type: 'string', minLength: 1, maxLength: 260 },
  minItems: 1,
  maxItems: 50,
  description: 'Files or folders: ids or exact names.'
};
const FOLDER = words('Folder: id or exact name, or «root» for the top of the space.', 260);

const shown = (row: Row): Row =>
  pick(row, {
    id: 'id',
    name: 'name',
    kind: 'kind',
    type: 'category',
    bytes: 'sizeBytes',
    changed_at: 'modifiedAt',
    folder: 'parentFolderId',
    geo: 'geo',
    language: 'language',
    offer: 'offer',
    note: 'note',
    tags: 'tags',
    beside: 'companionOf',
    beside_as: 'companionKind'
  });

/** Null is the top of the space. */
async function folderId(context: ToolContext, wanted: unknown): Promise<string | null> {
  if (wanted === undefined || wanted === 'root') return null;
  if (isUuid(wanted)) return wanted;
  const found = await context.rpc<Row>('search_materials', {
    p_team: context.space.id,
    p_query: wanted,
    p_page_size: 50,
    p_kind: ['folder'],
    p_recursive: true
  });
  return String(findOne('folder', rows(found?.items), wanted as string, row => [row.name]).id);
}

const findFiles: Tool = {
  name: 'find_files',
  title: 'Files',
  description:
    'Looks for files by words in the name, note or transcript, or, without search, lists one folder. Gives ids, names, sizes and notes. The words of a transcript are found, not returned.',
  level: 'read',
  spaced: true,
  properties: {
    search: words('Words to look for.', 200),
    folder: FOLDER,
    kind: { type: 'string', enum: KINDS, description: 'Only this kind.' },
    limit: limit(100),
    cursor: CURSOR
  },
  run: async (args, context) => {
    const cursor = fromCursor(args);
    const size = pageSize(args);
    const folder = await folderId(context, args.folder);
    const kinds = args.kind === undefined ? null : [args.kind];
    if (args.search !== undefined) {
      const page = Math.max(1, Math.min(10_000, Number(cursor?.page ?? 1) || 1));
      const found = await context.rpc<Row>('search_materials', {
        p_team: context.space.id,
        p_query: args.search,
        p_page: page,
        p_page_size: size,
        p_kind: kinds,
        ...(folder ? { p_parent_folder_id: folder } : {}),
        p_recursive: true
      });
      const total = Number(found?.total ?? 0);
      return {
        data: {
          total,
          files: rows(found?.items).map(shown),
          ...(page * size < total ? toCursor({ page: String(page + 1) }) : {})
        }
      };
    }
    const found = await context.rpc<Row>('list_team_folder_page', {
      p_team: context.space.id,
      p_parent_folder_id: folder,
      p_kind: kinds,
      p_after_sort_key: cursor?.sortKey ?? null,
      p_after_id: cursor?.id ?? null,
      p_limit: size
    });
    return {
      data: {
        total: found?.total ?? 0,
        files: rows(found?.rows).map(shown),
        ...toCursor(isRow(found?.next) ? found.next : null)
      }
    };
  }
};

const listTrash: Tool = {
  name: 'list_trash',
  title: 'Trash',
  description: 'What lies in the trash and when it is deleted for good. change_files restores it.',
  level: 'read',
  spaced: true,
  properties: { limit: limit(100), cursor: CURSOR },
  run: async (args, context) => {
    const cursor = fromCursor(args);
    const size = pageSize(args);
    const list = rows(
      await context.rpc('list_team_trashed_materials_v2', {
        p_team: context.space.id,
        p_limit: size,
        p_before: cursor?.at ?? null,
        p_before_id: cursor?.id ?? null
      })
    );
    const last = list.at(-1);
    return {
      data: {
        files: list.map(row =>
          pick(row, {
            id: 'id',
            name: 'name',
            kind: 'kind',
            was_in: 'parent_path_hint',
            trashed_at: 'trashed_at',
            deleted_for_good_at: 'delete_after'
          })
        ),
        ...(list.length === size && last ? toCursor({ at: last.trashed_at, id: last.id }) : {})
      }
    };
  }
};

/** The database as the storage functions expect it: an answer, or their own error thrown. */
function storageDeps(context: ToolContext) {
  const rpc = async (name: string, args: Record<string, unknown>) => {
    const { data, error } = await context.client.rpc(name, args);
    if (error) throw spaceRpcError(error, name);
    return data;
  };
  return {
    actorId: context.person,
    rpc,
    journal: context.services.journal,
    operationId: crypto.randomUUID(),
    client: { kind: 'server' as const, version: context.services.build }
  };
}

const getFileLink: Tool = {
  name: 'get_file_link',
  title: 'Public link of a file',
  description:
    'The public link of one file: anybody who has it opens the file. The same file always has the same link.',
  level: 'write',
  repeatable: true,
  spaced: true,
  properties: { file: words('File: id or exact name.', 260) },
  required: ['file'],
  run: async (args, context) => {
    requireSotyStorage(context);
    const file = await findFile(context, args.file as string);
    const deps = storageDeps(context);
    const link = await issueShareLink(
      { teamId: context.space.id, materialId: String(file.id) },
      {
        ...deps,
        userRpc: deps.rpc,
        config: await context.services.links(),
        ...(context.services.pause ? { pause: context.services.pause } : {})
      }
    );
    return {
      data:
        'url' in link
          ? { file: file.id, name: file.name, url: link.url }
          : { file: file.id, preparing: true, what_to_do: 'Ask again in 10 seconds.' },
      ref: { file: file.id }
    };
  }
};

const ACTIONS = ['rename', 'move', 'copy', 'create_folder', 'trash', 'restore'];

async function namedFiles(args: Args, context: ToolContext): Promise<Row[]> {
  if (args.files === undefined)
    throw new ToolError('INVALID_ARGUMENTS', 'files: say which files or folders');
  const found = new Map<string, Row>();
  for (const wanted of args.files as string[]) {
    const file = await findFile(context, wanted);
    found.set(String(file.id), file);
  }
  return [...found.values()];
}

/** What goes with a folder: everything inside it, however deep. */
async function countInside(context: ToolContext, folder: string): Promise<number> {
  const found = await context.rpc<Row>('search_materials', {
    p_team: context.space.id,
    p_query: '',
    p_page_size: 1,
    p_parent_folder_id: folder,
    p_recursive: true
  });
  return Number(found?.total ?? 0);
}

const changeFiles: Tool = {
  name: 'change_files',
  title: 'Change files',
  description:
    'Renames, moves, copies, makes a folder, puts files into the trash or takes them back. Trash is asked twice. Nothing here deletes for good, but the trash empties itself: list_trash says when.',
  level: 'write',
  spaced: true,
  destructive: true,
  properties: {
    action: { type: 'string', enum: ACTIONS, description: 'What to do.' },
    files: { ...FILES, description: `${FILES.description} To restore, ids from list_trash.` },
    name: words('New name, for rename and create_folder.', 255),
    to_folder: FOLDER
  },
  required: ['action'],
  asksFirst: args => args.action === 'trash',
  preview: async (args, context) => {
    requireSotyStorage(context);
    const files = await namedFiles(args, context);
    const effect = await context.rpc<Row>('space_deletion_effect', {
      p_team: context.space.id,
      p_ids: files.map(file => file.id)
    });
    const list: Row[] = [];
    for (const file of files)
      list.push({
        ...pick(file, { id: 'id', name: 'name', kind: 'kind', revision: 'materialRevision' }),
        ...(file.kind === 'folder'
          ? { files_inside: await countInside(context, String(file.id)) }
          : {})
      });
    const names = (value: unknown) => rows(value).map(row => pick(row, { id: 'id', name: 'name' }));
    return {
      into_trash: list,
      ...(rows(effect?.leaving).length ? { catalogs_that_stop: names(effect.leaving) } : {}),
      ...(rows(effect?.standing).length
        ? { used_by_catalogs_that_stay: names(effect.standing) }
        : {})
    };
  },
  run: async (args, context) => {
    requireSotyStorage(context);
    const { action } = args;
    const makes = action === 'create_folder';
    if ((makes || action === 'rename') && args.name === undefined)
      throw new ToolError('INVALID_ARGUMENTS', 'name: is needed');
    if ((action === 'move' || action === 'copy') && args.to_folder === undefined)
      throw new ToolError('INVALID_ARGUMENTS', 'to_folder: is needed; «root» is the top');
    // A trashed file is not found by name any more, only by the id list_trash gave.
    const chosen = makes
      ? []
      : action === 'restore'
        ? ((args.files as string[] | undefined) ?? [])
        : (await namedFiles(args, context)).map(file => String(file.id));
    const folder = args.to_folder === undefined ? null : await folderId(context, args.to_folder);
    const result = await mutateMaterials(
      parseMutateCommand({
        teamId: context.space.id,
        action,
        materialIds: chosen,
        ...(args.name === undefined ? {} : { name: args.name }),
        ...(action === 'move' || action === 'copy' ? { targetFolderId: folder } : {}),
        ...(makes ? { parentMaterialId: folder, ensure: true } : {})
      }),
      storageDeps(context)
    );
    const files = result.materials.map(file => ({ id: file.id, name: file.name }));
    return { data: { done: true, files }, ref: { files: files.map(file => file.id) } };
  }
};

const describeFiles: Tool = {
  name: 'describe_file',
  title: 'Note and marks of a file',
  description:
    'Sets the note, offer, geo, language or tags of one file. Only what you give changes; an empty text clears it.',
  level: 'write',
  spaced: true,
  properties: {
    file: words('File: id or exact name.', 260),
    note: { type: 'string', maxLength: 4000, description: 'Note of the file.' },
    offer: { type: 'string', maxLength: 160, description: 'Offer the file is for.' },
    geo: { type: 'string', maxLength: 10, description: 'Country code, like TR.' },
    language: { type: 'string', maxLength: 10, description: 'Language code, like tr.' },
    tags: {
      type: 'array',
      items: { type: 'string', minLength: 1, maxLength: 60 },
      maxItems: 20,
      description: 'All tags of the file, in place of the ones it has.'
    }
  },
  required: ['file'],
  run: async (args, context) => {
    const file = await findFile(context, args.file as string);
    const patch: Row = {};
    for (const field of ['note', 'offer', 'geo', 'language'])
      if (args[field] !== undefined) patch[field] = args[field] === '' ? null : args[field];
    if (args.tags !== undefined) patch.tags = args.tags;
    if (!Object.keys(patch).length)
      throw new ToolError('INVALID_ARGUMENTS', 'Give at least one field to change.');
    await context.rpc('update_material_metadata', {
      p_team: context.space.id,
      p_material: file.id,
      p_patch: patch
    });
    return { data: { done: true, file: file.id }, ref: { file: file.id } };
  }
};

/** Every part has its own long address, and an answer of more of them does not fit a client. */
const UPLOAD_PARTS = 24;

const uploadFile: Tool = {
  name: 'upload_file',
  title: 'Upload a file: start',
  description:
    'Starts an upload from the machine you work on; needs a shell. First cut the file into parts of 16777216 bytes (the last one is the rest) and count the md5 of each. The answer gives an address for each part: send it with HTTP PUT and exactly the given headers, then call finish_upload. Up to 384 MB; larger files the person uploads in Soty.',
  level: 'write',
  spaced: true,
  properties: {
    name: words('File name with its extension.', 255),
    bytes: {
      type: 'integer',
      minimum: 1,
      maximum: 2_000_000_000,
      description: 'Size of the file.'
    },
    md5: {
      type: 'array',
      items: { type: 'string', pattern: '^[0-9a-f]{32}$' },
      minItems: 1,
      maxItems: UPLOAD_PARTS,
      description: 'md5 of each part in order, hex.'
    },
    content_type: {
      type: 'string',
      maxLength: 100,
      pattern: '^[a-z0-9.+-]+/[a-z0-9.+-]+$',
      description: 'Like video/mp4.'
    },
    folder: FOLDER
  },
  required: ['name', 'bytes', 'md5'],
  run: async (args, context) => {
    requireSotyStorage(context);
    const bytes = args.bytes as number;
    const md5 = args.md5 as string[];
    const size = spacePartBytes(bytes);
    if (spacePartCount(bytes) > UPLOAD_PARTS)
      throw new ToolError(
        'STORAGE_OBJECT_TOO_LARGE',
        'The person uploads a file this big in Soty.'
      );
    const content = await spaceContentId(bytes, md5);
    if (!content.ok)
      throw new ToolError(
        'INVALID_ARGUMENTS',
        `md5: ${bytes} bytes are ${spacePartCount(bytes)} parts of ${size} bytes`
      );
    const bucket = context.services.bucket();
    if (!bucket) throw new TeamFunctionError('STORAGE_UNAVAILABLE');
    const deps = { ...storageDeps(context), bucket };
    const admitted = await admitUpload(
      parseAdmitCommand({
        teamId: context.space.id,
        parentMaterialId: await folderId(context, args.folder),
        name: args.name,
        contentType: args.content_type ?? null,
        bytes: String(bytes),
        contentId: content.contentId,
        ingress: 'explorer',
        idempotencyKey: await context.requestKey('admit')
      }),
      deps
    );
    if (admitted.kind === 'exists')
      return {
        data: { done: true, file: admitted.materialId, note: 'The space already had these bytes.' },
        ref: { file: admitted.materialId }
      };
    const { parts } = await signUploadParts(
      admitted.uploadId,
      parsePartsCommand({
        teamId: context.space.id,
        parts: md5.map((hash, index) => ({ partNumber: index + 1, md5: hash }))
      }),
      deps
    );
    return {
      data: {
        upload: admitted.uploadId,
        part_bytes: size,
        parts: parts.map((part, index) => ({
          number: part.partNumber,
          put: part.url,
          headers: { 'Content-MD5': spaceMd5HexToBase64(md5[index]!) }
        })),
        addresses_work_until: parts[0]?.expiresAt,
        next: 'PUT every part, then finish_upload. For new addresses call again with a new request_id.'
      },
      ref: { upload: admitted.uploadId }
    };
  }
};

const finishUpload: Tool = {
  name: 'finish_upload',
  title: 'Upload a file: finish',
  description:
    'Call after every part was sent. Soty checks the bytes, and the file appears in the space.',
  level: 'write',
  repeatable: true,
  spaced: true,
  properties: { upload: id('upload from upload_file.') },
  required: ['upload'],
  run: async (args, context) => {
    requireSotyStorage(context);
    const bucket = context.services.bucket();
    if (!bucket) throw new TeamFunctionError('STORAGE_UNAVAILABLE');
    const file = await completeUpload(
      args.upload as string,
      { teamId: context.space.id },
      { ...storageDeps(context), bucket }
    );
    return { data: { done: true, file: file.id, name: file.name }, ref: { file: file.id } };
  }
};

export const fileTools: readonly Tool[] = [
  findFiles,
  listTrash,
  getFileLink,
  changeFiles,
  describeFiles,
  uploadFile,
  finishUpload
];

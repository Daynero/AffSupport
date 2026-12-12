import { createClient } from 'npm:@supabase/supabase-js@2';
import { requireDriveOAuthGate, requireNamedWorkerSecret } from '../_shared/auth.ts';
import {
  readDriveCredential,
  refreshGoogleAccessToken,
  type ServiceRpcClient
} from '../_shared/credentials.ts';
import { GoogleDriveClient, proveLiveAncestry } from '../_shared/drive.ts';
import {
  errorResponse,
  mapUnknownError,
  successResponse,
  TeamFunctionError
} from '../_shared/errors.ts';
import {
  readArchiveRange,
  runArchiveInspectionSlice,
  type ArchiveInspectionRow
} from '../_shared/archive-inspection.ts';
import { runPreviewWarmSlice, type PreviewWarmRow } from '../_shared/preview-warm.ts';
import { DriveThumbnailCache } from '../_shared/drive-cache.ts';
import { isRecord } from '../_shared/validation.ts';
import { readThumbnailBytes } from '../_shared/thumbnails.ts';

/**
 * Prepares provider thumbnails ahead of use (011, FR-014/FR-015): claims
 * pending materials in indexed folders, fetches each provider thumbnail into
 * the connected Drive cache, and records the outcome against the catalog's
 * version of the file. Nothing here needs a member's local app.
 */
interface RpcFailure {
  code?: string;
  message?: string;
}
interface RpcClient extends ServiceRpcClient {
  rpc: (
    name: string,
    parameters: Record<string, unknown>
  ) => Promise<{ data: unknown; error: RpcFailure | null }>;
}

const CLAIM_LIMIT = 50;
/** Archives looked into per pass: one or two small range reads each. */
const ARCHIVE_CLAIM_LIMIT = 20;

function serviceClient(): RpcClient & Pick<ReturnType<typeof createClient>, 'from'> {
  const url = Deno.env.get('SUPABASE_URL');
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!url || !serviceKey) throw new TeamFunctionError('DRIVE_UNAVAILABLE', { retryable: true });
  return createClient(url, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false }
  }) as unknown as RpcClient & Pick<ReturnType<typeof createClient>, 'from'>;
}

async function rpcValue(
  client: RpcClient,
  name: string,
  parameters: Record<string, unknown>
): Promise<unknown> {
  const { data, error } = await client.rpc(name, parameters);
  if (error) throw new TeamFunctionError('INVALID_RESPONSE', { retryable: false });
  return data;
}

function rows(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.filter(isRecord) : [];
}

function text(row: Record<string, unknown>, key: string): string | null {
  const value = row[key];
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function warmRow(row: Record<string, unknown>): PreviewWarmRow | null {
  const materialId = text(row, 'material_id');
  const teamId = text(row, 'team_id');
  const connectionId = text(row, 'connection_id');
  const credentialId = text(row, 'credential_id');
  const driveFileId = text(row, 'drive_file_id');
  if (!materialId || !teamId || !connectionId || !credentialId || !driveFileId) return null;
  return {
    materialId,
    teamId,
    connectionId,
    credentialId,
    driveFileId,
    resourceKey: text(row, 'resource_key'),
    driveVersion: text(row, 'drive_version'),
    mimeType: text(row, 'mime_type')
  };
}

function archiveRow(row: Record<string, unknown>): ArchiveInspectionRow | null {
  const sizeBytes = typeof row.size_bytes === 'number' ? row.size_bytes : Number(row.size_bytes);
  if (
    typeof row.material_id !== 'string' ||
    typeof row.team_id !== 'string' ||
    typeof row.credential_id !== 'string' ||
    typeof row.drive_file_id !== 'string' ||
    !Number.isFinite(sizeBytes)
  ) {
    return null;
  }
  return {
    materialId: row.material_id,
    teamId: row.team_id,
    credentialId: row.credential_id,
    driveFileId: row.drive_file_id,
    resourceKey: typeof row.resource_key === 'string' ? row.resource_key : null,
    driveVersion: typeof row.drive_version === 'string' ? row.drive_version : null,
    checksum: typeof row.checksum === 'string' ? row.checksum : null,
    sizeBytes
  };
}

Deno.serve(async request => {
  if (request.method !== 'POST') {
    return errorResponse(new TeamFunctionError('INVALID_INPUT', { retryable: false }));
  }
  try {
    await requireNamedWorkerSecret(
      request,
      Deno.env.get('PREVIEW_WARM_SECRET'),
      'x-preview-warm-secret'
    );
    const signals = { siteUrl: Deno.env.get('WISHLY_SITE_URL') };
    requireDriveOAuthGate(signals, Deno.env.get('DRIVE_OAUTH_MODE'));
    const service = serviceClient();
    const claimed = rows(
      await rpcValue(service, 'service_claim_preview_warm', { p_limit: CLAIM_LIMIT })
    )
      .map(warmRow)
      .filter((row): row is PreviewWarmRow => row !== null);

    // One access token per credential, minted once for the whole pass.
    const drives = new Map<string, GoogleDriveClient>();
    const clientId = Deno.env.get('GOOGLE_CLIENT_ID');
    const clientSecret = Deno.env.get('GOOGLE_CLIENT_SECRET');
    if (!clientId || !clientSecret)
      throw new TeamFunctionError('DRIVE_UNAVAILABLE', { retryable: false });
    const driveFor = async (credentialId: string): Promise<GoogleDriveClient> => {
      const existing = drives.get(credentialId);
      if (existing) return existing;
      const credential = await readDriveCredential(service, credentialId);
      const token = await refreshGoogleAccessToken({
        credential,
        clientId,
        clientSecret,
        oauthMode: Deno.env.get('DRIVE_OAUTH_MODE'),
        productionSignals: signals
      });
      const drive = new GoogleDriveClient(token.accessToken);
      drives.set(credentialId, drive);
      return drive;
    };

    const caches = new Map<string, DriveThumbnailCache>();
    const roots = new Map<string, string>();
    const rootFor = async (row: PreviewWarmRow) => {
      const known = roots.get(row.connectionId);
      if (known) return known;
      const { data, error } = await service
        .from('team_drive_connections')
        .select('root_folder_id')
        .eq('id', row.connectionId)
        .eq('team_id', row.teamId)
        .eq('credential_id', row.credentialId)
        .eq('state', 'connected')
        .single();
      const connection: unknown = data;
      if (error || !isRecord(connection) || typeof connection.root_folder_id !== 'string') {
        throw new TeamFunctionError('WRONG_STATE', { retryable: false });
      }
      roots.set(row.connectionId, connection.root_folder_id);
      return connection.root_folder_id;
    };
    const summary = await runPreviewWarmSlice(claimed, {
      getFile: async row => {
        const drive = await driveFor(row.credentialId);
        const live = await proveLiveAncestry({
          client: drive,
          fileId: row.driveFileId,
          resourceKey: row.resourceKey,
          rootFolderId: await rootFor(row)
        });
        return {
          trashed: live.trashed,
          mimeType: live.mimeType,
          version: live.version,
          checksum: live.checksum,
          thumbnailLink: live.thumbnailLink ?? null
        };
      },
      catalogChecksum: async row => {
        const { data, error } = await service
          .from('team_materials')
          .select('checksum,drive_version')
          .eq('id', row.materialId)
          .eq('team_id', row.teamId)
          .eq('lifecycle', 'active')
          .maybeSingle();
        const material: unknown = data;
        // A row the sync moved on since the claim answers for another version: no match.
        if (error || !isRecord(material) || material.drive_version !== row.driveVersion) {
          return null;
        }
        return typeof material.checksum === 'string' && material.checksum.length > 0
          ? material.checksum
          : null;
      },
      fetchThumbnail: async (row, thumbnailLink) => {
        const drive = await driveFor(row.credentialId);
        const upstream = await drive.fetchThumbnail({ thumbnailLink });
        const mimeType =
          upstream.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase() ?? '';
        const bytes = await readThumbnailBytes(upstream);
        return { status: upstream.status, mimeType, bytes };
      },
      store: async (path, bytes, mimeType, row) => {
        let cache = caches.get(row.connectionId);
        if (!cache) {
          cache = new DriveThumbnailCache(
            await driveFor(row.credentialId),
            row.teamId,
            await rootFor(row)
          );
          caches.set(row.connectionId, cache);
        }
        await cache.store(path, bytes, mimeType);
      },
      commit: async (row, outcome) => {
        await rpcValue(service, 'service_commit_thumbnail', {
          p_material: row.materialId,
          p_state: outcome.state,
          p_reason: outcome.state === 'unavailable' ? outcome.reason : null,
          p_version: outcome.state === 'ready' ? outcome.version : null
        });
      }
    });

    // Archives that arrived since the last pass: which of them are landings
    // (011, findings J2). The same access tokens serve both passes.
    const archives = rows(
      await rpcValue(service, 'service_claim_archive_inspections', {
        p_limit: ARCHIVE_CLAIM_LIMIT
      })
    )
      .map(archiveRow)
      .filter((row): row is ArchiveInspectionRow => row !== null);
    const inspected = await runArchiveInspectionSlice(archives, {
      fetchRange: async (row, start, end) => {
        const drive = await driveFor(row.credentialId);
        const response = await drive.fetchFileRange({
          fileId: row.driveFileId,
          resourceKey: row.resourceKey,
          start,
          end,
          acknowledgeAbuse: true
        });
        return readArchiveRange(response, start, end, row.sizeBytes);
      },
      commit: async (row, inspection) => {
        await rpcValue(service, 'service_commit_archive_inspection', {
          p_material: row.materialId,
          p_outcome: inspection.outcome,
          p_version: row.driveVersion,
          p_fingerprint: inspection.outcome === 'landing' ? inspection.fingerprint : null
        });
      }
    });
    return successResponse({
      claimed: claimed.length,
      ...summary,
      archives: { claimed: archives.length, ...inspected }
    });
  } catch (error) {
    return errorResponse(mapUnknownError(error));
  }
});

/**
 * What is done with a video from this computer besides showing it: its pictures are made in the
 * browser and it is uploaded the way every dropped file goes into the space (launches, tasks):
 * into the space's folder of dropped files, by content, so the same file is not kept twice.
 * Loaded when the first file comes.
 */

import { teamApi } from '../../api/team';
import { spaceMaterialOf } from '../../api/space-storage';
import { uploadTeamFile } from '../../team/catalog/material-actions-client';
import { makeSpaceDerivatives } from '../../team/storage/spaceDerivatives';
import { askBeforeUnload } from '../../team/tasks/askBeforeUnload';
import type { LocalPictures } from './localVideos';

export async function picturesOf(file: File): Promise<LocalPictures> {
  const { derivatives, media } = await makeSpaceDerivatives(file, {
    contentType: file.type || 'video/mp4',
    slots: ['tile', 'sprite']
  });
  const sprite = derivatives.find(item => item.variant === 'sprite');
  return {
    tile: derivatives.find(item => item.variant === 'tile')?.blob ?? null,
    sprite: sprite
      ? {
          blob: sprite.blob,
          width: sprite.width,
          height: sprite.height,
          ...(media?.spriteSpanMs != null ? { spanMs: media.spriteSpanMs } : {})
        }
      : null
  };
}

export interface SentVideo {
  materialId: string;
  contentId: string | null;
}

export async function sendVideo(
  teamId: string,
  file: File,
  onProgress: (share: number) => void
): Promise<SentVideo> {
  const send = async () => {
    const folder = await teamApi.ensureTaskDropFolder(teamId);
    const result = await uploadTeamFile({
      teamId,
      destinationFolderId: folder.materialId,
      file,
      conflictMode: 'keep_both',
      replaceMaterialId: null,
      versionOfMaterialId: null,
      onProgress: (sent, total) => onProgress(total > 0 ? sent / total : 0)
    });
    if (!result.materialId || result.state !== 'succeeded')
      throw Object.assign(new Error('INVALID_RESPONSE'), { code: 'INVALID_RESPONSE' });
    return {
      materialId: result.materialId,
      contentId: spaceMaterialOf(teamId, result.materialId)?.contentId ?? null
    };
  };
  return askBeforeUnload(send());
}

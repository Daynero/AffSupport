import { useState, type ReactNode } from 'react';
import { toolContractCompatible } from '@video-compressor/shared';
import { isR2Space } from '../../api/space-storage';
import { useOptionalAgent } from '../../AgentContext';
import { Checkbox, Input, SegmentedControl } from '../../components/ui/index';
import { useI18n } from '../../i18n';
import type { AgentQueueItem } from '../explorer/useAgentQueue';
import { unstitchDefaults } from '../explorer/uploadVideoChoice';
import { useOptionalTeam } from '../TeamContext';
import { useOptionalSpaceAgentQueue } from './AgentQueueProvider';
import type { ScopeFile } from './processScope';

/**
 * «Видалити зашивку» beside the transcripts and landings (owner, 2026-12-05): the videos in
 * hand lose the start and end screens they were stitched with, on this computer, through the
 * same queue the compressor uses. By default the clean video takes the original's place; it
 * can instead go beside it, under a prefix.
 */
export type UnstitchPlacement = 'replace' | 'beside';

export const DEFAULT_UNSTITCH_PREFIX = 'clean_';

export function unstitchJobs(
  videos: readonly ScopeFile[],
  placement: UnstitchPlacement,
  prefix: string,
  /** A space whose storage keeps no versions: the original goes to the trash instead. */
  noVersions: boolean
): AgentQueueItem[] {
  return videos.map(video => {
    const base = {
      id: video.id,
      name: video.name,
      folderId: video.parentFolderId ?? null,
      tool: 'restitch' as const,
      options: { defaults: unstitchDefaults(), prepared: null }
    };
    if (placement === 'beside')
      return { ...base, outputName: `${prefix.trim() || DEFAULT_UNSTITCH_PREFIX}${video.name}` };
    return noVersions
      ? { ...base, outputName: video.name, replaces: video.id }
      : { ...base, outputName: video.name, versionOf: video.id };
  });
}

export interface UnstitchChoiceState {
  /** The row to show, or null where nothing can be trimmed here. */
  row: ReactNode;
  /** Videos the press would queue. */
  count: number;
  /** Queue them; a no-op when the box is not ticked. */
  run: () => void;
}

export function useUnstitchChoice(
  teamId: string,
  videos: readonly ScopeFile[],
  locked: boolean
): UnstitchChoiceState {
  const { t } = useI18n();
  const permissions = useOptionalTeam()?.permissions ?? null;
  const agent = useOptionalAgent();
  const space = useOptionalSpaceAgentQueue();
  const [chosen, setChosen] = useState(false);
  const [placement, setPlacement] = useState<UnstitchPlacement>('replace');
  const [prefix, setPrefix] = useState(DEFAULT_UNSTITCH_PREFIX);
  const able =
    Boolean(space) &&
    Boolean(permissions?.process) &&
    agent?.teamWorkspaceAvailable === true &&
    toolContractCompatible('stitcher', agent?.toolContracts ?? {});
  if (!able || videos.length === 0) return { row: null, count: 0, run: () => undefined };
  const count = chosen ? videos.length : 0;
  const row = (
    <div className="team-batch-unstitch">
      <Checkbox
        className="team-batch-choice"
        checked={chosen}
        disabled={locked}
        onChange={setChosen}
        label={
          <>
            <span className="team-batch-choice-label">{t('processUnstitch')}</span>
            <span className="team-batch-choice-count">{videos.length}</span>
          </>
        }
      />
      {chosen && (
        <div className="team-batch-unstitch-options">
          <SegmentedControl<UnstitchPlacement>
            label={t('processUnstitchPlacement')}
            value={placement}
            disabled={locked}
            onChange={setPlacement}
            options={[
              { value: 'replace', label: t('processUnstitchReplace') },
              { value: 'beside', label: t('processUnstitchBeside') }
            ]}
          />
          {placement === 'beside' && (
            <Input
              aria-label={t('processUnstitchPrefix')}
              placeholder={t('processUnstitchPrefix')}
              value={prefix}
              disabled={locked}
              onChange={event => setPrefix(event.currentTarget.value)}
            />
          )}
        </div>
      )}
      {chosen && placement === 'replace' && isR2Space(teamId) && (
        <p className="team-batch-note">{t('processUnstitchReplaceR2')}</p>
      )}
    </div>
  );
  return {
    row,
    count,
    run: () => {
      if (!chosen || !space) return;
      space.queue.enqueue(unstitchJobs(videos, placement, prefix, isR2Space(teamId)));
      setChosen(false);
    }
  };
}

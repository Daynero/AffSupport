/**
 * What the videos of an export will be stitched with, before they are made: the space's own
 * pictures and lengths on the same strip its settings show. The length can be changed for this
 * export alone; everything else is changed in those settings, opened over the montage.
 *
 * A module of its own, loaded when stitching is first switched on.
 */

import { useCallback, useEffect, useState } from 'react';
import { teamApi } from '../../api/team';
import { Alert, Button, Modal, RestitchTimeline } from '../../components/ui/index';
import { useToasts } from '../../components/toast';
import { useI18n } from '../../i18n';
import { teamErrorMessageFor } from '../../team/errors';
import { restitchPoolsStore } from '../../team/restitch/restitchPools';
import { useTeam } from '../../team/TeamContext';
import { RestitchDefaultsSection } from '../../team/workspace/RestitchDefaultsSection';
import { durationOf, formOf, restitchOff } from '../../team/workspace/restitch/restitch-form';
import { readRestitchRow } from '../../team/workspace/restitch/restitch-row';
import {
  cachedRestitchSettings,
  loadRestitchSettings,
  restitchSettingsKey,
  type RestitchSettingsSnapshot
} from '../../team/workspace/restitch/restitch-settings-cache';
import { useRestitchClips } from '../../team/workspace/restitch/useRestitchClips';
import { useRestitchLevels } from '../../team/workspace/restitch/useRestitchLevels';
import { useRestitchTimelineLabels } from '../../team/workspace/restitch/useRestitchTimelineLabels';
import type { StitchAsk } from './terms';

/** Whether the videos can be stitched: `off` when the space has both ends switched off. */
export type StitchReady = 'reading' | 'ready' | 'off';

export interface StitchPlanProps {
  teamId: string;
  ask: StitchAsk;
  onAsk(ask: StitchAsk): void;
  onReady(ready: StitchReady): void;
  /** The settings are open; whoever draws the export button opens them too. */
  settings: boolean;
  onSettings(open: boolean): void;
}

const offIn = ({ found, inherits }: RestitchSettingsSnapshot) =>
  // No row is the space's out-of-the-box answer, but for a member's own settings it is «off».
  found ? restitchOff(formOf(found)) : !inherits;

export function StitchPlan({ teamId, ask, onAsk, onReady, settings, onSettings }: StitchPlanProps) {
  const { t } = useI18n();
  const { push } = useToasts();
  const { activeTeam } = useTeam();
  const isOwner = activeTeam?.role === 'owner';
  const [read, setRead] = useState(() =>
    cachedRestitchSettings(teamApi, restitchSettingsKey(teamId, isOwner))
  );
  // The team's files and the space's go in beside one's own (102): the strip counts them all.
  const { levels, failed: levelsFailed } = useRestitchLevels(teamId, error =>
    push({ tone: 'error', text: teamErrorMessageFor(error, t, activeTeam?.storageBackend) })
  );
  const [readFailed, setFailed] = useState(false);
  const [draft, setDraft] = useState({ dirty: false, saving: false });
  const known = read !== null && levels !== undefined;
  const failed = !known && (readFailed || levelsFailed);
  const load = useCallback(() => {
    setFailed(false);
    return loadRestitchSettings(teamApi, teamId, isOwner, readRestitchRow).then(setRead, () =>
      setFailed(true)
    );
  }, [teamId, isOwner]);
  useEffect(() => void load(), [load]);

  const retry = () => {
    void load();
    if (levelsFailed) void restitchPoolsStore.refresh(teamId);
  };

  const off = read !== null && offIn(read);
  useEffect(() => {
    // What cannot be read here is read again by the stitch itself, which then says what is wrong.
    onReady(off ? 'off' : known || failed ? 'ready' : 'reading');
  }, [off, known, failed, onReady]);

  // A page's stitch ends with a picture also where the space ends its videos with a video.
  const form = { ...formOf(read?.found ?? null), endKind: 'image' as const };
  const duration = ask.duration ?? durationOf(form);
  const { labels } = useRestitchTimelineLabels(form, duration);
  const { clipOf } = useRestitchClips({
    teamId,
    client: teamApi,
    listing: read?.pools ?? null,
    videos: null,
    levels: levels ?? null,
    form
  });

  return (
    <div className="studio-stitch">
      {failed ? (
        <Alert color="error" variant="soft" role="alert">
          {t('teamRestitchLoadFailed')}
          <Button type="button" size="sm" variant="ghost" onClick={retry}>
            {t('teamRestitchLoadRetry')}
          </Button>
        </Alert>
      ) : (
        !off && (
          <RestitchTimeline
            start={clipOf('start')}
            end={clipOf('end')}
            duration={duration}
            onDurationChange={next => onAsk({ duration: next })}
            loading={!known}
            labels={labels}
          />
        )
      )}
      <Modal
        open={settings}
        onClose={() => {
          if (draft.saving || (draft.dirty && !window.confirm(t('catalogUpdaterDiscardDraft'))))
            return;
          onSettings(false);
          // What was changed there is what is stitched with; a length set here was of the old one.
          onAsk({ duration: null });
          void load();
        }}
        title={t('teamSettingsTabRestitch')}
        size="xl"
        closeOnBackdrop={false}
        className="studio-stitch-settings"
      >
        <RestitchDefaultsSection
          teamId={teamId}
          client={teamApi}
          readRow={readRestitchRow}
          onDraftChange={setDraft}
        />
      </Modal>
    </div>
  );
}

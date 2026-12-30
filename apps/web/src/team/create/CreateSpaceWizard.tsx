import { useMemo, useRef, useState } from 'react';
import type { R2SpaceAllowance } from '@video-compressor/shared';
import { TeamApiError, type TeamContextSnapshot } from '../../api/team';
import { useI18n } from '../../i18n';
import { Progress } from '../../components/ui/index';
import {
  completeTeamOnboardingFlow,
  startTeamOnboardingFlow,
  type TeamOnboardingFlow
} from '../../analytics/service';
import { useTeam } from '../TeamContext';
import type { DrivePanelClient } from '../drive/DriveConnectionPanel';
import { SpaceNameStep } from './SpaceNameStep';
import { ConnectStorageFlow } from '../storage/ConnectStorageFlow';
import {
  r2SpaceNotPermitted,
  r2SpacesFull,
  SpaceLimitNotice,
  SpaceNotPermittedNotice,
  useR2SpaceAllowance
} from './SpaceLimit';

export type CreateSpaceWizardClient = {
  /**
   * Every new space lives on Soty storage (owner, 2026-12-05: «ніяких більше гуглів»): it is
   * whole once named, with no folder step. The same key returns the same space.
   */
  createR2Space: (name: string, idempotencyKey: string) => Promise<TeamContextSnapshot>;
  /** 20261229400000: the person's limit of spaces on Soty storage, to say so before trying. */
  r2SpaceAllowance?: () => Promise<R2SpaceAllowance | null>;
  /**
   * A space on Google Drive made before, whose setup was left unfinished, is still finished here:
   * its name may be corrected (024), and it is named after its folder when the suggested name
   * was kept.
   */
  renameTeam?: (teamId: string, name: string) => Promise<string>;
} & DrivePanelClient;

/** The suggested name, in either language, with the number a second or third one gets. */
const SUGGESTED_NAME = /^(My space|Мій простір)( \d+)?$/u;

type Step = { kind: 'name' } | { kind: 'folder'; teamId: string };

/**
 * Create-space flow: a new space is named and lives on Soty storage, one step, no folder
 * (owner, 2026-12-05). At the person's limit of such spaces the step says so before Continue.
 * `resumeTeamId` re-enters a Google Drive space made before whose setup was left unfinished,
 * directly at its folder step; Back reaches its name.
 */
export function CreateSpaceWizard({
  client,
  resumeTeamId,
  onCancel,
  onCreated,
  heading
}: {
  client: CreateSpaceWizardClient;
  resumeTeamId: string | null;
  /** 034 — «Тариф «Лід» діє до … — створіть свій простір», in place of the plain title. */
  heading?: string;
  onCancel: () => void;
  onCreated: (teamId: string) => void;
}) {
  const { t } = useI18n();
  const { teams, replaceTeams } = useTeam();
  const [step, setStep] = useState<Step>(
    resumeTeamId ? { kind: 'folder', teamId: resumeTeamId } : { kind: 'name' }
  );
  // Started once per mount, never per render: `useRef(start())` evaluated its argument on
  // every render and emitted a fresh `team_onboarding_started` each time (031 US6-4).
  const onboarding = useRef<TeamOnboardingFlow | null>(null);
  if (onboarding.current === null) onboarding.current = startTeamOnboardingFlow();
  const creating = resumeTeamId === null;
  // Asked again after a creation refused at the limit, so the step says why.
  const [allowanceRound, setAllowanceRound] = useState(0);
  const allowance = useR2SpaceAllowance(client.r2SpaceAllowance, creating, allowanceRound);
  const full = creating && r2SpacesFull(allowance);
  // Told before the name is typed: without a tariff, a pilot's seat or an admin the creation is refused.
  const notPermitted = creating && r2SpaceNotPermitted(allowance);
  // One key for the whole run: a retry after a lost reply returns the space already made.
  const r2Key = useRef<string | null>(null);

  const stepNumber = step.kind === 'name' ? 1 : 2;
  const totalSteps = creating ? 1 : 2;
  /*
   * A name to start from (024), so the step can be a single press: "My space", or "My space 2"
   * beside one already called that.
   */
  const suggestedName = useMemo(() => {
    const base = t('teamCreateDefaultName');
    const taken = new Set(teams.map(team => team.name.trim().toLowerCase()));
    if (!taken.has(base.toLowerCase())) return base;
    let index = 2;
    while (taken.has(`${base} ${index}`.toLowerCase())) index += 1;
    return `${base} ${index}`;
  }, [t, teams]);
  const resumeName = useMemo(
    () => (resumeTeamId ? teams.find(team => team.id === resumeTeamId)?.name : undefined),
    [resumeTeamId, teams]
  );

  /** Commit the name: a new space on Soty storage, or the corrected name of a resumed one. */
  const submitName = async (name: string): Promise<TeamContextSnapshot> => {
    if (creating) {
      r2Key.current ??= crypto.randomUUID();
      try {
        return await client.createR2Space(name, r2Key.current);
      } catch (cause) {
        const code =
          cause instanceof TeamApiError
            ? cause.code
            : cause instanceof Error
              ? cause.message
              : null;
        // The limit or the permit changed under the person: ask again, so the step says which.
        if (code === 'SPACE_LIMIT_REACHED' || code === 'PERMISSION_DENIED') {
          setAllowanceRound(round => round + 1);
        }
        throw cause;
      }
    }
    const resumed = resumeTeamId ? teams.find(team => team.id === resumeTeamId) : undefined;
    if (resumed) {
      if (resumed.name === name) return resumed;
      // Resuming must preserve the existing space, its tariff and any saved work.
      // A failed rename stays on this step rather than creating a replacement.
      if (!client.renameTeam) throw new Error('RENAME_UNAVAILABLE');
      const renamed = await client.renameTeam(resumed.id, name);
      return { ...resumed, name: renamed };
    }
    throw new Error('RESUME_UNAVAILABLE');
  };

  const handleCreated = (created: TeamContextSnapshot) => {
    if (created.storageBackend === 'r2') {
      replaceTeams([...teams.filter(team => team.id !== created.id), created]);
      if (onboarding.current) {
        completeTeamOnboardingFlow(onboarding.current, {
          invitePersisted: false,
          rootConfirmed: true,
          syncQueued: false,
          outcome: 'success'
        });
      }
      onCreated(created.id);
      return;
    }
    // A resumed Drive space, renamed: on to its folder again.
    replaceTeams([...teams.filter(team => team.id !== created.id), created]);
    setStep({ kind: 'folder', teamId: created.id });
  };

  const handleConnected = async (teamId: string) => {
    let name = teams.find(team => team.id === teamId)?.name ?? '';
    if (client.renameTeam && SUGGESTED_NAME.test(name.trim())) {
      try {
        const folder = (await client.getConnectionStatus(teamId)).rootFolderName?.trim();
        if (folder) name = await client.renameTeam(teamId, folder);
      } catch {
        // A folder name another space already has, or a slow read: the suggested name stays and
        // can be changed in the space's settings.
      }
    }
    replaceTeams(
      teams.map(team =>
        team.id === teamId ? { ...team, name, connectionState: 'connected' as const } : team
      )
    );
    if (onboarding.current) {
      completeTeamOnboardingFlow(onboarding.current, {
        invitePersisted: false,
        rootConfirmed: true,
        syncQueued: true,
        outcome: 'success'
      });
    }
    onCreated(teamId);
  };

  return (
    <section className="team-create-wizard" aria-labelledby="team-create-title">
      <header className="team-create-wizard-header">
        <h1 id="team-create-title">{heading ?? t('teamCreateSpaceTitle')}</h1>
        {totalSteps > 1 && (
          <p className="team-create-progress" aria-live="polite">
            {t('teamCreateStepProgress', { current: stepNumber, total: totalSteps })}
          </p>
        )}
        {/* The line above already says which step this is; the bar is the same
            fact drawn, so it is not announced a second time. */}
        {totalSteps > 1 && (
          <Progress decorative value={(stepNumber / totalSteps) * 100} size="xs" />
        )}
      </header>

      {step.kind === 'name' ? (
        <SpaceNameStep
          createTeam={submitName}
          onCreated={handleCreated}
          onCancel={onCancel}
          last={totalSteps === 1}
          initialName={resumeName ?? suggestedName}
          hint={creating ? t('teamCreateStepNameHintR2') : undefined}
          blocked={full || notPermitted}
        >
          {notPermitted ? (
            <SpaceNotPermittedNotice />
          ) : (
            full && allowance && <SpaceLimitNotice allowance={allowance} />
          )}
        </SpaceNameStep>
      ) : (
        <>
          {resumeName && <p className="team-create-resume-name">{resumeName}</p>}
          <ConnectStorageFlow
            teamId={step.teamId}
            client={client}
            onConnected={() => void handleConnected(step.teamId)}
            onBack={() => setStep({ kind: 'name' })}
            onCancel={onCancel}
          />
        </>
      )}
    </section>
  );
}

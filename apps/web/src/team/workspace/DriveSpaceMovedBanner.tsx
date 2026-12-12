import { useEffect, useRef, useState, type MouseEvent } from 'react';
import { Info } from 'lucide-react';
import { invokeTeamRpc } from '../../api/team';
import { SupportDialog } from '../../components/SupportDialog';
import { ICON_SIZE, ICON_STROKE } from '../../components/icons';
import { Alert, Button, Link } from '../../components/ui/index';
import { useI18n } from '../../i18n';
import { navigateTo } from '../../lib/navigation';
import { buildTeamRoute } from '../routes';

/*
 * An old Google Drive space says it is no longer where the work goes (owner, 2026-12-05):
 * «Старі залиш як є, тільки зроби в них банер постійний зверху що простір перенесений в простір
 * р2 і пораду продовжувати там».
 *
 * A space copied to Soty storage names its copy and, for a member of the copy, the way there; any
 * other Drive space says Drive is no longer developed and how to ask for the move. Always there:
 * no close button. Never in a space on Soty storage, and nothing while the answer is not known.
 */

export interface SpaceMovedTo {
  targetTeamId: string;
  targetName: string;
  member: boolean;
}

type Answer = { kind: 'moved'; value: SpaceMovedTo } | { kind: 'not_moved' };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

export function parseSpaceMovedTo(value: unknown): Answer | null {
  if (value === null) return { kind: 'not_moved' };
  if (!value || typeof value !== 'object') return null;
  const row = value as Partial<Record<keyof SpaceMovedTo, unknown>>;
  if (
    typeof row.targetTeamId !== 'string' ||
    !UUID.test(row.targetTeamId) ||
    typeof row.targetName !== 'string' ||
    typeof row.member !== 'boolean'
  )
    return null;
  return {
    kind: 'moved',
    value: { targetTeamId: row.targetTeamId, targetName: row.targetName, member: row.member }
  };
}

export async function readSpaceMovedTo(teamId: string): Promise<Answer | null> {
  return parseSpaceMovedTo(await invokeTeamRpc('space_moved_to', { p_team: teamId }));
}

export function DriveSpaceMovedBanner({
  teamId,
  onDrive,
  read = readSpaceMovedTo
}: {
  teamId: string;
  /** The space keeps its files on Google Drive (known, not guessed). */
  onDrive: boolean;
  read?: (teamId: string) => Promise<Answer | null>;
}) {
  const { t } = useI18n();
  const [answer, setAnswer] = useState<{ teamId: string; value: Answer } | null>(null);
  const [support, setSupport] = useState(false);
  const writeButton = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (!onDrive) return;
    let live = true;
    read(teamId)
      .then(value => {
        if (live && value) setAnswer({ teamId, value });
      })
      // Not read now: no banner, rather than the wrong one.
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [teamId, onDrive, read]);

  if (!onDrive || answer?.teamId !== teamId) return null;
  const icon = <Info size={ICON_SIZE} strokeWidth={ICON_STROKE} />;

  if (answer.value.kind === 'not_moved')
    return (
      <>
        <Alert
          className="team-drive-moved-banner"
          color="info"
          icon={icon}
          action={
            <Button ref={writeButton} size="sm" variant="outline" onClick={() => setSupport(true)}>
              {t('driveSpaceNotMovedWrite')}
            </Button>
          }
        >
          {t('driveSpaceNotMoved')}
        </Alert>
        {support && (
          <SupportDialog onClose={() => setSupport(false)} returnFocus={writeButton.current} />
        )}
      </>
    );

  const { targetTeamId, targetName, member } = answer.value.value;
  const href = buildTeamRoute({ spaceId: targetTeamId, section: 'explorer' });
  const open = (event: MouseEvent<HTMLAnchorElement>) => {
    // A plain click stays in the app; a new tab or window is the browser's.
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)
      return;
    event.preventDefault();
    navigateTo(href);
  };
  return (
    <Alert
      className="team-drive-moved-banner"
      color="info"
      icon={icon}
      action={
        member ? (
          <Link variant="standalone" href={href} onClick={open}>
            {t('driveSpaceMovedOpen', { target: targetName })}
          </Link>
        ) : undefined
      }
    >
      {t('driveSpaceMoved', { target: targetName })}
      {!member && <> {t('driveSpaceMovedAskOwner')}</>}
    </Alert>
  );
}

import { Suspense } from 'react';
import type { TeamContextSnapshot } from '../../api/team';
import { FolderPlus } from 'lucide-react';
import { ICON_STROKE } from '../../components/icons';
import { Empty, ErrorState } from '../../components/ui/index';
import { Button } from '../../components/ui/index';
import { useI18n } from '../../i18n';
import { SpaceCard } from './SpaceCard';
import { InvitationList, type InvitationListClient } from './InvitationList';
import { RemovedSpaceList, type RemovedSpaceClient } from './RemovedSpaceList';
import { LabeledSkeleton } from '../../components/LabeledSkeleton';
import { LazyCrewAskList } from '../inserts/lazyCrewNotices';

/**
 * The space picker. Deliberately minimal: the user's teams as simple cards plus
 * one "Create a new space" action, or a welcoming empty state that leads
 * straight into creation. No management panels, audit, or filters appear here.
 */
export function SpaceLobby({
  teams,
  loading,
  error,
  onEnter,
  onResume,
  onCreate,
  onRemove,
  onRestored,
  invitationClient,
  removedClient
}: {
  teams: TeamContextSnapshot[];
  loading: boolean;
  error: string | null;
  onEnter: (teamId: string) => void;
  onResume: (teamId: string) => void;
  onCreate: () => void;
  /** Leaves a space, or deletes one its owner is alone in (2026-11-25). */
  onRemove?: (space: TeamContextSnapshot) => void;
  /** A deleted space came back. */
  onRestored?: (teamId: string, open: boolean) => void;
  removedClient?: RemovedSpaceClient;
  /** Reads and answers invitations; falls back to the live API. */
  invitationClient?: InvitationListClient;
}) {
  const { t } = useI18n();
  const crew = (
    <Suspense fallback={null}>
      <LazyCrewAskList />
    </Suspense>
  );
  const removed = removedClient && onRestored && (
    <RemovedSpaceList
      client={removedClient}
      spaces={teams.map(space => space.id).join()}
      onRestored={onRestored}
    />
  );

  if (loading && teams.length === 0) {
    return (
      <section className="team-space-lobby" aria-busy="true">
        <LabeledSkeleton label="teamSpaceLobbyLoading" rows={2} />
      </section>
    );
  }

  if (teams.length === 0) {
    return (
      <section
        className="team-space-lobby team-space-lobby-empty"
        aria-labelledby="team-lobby-title"
      >
        {/* Above the "create your first space" pitch: someone with a waiting
            invitation does not need to create anything. */}
        <InvitationList
          headingId="team-lobby-invitations"
          client={invitationClient}
          hideWhenEmpty
        />
        {crew}
        <Empty
          size="lg"
          icon={<FolderPlus size={26} strokeWidth={ICON_STROKE} aria-hidden="true" />}
          title={<span id="team-lobby-title">{t('teamSpaceEmptyTitle')}</span>}
          description={t('teamSpaceEmptyBody')}
          action={
            <Button type="button" color="primary" onClick={onCreate}>
              {t('teamSpaceEmptyAction')}
            </Button>
          }
        />
        {error && <ErrorState message={error} />}
        {removed}
      </section>
    );
  }

  return (
    /* One panel, centred, on its own ground (024, benchmarked on Linear's and
       Notion's workspace pickers): the heading sat straight on the hexagon
       field and one small card hung in the corner of an empty page. */
    <section className="team-space-lobby team-space-lobby-list" aria-labelledby="team-lobby-title">
      <header className="team-space-lobby-header">
        <div>
          <h1 id="team-lobby-title">{t('teamSpaceLobbyTitle')}</h1>
          <p className="team-space-lobby-subtitle">{t('teamSpaceLobbySubtitle')}</p>
        </div>
      </header>
      <InvitationList headingId="team-lobby-invitations" client={invitationClient} hideWhenEmpty />
      {crew}
      {error && <ErrorState message={error} />}
      <ul className="team-space-card-grid">
        {teams.map(space => (
          <li key={space.id}>
            <SpaceCard space={space} onEnter={onEnter} onResume={onResume} onRemove={onRemove} />
          </li>
        ))}
      </ul>
      {/* Secondary where there are spaces to enter: going into one is what
          this screen is for, as in Linear's picker. The empty state above
          keeps "create" as its one primary. */}
      <Button type="button" variant="secondary" onClick={onCreate}>
        {t('teamSpaceCreateNew')}
      </Button>
      {removed}
    </section>
  );
}

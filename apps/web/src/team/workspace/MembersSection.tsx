import { useRef, useState } from 'react';
import { crossfadePart } from '../../lib/auto-crossfade';
import type { TeamMemberSummary } from '../../api/team';
import { useI18n } from '../../i18n';
import { useTeam } from '../TeamContext';
import { InvitationPanel, type InvitationPanelClient } from '../members/InvitationPanel';
import { MemberList, type MemberManagementClient } from '../members/MemberList';
import { LeaveSpacePanel, type LeaveSpaceClient } from '../members/LeaveSpacePanel';
import { useDuties } from '../members/roles';
import { useSeats } from '../members/seats';
import { PermissionState } from '../../components/ui/index';

export type MembersSectionClient = MemberManagementClient &
  InvitationPanelClient &
  LeaveSpaceClient;

/**
 * The Members destination (011, FR-029): who is in the space and who has been
 * asked — and how you stop being one of them, beside the ownership transfer
 * an owner needs first (024, FR-049). Storage and history live in the
 * settings dialog.
 */
export function MembersSection({
  teamId,
  client,
  directAddMode = 'disabled'
}: {
  teamId: string;
  client: MembersSectionClient;
  directAddMode?: 'disabled' | 'testing';
}) {
  const { t } = useI18n();
  const {
    activeTeam,
    can,
    notifyStateChanged,
    refreshTeams,
    revision: generalRevision,
    membersRevision
  } = useTeam();
  const revision = membersRevision ?? generalRevision;
  const [members, setMembers] = useState<TeamMemberSummary[]>();
  const memberCount = members?.length ?? null;
  const isOwner = activeTeam?.role === 'owner';
  const manage = can('manage_members');
  const seats = useSeats(teamId, revision, manage);
  const duties = useDuties(teamId, revision);
  /* A right lost while the page is open leaves the invitation form where it stands, with what was
     typed into it. */
  const [managedTeam, setManagedTeam] = useState<string | null>(null);
  if (manage && managedTeam !== teamId) setManagedTeam(teamId);
  // The list gives way to a sentence, or back: the two trade places through a fade. Taken while
  // the page still shows the old one.
  const section = useRef<HTMLElement>(null);
  const couldManage = useRef(manage);
  if (couldManage.current !== manage) {
    couldManage.current = manage;
    crossfadePart(section.current);
  }
  const changed = () => {
    notifyStateChanged();
  };
  return (
    <section
      ref={section}
      className="team-space-settings team-members-section"
      aria-labelledby="team-members-title"
    >
      {/* Named for assistive technology only: the list's own title says
          "Members" one line below, and the tab above says it too (024, FR-096). */}
      <h2 id="team-members-title" className="visually-hidden">
        {t('teamSectionMembers')}
      </h2>
      {/* Two columns, as the owner shaped it: who is in the space on the left, the
          invitation card on the right. 070 stacked them full width, which turned a
          short list into a wide table with air between its columns and the form
          into a band under it. They stack again only where two do not fit. */}
      {manage || managedTeam === teamId ? (
        <div className="team-space-settings-grid team-members-grid">
          {manage ? (
            <MemberList
              teamId={teamId}
              client={client}
              revision={revision}
              seats={seats}
              duties={duties}
              onLoaded={setMembers}
              onChanged={() => {
                changed();
                void refreshTeams();
              }}
              footer={({ candidates, transferOwnership }) => (
                <LeaveSpacePanel
                  teamId={teamId}
                  client={client}
                  isOwner={isOwner}
                  alone={memberCount === 1}
                  onTransferOwnership={candidates.length > 0 ? transferOwnership : undefined}
                />
              )}
            />
          ) : (
            <div className="team-members-stack">
              <PermissionState message={t('teamMembersRestricted')} />
              <LeaveSpacePanel teamId={teamId} client={client} isOwner={isOwner} alone={false} />
            </div>
          )}
          <InvitationPanel
            key={`invitations:${teamId}`}
            teamId={teamId}
            client={client}
            canManage={manage}
            directAddMode={directAddMode}
            revision={revision}
            seats={seats}
            members={members}
            duties={duties}
            onChanged={changed}
          />
        </div>
      ) : (
        <div className="team-members-stack">
          <PermissionState message={t('teamMembersRestricted')} />
          <LeaveSpacePanel teamId={teamId} client={client} isOwner={isOwner} alone={false} />
        </div>
      )}
    </section>
  );
}

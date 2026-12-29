import { useRef, useState, type FormEvent } from 'react';
import { Info } from 'lucide-react';
import {
  TEAM_PERMISSION_FLAGS,
  type TeamBaseRole,
  type TeamPermissionFlag,
  type TeamPermissions
} from '@video-compressor/shared';
import type { TeamMemberSummary, TeamPermissionOverrides } from '../../api/team';
import { Modal } from '../../components/Modal';
import {
  Button,
  Checkbox,
  ConfirmDialog,
  FormField,
  IconButton,
  Select,
  Popover
} from '../../components/ui/index';
import { ICON_SIZE, ICON_STROKE } from '../../components/icons';
import { useI18n, type TranslationKey } from '../../i18n';
import { teamErrorMessageFor } from '../errors';
import { spaceOnR2 } from '../storage/spaceSignals';
import { useOptionalTeam } from '../TeamContext';
import { holdsPermission, roleWithinReach, withinReach } from './authority';
import { baseRoleOf, permissionsOf, ROLE_LABEL, SPACE_ROLES, type SpaceRole } from './roles';

export const PERMISSION_COPY: Record<TeamPermissionFlag, TranslationKey> = {
  view: 'teamPermissionView',
  download: 'teamPermissionDownload',
  upload: 'teamPermissionUpload',
  edit: 'teamPermissionEdit',
  delete: 'teamPermissionDelete',
  process: 'teamPermissionProcess',
  manage_members: 'teamPermissionManageMembers',
  manage_metadata: 'teamPermissionManageMetadata'
};

const PERMISSION_HINT: Record<TeamPermissionFlag, TranslationKey> = {
  view: 'teamMemberViewHint',
  download: 'teamMemberDownloadHint',
  upload: 'teamMemberUploadHint',
  edit: 'teamMemberEditHint',
  delete: 'teamMemberDeleteHint',
  process: 'teamMemberProcessHint',
  manage_members: 'teamMemberManageHint',
  manage_metadata: 'teamMemberMetadataHint'
};

function sparseOverrides(role: SpaceRole, permissions: TeamPermissions): TeamPermissionOverrides {
  return Object.fromEntries(
    TEAM_PERMISSION_FLAGS.flatMap(flag =>
      permissions[flag] === permissionsOf(baseRoleOf(role))[flag]
        ? []
        : ([[flag, permissions[flag]]] as const)
    )
  );
}

export function MemberPermissionsDialog({
  member,
  content = false,
  onClose,
  onSave
}: {
  member: TeamMemberSummary;
  /** This editor is a content manager (100). */
  content?: boolean;
  onClose: () => void;
  onSave: (input: {
    baseRole: TeamBaseRole;
    permissionOverrides: TeamPermissionOverrides;
    /** Given or taken away; absent while it stays as it is, or goes with the role. */
    duty?: 'content' | null;
  }) => Promise<void>;
}) {
  const { t } = useI18n();
  const team = useOptionalTeam();
  // The sentence about direct Google Drive access is true only for a Drive space.
  const onR2 = spaceOnR2(team?.activeTeamId, team?.activeTeam);
  const held: SpaceRole = content ? 'content' : member.baseRole;
  const [role, setRole] = useState(held);
  // Kept against what the role brings: deleting is a content manager's own, and goes with the role.
  const [overrides, setOverrides] = useState<TeamPermissionOverrides>(() =>
    content
      ? Object.fromEntries(
          TEAM_PERMISSION_FLAGS.filter(
            flag => member.effectivePermissions[flag] !== permissionsOf(held)[flag]
          ).map(flag => [flag, member.effectivePermissions[flag]])
        )
      : member.permissionOverrides
  );
  // A permission the person saving does not hold cannot be given: it stays off, whatever the
  // role would bring, so choosing a role never builds a set the server refuses. From somebody
  // who holds one the person saving lacks, rights can only be taken away.
  const actor = team?.activeTeam;
  const onlyLowers = !withinReach(actor, member.baseRole, member.effectivePermissions);
  const givable = (flag: TeamPermissionFlag) =>
    onlyLowers ? member.effectivePermissions[flag] : holdsPermission(actor, flag);
  const roles = SPACE_ROLES.filter(
    one =>
      // Only a space on Soty's storage has inserts to keep.
      (one !== 'content' || content || onR2) &&
      roleWithinReach(
        onlyLowers ? { role: member.baseRole, permissions: member.effectivePermissions } : actor,
        baseRoleOf(one)
      )
  );
  const usual = permissionsOf(role);
  const wanted = { ...usual, ...overrides };
  /** People are never in the hands of a content manager. */
  const closed = (flag: TeamPermissionFlag) =>
    !givable(flag) || (role === 'content' && flag === 'manage_members');
  const permissions = Object.fromEntries(
    TEAM_PERMISSION_FLAGS.map(flag => [flag, wanted[flag] && !closed(flag)])
  ) as TeamPermissions;
  const resettable = TEAM_PERMISSION_FLAGS.some(
    flag => !closed(flag) && permissions[flag] !== usual[flag]
  );
  const customCount = TEAM_PERMISSION_FLAGS.filter(
    flag => permissions[flag] !== usual[flag]
  ).length;
  const dirty =
    role !== held ||
    TEAM_PERMISSION_FLAGS.some(flag => permissions[flag] !== member.effectivePermissions[flag]);
  const [busy, setBusy] = useState(false);
  const saving = useRef(false);
  const [discarding, setDiscarding] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const close = () => {
    if (saving.current) return;
    if (dirty) setDiscarding(true);
    else onClose();
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!dirty || saving.current) return;
    saving.current = true;
    setBusy(true);
    setError(null);
    try {
      await onSave({
        baseRole: baseRoleOf(role),
        permissionOverrides: sparseOverrides(role, permissions),
        ...(role === 'content' && !content ? { duty: 'content' as const } : {}),
        ...(content && role === 'editor' ? { duty: null } : {})
      });
      onClose();
    } catch (cause) {
      setError(teamErrorMessageFor(cause, t));
    } finally {
      saving.current = false;
      setBusy(false);
    }
  };

  return (
    <>
      <Modal
        labelledBy="member-permissions-title"
        onClose={busy ? undefined : close}
        closeLabel={t('teamMemberClose')}
        initialFocus=".ui-select-trigger"
        size="md"
        className="team-member-permissions-dialog"
      >
        <form className="team-dialog-form" aria-busy={busy} onSubmit={event => void submit(event)}>
          <h2 id="member-permissions-title">{t('teamMemberPermissionsTitle')}</h2>
          <p>{member.displayName ?? member.email ?? t('teamFormerMember')}</p>
          <div className="team-member-permission-body">
            <FormField
              label={<span id="member-role-label">{t('teamMemberBaseRole')}</span>}
              help={t('teamMemberRoleHint')}
            >
              <Select
                aria-labelledby="member-role-label"
                disabled={busy}
                value={role}
                onChange={next => setRole(next as SpaceRole)}
                options={roles.map(one => ({ value: one, label: t(ROLE_LABEL[one]) }))}
              />
            </FormField>
            <div className="team-member-permissions-summary">
              <span role="status">
                {customCount
                  ? t('teamMemberCustomCount', { count: customCount })
                  : t('teamMemberRoleDefaults')}
              </span>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={busy || !resettable}
                onClick={() => setOverrides({})}
              >
                {t('teamMemberReset')}
              </Button>
            </div>
            <fieldset className="team-member-permission-groups" disabled={busy}>
              <legend>{t('teamMemberOverrides')}</legend>
              {(
                [
                  ['teamMemberFiles', ['view', 'download', 'upload', 'edit', 'delete', 'process']],
                  ['teamMemberWorkspace', ['manage_metadata', 'manage_members']]
                ] as const
              ).map(([title, flags]) => (
                <div className="team-member-permission-group" key={title}>
                  <h3>{t(title)}</h3>
                  {flags.map(flag => (
                    <div className="team-member-permission-row" key={flag}>
                      <Checkbox
                        disabled={busy || closed(flag)}
                        label={t(PERMISSION_COPY[flag])}
                        checked={permissions[flag]}
                        onChange={checked =>
                          setOverrides(current => {
                            const next = { ...current };
                            if (checked === usual[flag]) delete next[flag];
                            else next[flag] = checked;
                            return next;
                          })
                        }
                      />
                      <PermissionHelp
                        label={t('teamMemberDetails', { permission: t(PERMISSION_COPY[flag]) })}
                        text={t(PERMISSION_HINT[flag])}
                        disabled={busy}
                      />
                    </div>
                  ))}
                </div>
              ))}
            </fieldset>
            <p className="team-member-scope">
              {t(onR2 ? 'teamMemberScopeR2' : 'teamMemberScope')} {t('teamMemberDependencies')}
            </p>
            {error && (
              <p className="team-inline-error" role="alert">
                {error}
              </p>
            )}
          </div>
          <div className="team-dialog-actions team-member-permission-footer">
            <span className="team-member-draft-status" role="status">
              {busy ? t('teamMemberSaving') : dirty ? t('teamMemberUnsaved') : ''}
            </span>
            <Button type="button" variant="ghost" disabled={busy} onClick={close}>
              {t('teamCancel')}
            </Button>
            <Button
              type="submit"
              color="success"
              variant="solid"
              loading={busy}
              disabled={!dirty || busy}
            >
              {busy ? t('teamMemberSaving') : t('teamMemberSavePermissions')}
            </Button>
          </div>
        </form>
      </Modal>
      <ConfirmDialog
        open={discarding}
        initialFocus="cancel"
        nested
        onCancel={() => setDiscarding(false)}
        onConfirm={onClose}
        title={t('teamMemberDiscardTitle')}
        body={t('teamMemberDiscardBody')}
        confirmLabel={t('teamMemberDiscard')}
        cancelLabel={t('teamMemberKeepEditing')}
      />
    </>
  );
}

function PermissionHelp({
  label,
  text,
  disabled
}: {
  label: string;
  text: string;
  disabled: boolean;
}) {
  const anchor = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  return (
    <>
      <IconButton
        ref={anchor}
        type="button"
        size="sm"
        variant="ghost"
        title=""
        label={label}
        disabled={disabled}
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={() => setOpen(current => !current)}
      >
        <Info size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
      </IconButton>
      <Popover
        open={open && !disabled}
        onClose={() => setOpen(false)}
        anchor={anchor}
        label={label}
        placement="bottom-end"
        className="team-member-permission-help"
      >
        <p>{text}</p>
      </Popover>
    </>
  );
}

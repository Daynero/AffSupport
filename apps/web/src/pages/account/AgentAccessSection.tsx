import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { Bot, Check, Copy, Plus, Unplug } from 'lucide-react';
import {
  agentSetup,
  createAgentAccess,
  listAgentAccesses,
  revokeAgentAccess,
  type AgentAccess,
  type AgentAccessLevel,
  type AgentClient
} from '../../api/agent-access';
import { TeamApiError } from '../../api/team';
import { ICON_SIZE, ICON_STROKE } from '../../components/icons';
import {
  Alert,
  Button,
  Checkbox,
  Chip,
  Collapse,
  ConfirmDialog,
  FormField,
  IconButton,
  Input,
  Modal,
  SegmentedControl,
  Select
} from '../../components/ui/index';
import { formatDate } from '../../format';
import { useI18n } from '../../i18n';
import { useOptionalTeam } from '../../team/TeamContext';
import { SettingsSection } from '../../team/workspace/SettingsSection';

/**
 * A person's own agent in Soty: a key per agent, for chosen spaces, read-only or with changes.
 * The key is shown once, inside the line that is pasted into Claude Code or Codex.
 */
const icon = (Icon: typeof Bot) => (
  <Icon size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
);
const TERMS = ['7', '30', '90', '365', 'never'] as const;
type Term = (typeof TERMS)[number];
const COPIED_MS = 1_800;

export default function AgentAccessSection() {
  const { t, language } = useI18n();
  const team = useOptionalTeam();
  const [accesses, setAccesses] = useState<AgentAccess[] | null>([]);
  const [failed, setFailed] = useState(false);
  const [creating, setCreating] = useState(false);
  const [leaving, setLeaving] = useState<AgentAccess | null>(null);
  const [revoking, setRevoking] = useState(false);
  const [stillOpen, setStillOpen] = useState(false);

  const read = () => {
    setFailed(false);
    listAgentAccesses().then(setAccesses, () => setFailed(true));
  };
  useEffect(read, []);

  const spaces = team?.teams ?? [];
  // A server without the door, or a person with no space to open it to, has nothing to see here.
  if (accesses === null || (!spaces.length && !accesses.length)) return null;

  const revoke = async () => {
    if (!leaving) return;
    setRevoking(true);
    setStillOpen(false);
    try {
      await revokeAgentAccess(leaving.id);
      setAccesses(list => (list ?? []).filter(access => access.id !== leaving.id));
      setLeaving(null);
    } catch {
      // What still works is read again rather than guessed, and the question stays: a person must
      // not go away thinking the key is dead.
      setStillOpen(true);
      read();
    }
    setRevoking(false);
  };

  return (
    <SettingsSection
      icon={Bot}
      titleId="account-agents-title"
      title={t('agentAccessTitle')}
      className="account-agents"
      aside={
        spaces.length > 0 && (
          <Button
            size="sm"
            variant="secondary"
            leading={icon(Plus)}
            onClick={() => setCreating(true)}
          >
            {t('agentAccessCreate')}
          </Button>
        )
      }
    >
      {failed && (
        <div className="account-row">
          <p className="account-muted">{t('agentAccessLoadFailed')}</p>
          <Button size="sm" variant="ghost" onClick={read}>
            {t('tryAgain')}
          </Button>
        </div>
      )}
      <Collapse open={accesses.length > 0}>
        <ul className="account-space-list">
          {accesses.map(access => (
            <li key={access.id}>
              <span className="account-agent-body">
                <span className="account-agent-name">
                  <span title={access.name}>{access.name}</span>
                  <Chip size="xs" color={access.expired ? 'warning' : 'neutral'}>
                    {access.expired
                      ? t('agentAccessExpired')
                      : t(access.level === 'read' ? 'agentAccessRead' : 'agentAccessWrite')}
                  </Chip>
                </span>
                <span className="account-muted">
                  {[
                    access.spaces.map(space => space.name).join(', '),
                    access.lastUsedAt
                      ? t('agentAccessUsed', { when: formatDate(access.lastUsedAt, language) })
                      : t('agentAccessUnused'),
                    access.expiresAt &&
                      !access.expired &&
                      t('agentAccessUntil', { when: formatDate(access.expiresAt, language) })
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </span>
              </span>
              <IconButton
                size="sm"
                variant="ghost"
                label={`${t('agentAccessRevoke')}: ${access.name}`}
                onClick={() => setLeaving(access)}
              >
                {icon(Unplug)}
              </IconButton>
            </li>
          ))}
        </ul>
      </Collapse>
      {creating && (
        <CreateDialog
          spaces={spaces}
          onCreated={access => setAccesses(list => [access, ...(list ?? [])])}
          onClose={() => setCreating(false)}
        />
      )}
      {leaving && (
        <ConfirmDialog
          title={t('agentAccessRevokeTitle', { name: leaving.name })}
          body={t('agentAccessRevokeBody')}
          confirmLabel={t('agentAccessRevoke')}
          cancelLabel={t('cancel')}
          busy={revoking}
          note={
            <Collapse open={stillOpen}>
              <Alert color="error" live="alert">
                {t('agentAccessRevokeFailed')}
              </Alert>
            </Collapse>
          }
          onConfirm={() => void revoke()}
          onCancel={() => {
            setStillOpen(false);
            setLeaving(null);
          }}
        />
      )}
    </SettingsSection>
  );
}

function CreateDialog({
  spaces,
  onCreated,
  onClose
}: {
  spaces: readonly { id: string; name: string }[];
  onCreated: (access: AgentAccess) => void;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const form = useId();
  const [name, setName] = useState('Claude');
  const [chosen, setChosen] = useState<string[]>(() =>
    spaces.length === 1 ? [spaces[0]!.id] : []
  );
  const [level, setLevel] = useState<AgentAccessLevel>('write');
  const [term, setTerm] = useState<Term>('90');
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  const [key, setKey] = useState<string | null>(null);

  const create = async (event: FormEvent) => {
    event.preventDefault();
    if (busy || !name.trim() || !chosen.length) return;
    setBusy(true);
    setRefusal(null);
    try {
      const made = await createAgentAccess({
        name: name.trim(),
        level,
        spaces: chosen,
        days: term === 'never' ? null : Number(term)
      });
      onCreated(made.access);
      setKey(made.key);
    } catch (cause) {
      setRefusal(
        t(
          cause instanceof TeamApiError && cause.code === 'RATE_LIMITED'
            ? 'agentAccessTooMany'
            : 'agentAccessCreateFailed'
        )
      );
    }
    setBusy(false);
  };

  if (key) return <KeyDialog accessKey={key} onClose={onClose} />;
  return (
    <Modal
      size="sm"
      title={t('agentAccessCreateTitle')}
      busy={busy}
      closeOnBackdrop={false}
      initialFocus="input"
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t('cancel')}
          </Button>
          <Button
            type="submit"
            form={form}
            loading={busy}
            disabled={!name.trim() || !chosen.length}
          >
            {t('agentAccessCreate')}
          </Button>
        </>
      }
    >
      <form id={form} className="account-agent-form" onSubmit={event => void create(event)}>
        {refusal && (
          <Alert color="error" live="alert">
            {refusal}
          </Alert>
        )}
        <FormField label={t('agentAccessName')} htmlFor={`${form}-name`}>
          <Input
            id={`${form}-name`}
            value={name}
            maxLength={60}
            autoComplete="off"
            onChange={event => setName(event.target.value)}
          />
        </FormField>
        {spaces.length > 1 && (
          <div role="group" aria-labelledby={`${form}-spaces`} className="account-agent-spaces">
            <span id={`${form}-spaces`} className="ui-field-label">
              {t('accountSpacesTitle')}
            </span>
            {spaces.map(space => (
              <Checkbox
                key={space.id}
                label={space.name}
                checked={chosen.includes(space.id)}
                onChange={checked =>
                  setChosen(list =>
                    checked ? [...list, space.id] : list.filter(id => id !== space.id)
                  )
                }
              />
            ))}
          </div>
        )}
        <SegmentedControl
          label={t('agentAccessLevel')}
          value={level}
          options={[
            { value: 'write', label: t('agentAccessWrite') },
            { value: 'read', label: t('agentAccessRead') }
          ]}
          onChange={setLevel}
        />
        <FormField label={t('agentAccessTerm')} htmlFor={`${form}-term`}>
          <Select
            id={`${form}-term`}
            value={term}
            options={TERMS.map(value => ({
              value,
              label:
                value === 'never'
                  ? t('agentAccessForever')
                  : t('agentAccessDays', { days: Number(value) })
            }))}
            onChange={value => setTerm(value as Term)}
          />
        </FormField>
      </form>
    </Modal>
  );
}

function KeyDialog({ accessKey, onClose }: { accessKey: string; onClose: () => void }) {
  const { t } = useI18n();
  const [client, setClient] = useState<AgentClient>('claude');
  const [copied, setCopied] = useState(false);
  const [refused, setRefused] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const text = agentSetup(client, accessKey);

  const copy = async () => {
    clearTimeout(timer.current);
    try {
      await navigator.clipboard.writeText(text);
      setRefused(false);
      setCopied(true);
      timer.current = setTimeout(() => setCopied(false), COPIED_MS);
    } catch {
      setRefused(true);
    }
  };

  return (
    <Modal
      size="md"
      title={t('agentAccessKeyTitle')}
      closeOnBackdrop={false}
      initialFocus=".account-agent-copy"
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t('agentAccessDone')}
          </Button>
          <Button
            className="account-agent-copy"
            leading={icon(copied ? Check : Copy)}
            onClick={() => void copy()}
          >
            {t(copied ? 'referralCopied' : 'agentAccessCopy')}
          </Button>
        </>
      }
    >
      <div className="account-agent-form">
        <SegmentedControl
          label={t('agentAccessClient')}
          value={client}
          options={[
            { value: 'claude', label: 'Claude Code' },
            { value: 'codex', label: 'Codex' },
            { value: 'other', label: t('agentAccessOther') }
          ]}
          onChange={value => {
            setClient(value);
            setCopied(false);
          }}
        />
        <div className="account-agent-setup">
          <span className="account-muted">
            {client === 'claude'
              ? t('agentAccessTerminal')
              : client === 'codex'
                ? '~/.codex/config.toml'
                : t('agentAccessHeader')}
          </span>
          <pre tabIndex={0}>{text}</pre>
        </div>
        {refused && (
          <Alert color="error" live="alert">
            {t('referralCopyFailed')}
          </Alert>
        )}
        <p className="account-muted">{t('agentAccessOnce')}</p>
      </div>
    </Modal>
  );
}

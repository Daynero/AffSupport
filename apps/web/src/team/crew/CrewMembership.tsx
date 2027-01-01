import '../../styles/team-inserts.lazy.css';
import { useId, useState } from 'react';
import { Network } from 'lucide-react';
import { Button, Collapse, ConfirmDialog, Switch } from '../../components/ui/index';
import { useI18n } from '../../i18n';
import { readersText } from '../inserts/readers';
import { SettingsSection } from '../workspace/SettingsSection';
import type { CrewGivesState } from './CrewGives';

/** What a person sees of the team they are in: who leads it, what they have of it, and the way out. */
export function CrewMembership({
  head,
  given,
  gives,
  clips,
  spaces,
  afterLeaving,
  busy,
  onGives,
  onLeave
}: {
  head: string;
  /** The room the team gives, in the page's words; null while it gives none. */
  given: string | null;
  /** `asked`: the lead wants the inserts of this space. */
  gives: CrewGivesState;
  /** The clips the space has ready to give, and the spaces of the team that will read them. */
  clips: number;
  spaces: number;
  /** What there will be off the team, said before it is left. */
  afterLeaving: string | null;
  busy: boolean;
  /** The owner's answer about the inserts, and their word later. */
  onGives(on: boolean): void;
  onLeave(): void;
}) {
  const { t, language } = useI18n();
  const titleId = useId();
  const [leaving, setLeaving] = useState(false);
  return (
    <SettingsSection icon={Network} titleId={titleId} title={t('crewTitle')} className="team-crew">
      <div className="team-crew-mine">
        <span className="team-inserts-copy">
          <strong title={head}>{t('crewLead', { name: head })}</strong>
          {given && <span>{t('crewGivenYou', { gb: given })}</span>}
        </span>
        <Button variant="ghost" color="neutral" disabled={busy} onClick={() => setLeaving(true)}>
          {t('crewLeave')}
        </Button>
      </div>
      {/* Folds in when the lead asks and out when nothing is given any more. */}
      <Collapse open={gives !== 'off'}>
        <div className="team-crew-mine is-second">
          <span className="team-inserts-copy">
            <strong>{t(gives === 'asked' ? 'crewWantsInserts' : 'crewGivesYours')}</strong>
            <span>{readersText(language, spaces, clips)}</span>
          </span>
          {gives === 'asked' ? (
            <>
              <Button disabled={busy} onClick={() => onGives(true)}>
                {t('crewGive')}
              </Button>
              <Button
                variant="ghost"
                color="neutral"
                disabled={busy}
                onClick={() => onGives(false)}
              >
                {t('crewDecline')}
              </Button>
            </>
          ) : (
            <Switch
              size="sm"
              checked
              disabled={busy}
              label={t('crewGives')}
              onChange={() => onGives(false)}
            />
          )}
        </div>
      </Collapse>
      <ConfirmDialog
        open={leaving}
        nested
        title={t('crewLeaveTitle')}
        body={[afterLeaving, t('crewRemoveBody'), t('crewRestitchEnds')].filter(Boolean).join(' ')}
        confirmLabel={t('crewLeave')}
        cancelLabel={t('cancel')}
        onCancel={() => setLeaving(false)}
        onConfirm={() => {
          setLeaving(false);
          onLeave();
        }}
      />
    </SettingsSection>
  );
}

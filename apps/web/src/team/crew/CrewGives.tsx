import { useId } from 'react';
import { Puzzle, X } from 'lucide-react';
import { ICON_STROKE } from '../../components/icons';
import { IconButton, Switch } from '../../components/ui/index';
import { useI18n } from '../../i18n';
import { SettingsSection } from '../workspace/SettingsSection';

/** `asked`: the lead wants the inserts of a space, and its owner has not answered. */
export type CrewGivesState = 'on' | 'off' | 'asked';

export interface CrewGivesRow {
  id: string;
  person: string;
  space: string;
  /** The lead's own space: its inserts are theirs to give. */
  own: boolean;
  gives: CrewGivesState;
  /** The clips it gives; null while it gives none. */
  clips: number | null;
  /** Of how many, while they are still being looked at. */
  total: number | null;
}

/**
 * Whose inserts the team takes. A person who gives none is asked from their row among the people,
 * and is not here until they are.
 */
export function CrewGives({
  spaces,
  busy,
  onGives
}: {
  spaces: readonly CrewGivesRow[];
  /** The space being changed right now. */
  busy: string | null;
  /** Of another's space: off takes the ask, or the inserts, back. */
  onGives(id: string, on: boolean): void;
}) {
  const { t } = useI18n();
  const titleId = useId();
  const shown = spaces.filter(space => space.own || space.gives !== 'off');
  if (!shown.length) return null;
  return (
    <SettingsSection
      icon={Puzzle}
      titleId={titleId}
      title={t('crewGivesTitle')}
      className="team-crew"
    >
      <ul className="team-crew-spaces" aria-labelledby={titleId}>
        {shown.map(({ id, person, space, gives, clips, total }) => (
          <li key={id} className="team-crew-item">
            <div className="team-crew-space">
              <span className="team-inserts-copy">
                <strong title={person}>{person}</strong>
                <span>{space}</span>
              </span>
              {gives === 'asked' ? (
                <>
                  <span className="team-crew-clips">{t('crewInsertsWait')}</span>
                  <IconButton
                    size="sm"
                    disabled={busy === id}
                    label={t('crewInsertsTakeBack', { name: person })}
                    onClick={() => onGives(id, false)}
                  >
                    <X size={16} strokeWidth={ICON_STROKE} aria-hidden="true" />
                  </IconButton>
                </>
              ) : (
                <>
                  <span className="team-crew-clips">
                    {gives === 'on' &&
                      clips !== null &&
                      (total && total > clips
                        ? t('crewClipsOf', { count: clips, total })
                        : t('crewClips', { count: clips }))}
                  </span>
                  <Switch
                    size="sm"
                    checked={gives === 'on'}
                    disabled={busy === id}
                    aria-label={`${t('crewGives')}: ${person}`}
                    onChange={on => onGives(id, on)}
                  />
                </>
              )}
            </div>
          </li>
        ))}
      </ul>
    </SettingsSection>
  );
}

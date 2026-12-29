import '../../styles/team-inserts.lazy.css';
import { useId } from 'react';
import { Network, Plus, X } from 'lucide-react';
import { useI18n } from '../../i18n';
import { ICON_SIZE, ICON_STROKE } from '../../components/icons';
import { Button, IconButton, Skeleton, Switch } from '../../components/ui/index';
import { SettingsSection } from '../workspace/SettingsSection';

export interface CrewSpaceRow {
  id: string;
  name: string;
  owner: string;
  /** The head's own space: it stays, and gives its inserts from the start. */
  own: boolean;
  people: readonly string[];
  /** Said by the page, in its own words: «12,4 із 30 ГБ». */
  storage: string;
  gives: boolean;
}

/** The spaces of a team as its head sees them: whose, who works there, how full. No files. */
export function CrewView({
  spaces,
  busy,
  onGives,
  onAdd,
  onRemove
}: {
  spaces: readonly CrewSpaceRow[] | null;
  /** The space being changed right now. */
  busy: string | null;
  onGives(id: string, on: boolean): void;
  /** Only who may put spaces into the team has these. */
  onAdd?: () => void;
  onRemove?: (id: string) => void;
}) {
  const { t } = useI18n();
  const titleId = useId();
  return (
    <SettingsSection
      icon={Network}
      titleId={titleId}
      title={t('crewTitle')}
      className="team-crew"
      aside={spaces && t('crewSpaces', { count: spaces.length })}
    >
      {spaces === null ? (
        <Skeleton shape="row" count={3} label={t('crewTitle')} />
      ) : (
        <ul className="team-crew-spaces">
          {spaces.map(space => (
            <li key={space.id} className="team-crew-space">
              <span className="team-inserts-copy">
                <strong title={space.name}>{space.name}</strong>
                <span>{space.owner}</span>
              </span>
              <span className="team-crew-people" title={space.people.join(', ')}>
                {t('crewPeople', { count: space.people.length })}
              </span>
              <span className="team-crew-storage">{space.storage}</span>
              <Switch
                size="sm"
                checked={space.gives}
                disabled={busy === space.id}
                label={t('crewGives')}
                onChange={on => onGives(space.id, on)}
              />
              {onRemove && !space.own ? (
                <IconButton
                  size="sm"
                  label={t('insertsRemoveFolder', { name: space.name })}
                  onClick={() => onRemove(space.id)}
                >
                  <X size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
                </IconButton>
              ) : (
                <span />
              )}
            </li>
          ))}
        </ul>
      )}
      {onAdd && (
        <div className="team-inserts-foot">
          <Button
            variant="ghost"
            color="neutral"
            leading={<Plus size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />}
            onClick={onAdd}
          >
            {t('crewAdd')}
          </Button>
        </div>
      )}
    </SettingsSection>
  );
}

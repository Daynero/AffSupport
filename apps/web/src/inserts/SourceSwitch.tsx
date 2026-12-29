import { SegmentedControl } from '../components/ui/index';
import { useI18n } from '../i18n';
import { INSERT_SOURCES, type InsertSource } from './job';

/** Whose inserts the montage takes: the team's, the person's own, or both. */
export function SourceSwitch({
  value,
  onChange
}: {
  value: InsertSource;
  onChange(value: InsertSource): void;
}) {
  const { t } = useI18n();
  const words = { team: 'insertsOfTeam', mine: 'insertsOfMine', both: 'insertsOfBoth' } as const;
  return (
    <SegmentedControl
      size="sm"
      className="montage-source-switch"
      label={t('insertsOf')}
      value={value}
      options={INSERT_SOURCES.map(source => ({ value: source, label: t(words[source]) }))}
      onChange={onChange}
    />
  );
}

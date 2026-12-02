import { LayoutGrid, List } from 'lucide-react';
import { SegmentedControl } from '../../components/ui/index';
import { ICON_SIZE } from '../../components/icons';
import { useI18n } from '../../i18n';

export type MaterialView = 'list' | 'grid';

export function MaterialViewSwitch({
  view,
  onChange
}: {
  view: MaterialView;
  onChange: (view: MaterialView) => void;
}) {
  const { t } = useI18n();
  return (
    <SegmentedControl<MaterialView>
      label={t('teamExplorerViewLabel')}
      value={view}
      onChange={onChange}
      options={[
        { value: 'list', label: <List size={ICON_SIZE} />, title: t('teamExplorerViewList') },
        { value: 'grid', label: <LayoutGrid size={ICON_SIZE} />, title: t('teamExplorerViewGrid') }
      ]}
    />
  );
}

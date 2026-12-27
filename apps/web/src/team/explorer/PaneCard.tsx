import type { ReactNode, Ref } from 'react';
import { useInsideSidePanel } from '../../components/ui/SidePanel';
import { useI18n } from '../../i18n';

/** The details card: its own landmark on the page, plain content in the side panel. */
export function PaneCard({
  cardRef,
  className = '',
  children
}: {
  cardRef?: Ref<HTMLElement>;
  className?: string;
  children: ReactNode;
}) {
  const { t } = useI18n();
  const inside = useInsideSidePanel();
  const classes = `team-explorer-pane${className}`;
  return inside ? (
    <div ref={cardRef as Ref<HTMLDivElement>} className={classes}>
      {children}
    </div>
  ) : (
    <aside ref={cardRef} className={classes} aria-label={t('teamExplorerPaneLabel')}>
      {children}
    </aside>
  );
}

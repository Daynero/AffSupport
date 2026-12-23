import { useEffect, useState } from 'react';
import { launchApi } from '../../api/team';
import { LoadingState, Modal } from '../../components/ui/index';
import { useI18n } from '../../i18n';
import { useSustained } from '../../lib/useSustained';
import { DeferredLaunchNameSettings } from './DeferredLaunchNameSettings';
import { DeferredQuickCatalogs, preloadQuickCatalogs } from './DeferredQuickCatalogs';
import type { LaunchSeed } from './launchSeed';
import { useQuickCatalogCancellation } from './quickCatalogCancel';

type Defaults = Awaited<ReturnType<typeof launchApi.defaults>>;

/** How long a press may stand without a window before a placeholder says it is on its way. */
const PATIENCE_MS = 200;

/**
 * The quick launch over the screen it was started from: a file in Explorer, a file of an open
 * task. Closed, it leaves that screen as it was — nothing was navigated, so nothing comes back.
 */
export function QuickLaunchLayer({
  teamId,
  actorId,
  seed,
  canRename,
  canNameSettings,
  onClose
}: {
  teamId: string;
  actorId: string;
  /** Null while no quick launch is open; the layer stays to deliver a cancelled batch. */
  seed: LaunchSeed | null;
  canRename: boolean;
  canNameSettings: boolean;
  onClose: () => void;
}) {
  const { t } = useI18n();
  useQuickCatalogCancellation(teamId, actorId);
  /** The space's defaults: `undefined` until the read answered, `null` for none or a failed read. */
  const [defaults, setDefaults] = useState<Defaults | undefined>(undefined);
  const [naming, setNaming] = useState(false);
  const [templateRevision, setTemplateRevision] = useState(0);
  const open = seed !== null;
  // Read at each opening, before the form is drawn: the form takes its first values from them.
  useEffect(() => {
    if (!open) return;
    let active = true;
    preloadQuickCatalogs();
    launchApi.defaults(teamId).then(
      next => active && setDefaults(next),
      () => active && setDefaults(null)
    );
    return () => {
      active = false;
      setDefaults(undefined);
      setNaming(false);
    };
  }, [teamId, open]);
  const waiting = open && defaults === undefined;
  const late = useSustained(waiting, PATIENCE_MS);

  if (!seed) return null;
  if (defaults === undefined)
    return late ? (
      <Modal title={t('quickLaunchTitle')} onClose={onClose}>
        <LoadingState shape="row" count={3} label={t('quickLaunchTitle')} />
      </Modal>
    ) : null;
  return (
    <>
      <DeferredQuickCatalogs
        seed={seed}
        teamId={teamId}
        actorId={actorId}
        defaults={defaults?.config.catalog}
        onNameTemplate={() => setNaming(true)}
        templateRevision={templateRevision}
        canRename={canRename}
        onClose={onClose}
      />
      {naming && (
        <DeferredLaunchNameSettings
          initialTab="catalog"
          onApplied={() => setTemplateRevision(revision => revision + 1)}
          teamId={teamId}
          actorId={actorId}
          editable={canNameSettings}
          onClose={() => setNaming(false)}
        />
      )}
    </>
  );
}

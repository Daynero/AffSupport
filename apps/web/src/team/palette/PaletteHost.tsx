import { useState } from 'react';
import { currentRoute, navigateTo } from '../../lib/navigation';
import { motionBetween } from '../../lib/motion-registry';
import { useI18n } from '../../i18n';
import { Button } from '../../components/ui/index';
import { buildTeamRoute } from '../routes';
import { WorkspacePalette } from './WorkspacePalette';
import { usePaletteResults } from './usePaletteResults';
import { formatShortcut } from './shortcuts';

/**
 * The palette, wired to the workspace's own addresses (024, US6).
 *
 * Every result does the same thing: it changes the address. That is what makes
 * the palette a way of *getting somewhere* rather than a second copy of every
 * screen — a file opens in its folder with the file selected, a task opens its
 * editor, an account opens the tab narrowed to it, exactly as a link would.
 *
 * The result takes the palette's own entry in the history (092, FR-005): ⌘K is a layer,
 * so Back from where it led goes to where it was opened, not into the palette again.
 *
 * Kept apart from `WorkspacePalette` so the surface can be rendered by a test,
 * or one day by the lobby, without dragging routing in with it.
 */
export function PaletteHost({
  teamId,
  onClose,
  onShortcuts
}: {
  teamId: string;
  onClose: () => void;
  /** The way from here to the list of everything the keyboard can do. */
  onShortcuts: () => void;
}) {
  const { t, language } = useI18n();
  const [query, setQuery] = useState('');
  const go = (path: string) =>
    navigateTo(path, { replace: true, motion: motionBetween(currentRoute(), path) });

  const { results, loading } = usePaletteResults(query, {
    teamId,
    language,
    openMaterial: material =>
      go(
        buildTeamRoute({
          spaceId: teamId,
          section: 'explorer',
          query: { folderId: material.parentFolderId, itemId: material.id }
        })
      ),
    openFolder: driveFileId =>
      go(
        buildTeamRoute({ spaceId: teamId, section: 'explorer', query: { folderId: driveFileId } })
      ),
    openTask: taskId =>
      go(buildTeamRoute({ spaceId: teamId, section: 'tasks', query: { taskId } })),
    openAccount: accountId =>
      go(buildTeamRoute({ spaceId: teamId, section: 'accounts', query: { accountId } }))
  });

  return (
    <WorkspacePalette
      query={query}
      onQueryChange={setQuery}
      results={results}
      loading={loading}
      onClose={onClose}
      footer={
        <Button
          size="sm"
          variant="ghost"
          block
          className="workspace-palette-footer"
          trailing={<kbd>{formatShortcut('mod+/')}</kbd>}
          onClick={onShortcuts}
        >
          {t('shortcutSheetTitle')}
        </Button>
      }
    />
  );
}

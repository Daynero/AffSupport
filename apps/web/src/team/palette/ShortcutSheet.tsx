import { Modal } from '../../components/Modal';
import { isInBuild } from '../../lib/feature-flags';
import { useI18n, type TranslationKey } from '../../i18n';
import { useMediaQuery } from '../../lib/useMediaQuery';
import {
  SHORTCUT_SCOPES,
  WORKSPACE_SHORTCUTS,
  shortcutKeys,
  type ShortcutScope
} from './shortcuts';

/**
 * What the keyboard can do here, said out loud (024, FR-054).
 *
 * The workspace answered ten keystrokes and named none of them, which makes a
 * shortcut something you either already knew or never found. This reads the
 * one table of the space's keys (`shortcuts.ts`), grouped by the part of the
 * space that answers them — the space, the Explorer, Tasks, Launches and the
 * Studio — so a line here that nothing binds, or a binding with no line, is a
 * test failure rather than a discovery somebody makes eighteen months later.
 */

const SCOPE_LABEL: Record<ShortcutScope, TranslationKey> = {
  workspace: 'shortcutScopeWorkspace',
  explorer: 'shortcutScopeExplorer',
  task: 'shortcutScopeTask',
  launch: 'shortcutScopeLaunch',
  studio: 'shortcutScopeStudio'
};

export function ShortcutSheet({
  onClose,
  uploads = false
}: {
  onClose: () => void;
  /** The «Uploads» tab is there (087: an owner's pilot), so its key is too. */
  uploads?: boolean;
}) {
  const { t } = useI18n();
  // Wide enough for two columns of groups (092): the Studio's keys no longer wait at the end of
  // a long scroll. The design system's widest narrow step is 1024 px.
  const wide = useMediaQuery('(width > 1024px)');

  return (
    <Modal
      labelledBy="workspace-shortcuts-title"
      onClose={onClose}
      closeLabel={t('teamCancel')}
      size={wide ? 'xl' : 'sm'}
    >
      <div className="workspace-shortcuts">
        <h2 id="workspace-shortcuts-title">{t('shortcutSheetTitle')}</h2>
        <div className={wide ? 'workspace-shortcuts-groups is-wide' : 'workspace-shortcuts-groups'}>
          {SHORTCUT_SCOPES.map(scope => {
            const rows = WORKSPACE_SHORTCUTS.filter(
              shortcut =>
                shortcut.scope === scope &&
                (uploads || shortcut.id !== 'go-uploads') &&
                (isInBuild('landingEditor') || shortcut.id !== 'go-landing-editor')
            );
            if (rows.length === 0) return null;
            return (
              <section key={scope}>
                <h3>{t(SCOPE_LABEL[scope])}</h3>
                <dl>
                  {rows.map(shortcut => (
                    <div key={shortcut.id}>
                      <dt>{t(shortcut.labelKey)}</dt>
                      <dd>
                        {shortcutKeys(shortcut.keys).map((key, index) => (
                          <kbd key={index}>{key}</kbd>
                        ))}
                      </dd>
                    </div>
                  ))}
                </dl>
              </section>
            );
          })}
        </div>
      </div>
    </Modal>
  );
}

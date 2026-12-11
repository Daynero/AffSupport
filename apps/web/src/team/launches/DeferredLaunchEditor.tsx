import { useCallback, type ComponentProps } from 'react';
import { ErrorState, LoadingState } from '../../components/ui/index';
import { useI18n } from '../../i18n';
import { cachedImport, useTrackedComponent } from './deferredLoad';
import type { LaunchEditor } from './LaunchEditor';

type Editor = typeof LaunchEditor;
export type LaunchEditorLoader = () => Promise<{ LaunchEditor: Editor }>;
type EditorProps = ComponentProps<Editor>;

const editorModule = cachedImport(() => import('./LaunchEditor'));

/** The list and saved result never request the settings editor's dependencies. */
const loadEditor: LaunchEditorLoader = editorModule.load;

/** A failure is left to the editor's own load, which reports it. */
export function preloadLaunchEditor(): void {
  void loadEditor().catch(() => undefined);
}

export function DeferredLaunchEditor({
  loader = loadEditor,
  ...props
}: EditorProps & { loader?: LaunchEditorLoader }) {
  const { t } = useI18n();
  const load = useCallback(async () => (await loader()).LaunchEditor, [loader]);
  const {
    Component: EditorComponent,
    failed,
    retry
  } = useTrackedComponent(
    load,
    () => (loader === loadEditor ? (editorModule.loaded()?.LaunchEditor ?? null) : null),
    'launch_settings_editor',
    'LAUNCH_EDITOR_LOAD_FAILED'
  );

  if (EditorComponent) return <EditorComponent {...props} />;
  if (failed)
    return (
      <ErrorState
        title={t('launchesSettings')}
        message={t('genericError')}
        retryLabel={t('retry')}
        onRetry={retry}
      />
    );
  // As tall as the editor it stands for (058): a strip of a placeholder had the dialog's footer
  // right under it, and the editor then pushed the footer out of the window.
  return (
    <LoadingState
      shape="block"
      count={1}
      label={t('launchesSettings')}
      className="launch-editor-loading"
    />
  );
}

import { useCallback, useEffect, useRef, useState } from 'react';
import type { WidgetTranslate } from './widget-strings';
import type { ActivityClient } from './activity-client';
import {
  ActivityWidget,
  NoticeCard,
  type WidgetAction,
  type WidgetPlatform
} from './ActivityWidget';
import { widgetState, type WidgetMode, type WidgetSnapshot } from './model';
import { useActivityPolling } from './useActivityPolling';
import { exposeWidgetApi, observeWidgetSize, postToShell } from './widget-bridge';

export interface WidgetAppProps {
  client: ActivityClient;
  t: WidgetTranslate;
  platform?: WidgetPlatform;
  initialMode?: WidgetMode;
}

/**
 * The widget page's owner (Finder widget): reads the agent, answers the native window, and turns a
 * press into an agent call or a window message.
 *
 * - Collapse and expand change the mode here and tell the window, which re-fits itself to
 *   the size that follows.
 * - Closing the end state clears the finished work from the feed: the error dot on the
 *   menu-bar icon lasts until the failure is seen, and closing «Готово» is seeing it.
 * - A pill whose work has all finished opens into the end state by itself — «Готово» is
 *   the one moment the person needs the list.
 * - With nothing in the feed the page says so on a card: the window opens from the icon at
 *   any time, and never hides itself for being empty.
 */
export function WidgetApp({ client, t, platform = 'mac', initialMode = 'list' }: WidgetAppProps) {
  const { snapshot, apply, unreachable } = useActivityPolling(client);
  const [mode, setMode] = useState<WidgetMode>(initialMode);
  const stage = useRef<HTMLDivElement>(null);

  useEffect(() => exposeWidgetApi(setMode), []);
  useEffect(() => (stage.current ? observeWidgetSize(stage.current) : undefined), []);

  const state = snapshot ? widgetState(snapshot) : null;
  useEffect(() => {
    if (state === 'done' && mode === 'pill') {
      setMode('list');
      postToShell({ type: 'expand' });
    }
  }, [state, mode]);

  const onAction = useCallback(
    (action: WidgetAction) => {
      const run = (call: Promise<WidgetSnapshot | null>) =>
        void call.then(apply, () => {
          // The next reading shows what really happened; a refused action leaves nothing to undo.
        });
      switch (action.type) {
        case 'collapse':
          setMode('pill');
          postToShell({ type: 'collapse' });
          return;
        case 'expand':
          setMode('list');
          postToShell({ type: 'expand' });
          return;
        case 'close':
          run(client.clear());
          postToShell({ type: 'close' });
          return;
        case 'cancel-all':
          return run(client.cancelAll());
        case 'finish-after-current':
          return run(client.finishAfterCurrent());
        case 'cancel':
          return run(client.cancel(action.id));
        case 'retry':
          return run(client.retry(action.id));
        case 'reveal':
          return run(client.reveal(action.id));
        case 'reveal-all':
          return run(client.revealAll());
      }
    },
    [apply, client]
  );

  return (
    <div className="widget-stage" ref={stage}>
      {unreachable && (
        <NoticeCard
          title={t('widgetUnreachable')}
          t={t}
          onClose={() => postToShell({ type: 'close' })}
        />
      )}
      {snapshot && (
        <ActivityWidget
          snapshot={snapshot}
          mode={mode}
          t={t}
          platform={platform}
          onAction={onAction}
        />
      )}
    </div>
  );
}

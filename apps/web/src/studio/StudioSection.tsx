import { Lock } from 'lucide-react';
import { Suspense, useEffect, useState } from 'react';
import { useAgentStatus } from '../AgentContext';
import { ICON_SIZE, ICON_STROKE } from '../components/icons';
import { Breadcrumb, Card, Link, RouteSkeleton } from '../components/ui/index';
import { useI18n } from '../i18n';
import { internalLink, navigateTo } from '../lib/navigation';
import type { StudioTool } from './tools';

/**
 * The studio, a tab of a space, on the same surface as the other tabs: its tools as cards, or
 * the one that is open under a trail back to them. A tool once opened stays mounted while it is
 * out of sight, like the space's sections, so a trip to the list or to another tab keeps what
 * was set up and paid for.
 *
 * The tools come from the shell (studio/tools.ts, read there), so the list of what the studio
 * has, and the code that loads each tool, are not a chunk of their own.
 */
export function StudioSection({
  teamId,
  tools,
  tool,
  routeFor
}: {
  teamId: string;
  tools: readonly StudioTool[];
  /** The open tool's id from the address; null shows the list. */
  tool: string | null;
  /** The studio's address with this tool open, or the list for null. */
  routeFor: (tool: string | null) => string;
}) {
  const { t } = useI18n();
  const { connection } = useAgentStatus();
  const single = tools.length === 1;
  const open = single ? tools[0] : (tools.find(entry => entry.id === tool) ?? null);
  const [opened, setOpened] = useState<ReadonlySet<string>>(() => new Set(open ? [open.id] : []));
  useEffect(() => {
    if (open)
      setOpened(current => (current.has(open.id) ? current : new Set(current).add(open.id)));
  }, [open]);

  return (
    <section className="team-panel flex min-w-0 flex-col gap-4" aria-label={t('studioTitle')}>
      {open && single ? (
        <h2 className="studio-trail">{t(open.title)}</h2>
      ) : open ? (
        // One trail, as the explorer's: the studio a press away, the tool as the page's name.
        <Breadcrumb
          className="studio-trail"
          label={t('studioTitle')}
          items={[
            {
              id: 'studio-trail',
              label: t('studioTitle'),
              onSelect: () => navigateTo(routeFor(null))
            },
            { id: `studio-trail-${open.id}`, label: <h2>{t(open.title)}</h2> }
          ]}
        />
      ) : (
        <>
          <div className="team-panel-heading">
            <h2>{t('studioTitle')}</h2>
          </div>
          <ul className="studio-tools">
            {tools.map(entry => (
              // The whole card opens the tool, as a tile of the home page does.
              <Card
                key={entry.id}
                as="li"
                role="panel"
                interactive
                data-glow
                className="studio-card"
                icon={<entry.icon size={ICON_SIZE} strokeWidth={ICON_STROKE} />}
                title={
                  <Link
                    className="home-tile-link"
                    href={routeFor(entry.id)}
                    onClick={event => internalLink(event, routeFor(entry.id))}
                  >
                    {t(entry.title)}
                  </Link>
                }
              >
                {connection !== 'connected' && (
                  <p className="home-tile-note is-locked">
                    <Lock strokeWidth={ICON_STROKE} aria-hidden="true" />
                    {t('toolTileNeedsSoty')}
                  </p>
                )}
              </Card>
            ))}
          </ul>
        </>
      )}
      {tools
        .filter(entry => entry === open || opened.has(entry.id))
        .map(entry => (
          <div key={entry.id} hidden={entry !== open}>
            <Suspense fallback={<RouteSkeleton variant="tool" label={t('loading')} />}>
              <entry.Component teamId={teamId} />
            </Suspense>
          </div>
        ))}
    </section>
  );
}

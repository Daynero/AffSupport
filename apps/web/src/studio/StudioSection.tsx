import { ChevronLeft } from 'lucide-react';
import { Suspense, useEffect, useState } from 'react';
import { ICON_SIZE, ICON_STROKE } from '../components/icons';
import { Card, Link, RouteSkeleton } from '../components/ui/index';
import { useI18n } from '../i18n';
import { internalLink } from '../lib/navigation';
import type { StudioTool } from './tools';

/**
 * The video studio, a tab of a space: its tools as cards, or the one that is open with the way
 * back to them. A tool once opened stays mounted while it is out of sight, like the space's
 * sections, so a trip to the list or to another tab keeps what was set up and paid for.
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
  const open = tools.find(entry => entry.id === tool) ?? null;
  const [opened, setOpened] = useState<ReadonlySet<string>>(() => new Set(open ? [open.id] : []));
  useEffect(() => {
    if (open)
      setOpened(current => (current.has(open.id) ? current : new Set(current).add(open.id)));
  }, [open]);

  return (
    <div className="workspace">
      {open ? (
        <Link
          variant="standalone"
          className="studio-back"
          href={routeFor(null)}
          onClick={event => internalLink(event, routeFor(null))}
          leading={<ChevronLeft size={ICON_SIZE} strokeWidth={ICON_STROKE} />}
        >
          {t('studioTitle')}
        </Link>
      ) : (
        <>
          <header className="page-heading">
            <h2>{t('studioTitle')}</h2>
          </header>
          <ul className="studio-tools">
            {tools.map(entry => (
              <Card
                key={entry.id}
                as="li"
                role="panel"
                icon={<entry.icon size={ICON_SIZE} strokeWidth={ICON_STROKE} />}
                title={
                  <Link
                    href={routeFor(entry.id)}
                    onClick={event => internalLink(event, routeFor(entry.id))}
                  >
                    {t(entry.title)}
                  </Link>
                }
                description={t(entry.description)}
              />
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
    </div>
  );
}

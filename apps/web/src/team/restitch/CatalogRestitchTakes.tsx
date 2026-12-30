/** Whose files the next videos of a catalog are made with, beside its re-stitch switch (102). */

import '../../styles/restitch-levels.lazy.css';
import { useEffect, useState } from 'react';
import {
  readCatalogRestitchAuthor,
  type CatalogRestitchAuthor
} from '../../api/team-restitch-pools';
import { useI18n } from '../../i18n';
import { RestitchTakes } from './RestitchTakes';
import { useRestitchPools } from './restitchPools';

export function CatalogRestitchTakes({ teamId, catalogId }: { teamId: string; catalogId: string }) {
  const { t } = useI18n();
  const pools = useRestitchPools(teamId).value;
  const known = Boolean(pools);
  const [author, setAuthor] = useState<CatalogRestitchAuthor | null>(null);
  useEffect(() => {
    if (!known) return;
    let looking = true;
    setAuthor(null);
    readCatalogRestitchAuthor(teamId, catalogId).then(
      answer => {
        if (looking) setAuthor(answer);
      },
      // The card is whole without this line; nothing here is waited for.
      () => undefined
    );
    return () => {
      looking = false;
    };
  }, [teamId, catalogId, known]);

  if (!pools || !author?.who) return null;
  if (author.who === 'me') {
    // A catalog keeps the end it was made with, whatever the settings say since.
    const video = (author.end ?? pools.endKind) === 'video';
    return pools.endOn ? <RestitchTakes pools={pools} slot="end" video={video} /> : null;
  }
  if (author.who === 'person' && !author.name) return null;
  return (
    <p className="restitch-takes">
      <span>
        {author.who === 'space'
          ? t('restitchAuthorSpace')
          : t('restitchAuthorPerson', { name: author.name! })}
      </span>
    </p>
  );
}

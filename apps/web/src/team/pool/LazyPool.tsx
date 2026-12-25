import { Suspense, type ComponentType, type ReactNode } from 'react';
import { FormField } from '../../components/ui';
import { useI18n } from '../../i18n';
import { ChunkFailedActions, recoverableLazy } from '../../lib/recoverable-lazy';
import { poolPieces } from './refusal';

/*
 * The pool's pieces on screens that stand without them. Each draws nothing until the pool is read,
 * so nothing is drawn while its code is on the way either, and a code that will not load leaves
 * the screen as it is in a space without a pool. Only the choice of whose helper is invited says so:
 * without it the invited one would silently become the helper of whoever invites.
 */
type Pieces = Awaited<ReturnType<typeof poolPieces>>;

type Retry = (() => void) | null;

function piece<Props extends object>(
  pick: (pieces: Pieces) => ComponentType<Props>,
  failed: (retry: Retry) => ReactNode = () => null
) {
  const { Component } = recoverableLazy(poolPieces, pick, (_, retry) => failed(retry));
  return function PoolPiece(props: Props) {
    return (
      <Suspense fallback={null}>
        <Component {...props} />
      </Suspense>
    );
  };
}

function HelperFieldFailed({ retry }: { retry: Retry }) {
  const { t } = useI18n();
  return (
    <FormField className="col-span-full" label={t('shareHelperOf')} error={t('chunkFailedTitle')}>
      <ChunkFailedActions onRetry={retry} />
    </FormField>
  );
}

export const HelperField = piece(
  pieces => pieces.HelperField,
  retry => <HelperFieldFailed retry={retry} />
);
export const MoreShare = piece(pieces => pieces.MoreShare);
export const PoolNews = piece(pieces => pieces.PoolNews);
export const RefusalRoom = piece(pieces => pieces.RefusalRoom);
export const RoomAlert = piece(pieces => pieces.RoomAlert);

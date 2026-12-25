import { Suspense, type ComponentType } from 'react';
import { recoverableLazy } from '../../lib/recoverable-lazy';
import { poolPieces } from './refusal';

/*
 * The pool's pieces on screens that stand without them. Each draws nothing until the pool is read,
 * so nothing is drawn while its code is on the way either, and a code that will not load leaves
 * the screen as it is in a space without a pool.
 */
type Pieces = Awaited<ReturnType<typeof poolPieces>>;

function piece<Props extends object>(pick: (pieces: Pieces) => ComponentType<Props>) {
  const { Component } = recoverableLazy(poolPieces, pick, () => null);
  return function PoolPiece(props: Props) {
    return (
      <Suspense fallback={null}>
        <Component {...props} />
      </Suspense>
    );
  };
}

export const HelperField = piece(pieces => pieces.HelperField);
export const MoreShare = piece(pieces => pieces.MoreShare);
export const PoolNews = piece(pieces => pieces.PoolNews);
export const RefusalRoom = piece(pieces => pieces.RefusalRoom);
export const RoomAlert = piece(pieces => pieces.RoomAlert);

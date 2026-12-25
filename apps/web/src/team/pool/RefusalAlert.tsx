import { useState, type ReactNode } from 'react';
import { Alert, type AlertProps } from '../../components/ui/index';
import { RefusalRoom } from './LazyPool';
import { quotaRefusalOf } from './refusal';
import type { Room } from './RefusalRoom';

/**
 * An error's alert that knows a refusal for room: `children` are the words for everything else, and
 * `hint` stays under either. One alert all along: the pool's words come into it, not in its place.
 */
export function RefusalAlert({
  teamId,
  cause,
  hint,
  children,
  ...alert
}: { teamId: string; cause: unknown; hint?: ReactNode } & Omit<AlertProps, 'action' | 'color'>) {
  const refusal = quotaRefusalOf(cause);
  const [room, setRoom] = useState<Room | null>(null);
  return (
    <>
      <Alert color="error" {...alert} action={room?.action}>
        {room?.text ?? children}
        {hint}
      </Alert>
      {refusal && <RefusalRoom teamId={teamId} {...refusal} onRoom={setRoom} />}
    </>
  );
}

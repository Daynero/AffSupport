import {
  createContext,
  lazy,
  Suspense,
  useContext,
  useState,
  type ComponentType,
  type ReactNode
} from 'react';
import { behaviourFlag } from '../lib/feature-flags';
import type { SotyFace } from '../components/SotyPill';
import type { UpdateButtonState } from './update-button';

/** What was asked of an app that cannot do it: the control's own words, or an `AppAbility` id. */
export interface UpdateSubject {
  subject?: string;
  ability?: string;
}

export interface UpdateCenterValue {
  /** What the header's button says; null while there is nothing to say. */
  state: UpdateButtonState | null;
  /** The same in the header's words, whose code comes with the engine. */
  face: SotyFace | null;
  press(): void;
  /** Opens the window naming the act. False when an update is not the answer to it. */
  explain(what: UpdateSubject): boolean;
}

export interface UpdateEngineProps {
  publish(value: UpdateCenterValue | null): void;
}

const UpdateCenterContext = createContext<UpdateCenterValue | null>(null);

/** Null with the flag off, and outside the app shell. */
export const useUpdateCenter = () => useContext(UpdateCenterContext);

// Their code left the first screen with 098: a notice may come a moment after the page.
const ReleaseUpdateNotice = lazy<ComponentType>(() =>
  import('../components/ReleaseUpdateNotice').catch(() => ({ default: () => null }))
);

const UpdateEngine = lazy<ComponentType<UpdateEngineProps>>(() =>
  // Without its code the person still hears of an update, the way they did before.
  import('./UpdateEngine').catch(() => ({ default: () => <ReleaseUpdateNotice /> }))
);

/**
 * The one voice about the app's updates (098): the header button and its window with the flag
 * on, the notices they replace with it off — never both. The engine owns the native updater's
 * stream, so it is mounted once and only here; its code is fetched only when the flag is on.
 */
export function UpdateCenter({ children }: { children: ReactNode }) {
  const [on] = useState(() => behaviourFlag('updateButton'));
  const [value, publish] = useState<UpdateCenterValue | null>(null);
  return (
    <UpdateCenterContext.Provider value={value}>
      {children}
      <Suspense fallback={null}>
        {on ? <UpdateEngine publish={publish} /> : <ReleaseUpdateNotice />}
      </Suspense>
    </UpdateCenterContext.Provider>
  );
}

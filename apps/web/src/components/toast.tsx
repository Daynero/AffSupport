import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode
} from 'react';
import { createPortal } from 'react-dom';
import { usePopupHost } from '../lib/layerHost';
import { useI18n } from '../i18n';
import { X } from 'lucide-react';
import { ICON_SIZE, ICON_STROKE } from './icons';
import { Button, IconButton, Progress } from './ui/index';
import type { UiColor } from './ui/types';

/**
 * A toast says one of four things, and each one is a colour role (021, T024):
 * it worked, it needs watching, it failed, or here is what happened.
 */
export type ToastTone = 'success' | 'warning' | 'error' | 'info';

/**
 * A one-shot affordance carried by a toast: Undo for a reversible mutation,
 * Retry for a failed one. The action owns its own outcome reporting — it runs
 * through the same provider, so a toast raised here must not also report on
 * its behalf or every failure would be announced twice.
 */
export interface ToastAction {
  label: string;
  run: () => void | Promise<void>;
}

export interface ToastInput {
  tone: ToastTone;
  text: string;
  action?: ToastAction;
  /** Survives the auto-dismiss timer; the reader closes it. */
  sticky?: boolean;
  /**
   * 0–100 while work is in flight, for a toast that reports on something that
   * takes long enough to wonder about — pasting twenty files, say. Omitted for
   * the ordinary one-line outcome.
   */
  progress?: number | 'indeterminate';
  /** Current local-only stage; not a server status. */
  stageLabel?: string;
  detail?: string;
  /**
   * Two kinds of work running side by side, each on its own line in its own colour — the
   * stitching being cut on this computer while the cut videos go up (owner, 2026-12-04). In
   * place of `progress` and `stageLabel`: one bar cannot say two things.
   */
  tracks?: readonly ToastTrack[];
  /**
   * False for work still running (owner, 2026-12-04): closing the only sign of an upload left
   * no way to tell whether it went on, and no way to stop it. Such a toast offers its own
   * Cancel as the action and goes away when the work ends.
   */
  dismissible?: boolean;
}

export interface ToastTrack {
  id: string;
  label: string;
  /** 0–100, or 'indeterminate' while work runs that nothing measures yet. */
  value: number | 'indeterminate';
  /** The number at the line's end: "1 of 2", "45%", "after trimming". */
  detail?: string;
  color: UiColor;
  /** Work is moving on this line now: its fill drifts, in its own colour. */
  active: boolean;
}

export interface ToastMessage extends ToastInput {
  readonly id: number;
}

export interface ToastContextValue {
  toasts: readonly ToastMessage[];
  /** Show a toast; returns its id so a caller can dismiss it early. */
  push: (input: ToastInput) => number;
  /**
   * Change a toast that is already showing — the count as it climbs, and the
   * turn from "copying" into "copied". A running job that raised a new toast
   * per file would bury the screen; this keeps it to one line that moves.
   */
  update: (id: number, patch: Partial<ToastInput>) => void;
  dismiss: (id: number) => void;
}

/* An error has to survive being read after the eye has already moved on, and an
   Undo has to survive a double-take ("wait — did I mean to do that?"), so both
   outlast a plain confirmation. */
const DISMISS_MS: Record<ToastTone, number> = {
  success: 4_000,
  info: 5_000,
  // A warning is not an error, but it is also not a receipt: it stays long
  // enough that the thing it warns about is still on screen when it is read.
  warning: 7_000,
  error: 8_000
};
// Long enough to read what happened and reach the button: an undo on an
// inline, unconfirmed delete is the one place nine seconds proved short.
const ACTION_DISMISS_MS = 14_000;

function lifetimeMs(input: ToastInput): number {
  if (input.action) return Math.max(ACTION_DISMISS_MS, DISMISS_MS[input.tone]);
  return DISMISS_MS[input.tone];
}

const ToastContext = createContext<ToastContextValue | null>(null);

/**
 * The single notification channel for team mode: every mutation resolves to
 * exactly one visible outcome here (contracts/ui-conventions.md). It is a
 * provider rather than per-surface state because outcomes have to outlive the
 * surface that started them — a dialog closes, a row unmounts, and the toast
 * still has to be readable.
 */
export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<readonly ToastMessage[]>([]);
  const nextId = useRef(0);
  const gone = useRef(false);
  const timers = useRef(new Map<number, number>());

  const dismiss = useCallback((id: number) => {
    const timer = timers.current.get(id);
    if (timer !== undefined) {
      window.clearTimeout(timer);
      timers.current.delete(id);
    }
    setToasts(current => current.filter(toast => toast.id !== id));
  }, []);

  const push = useCallback(
    (input: ToastInput) => {
      if (gone.current) return 0;
      const id = ++nextId.current;
      setToasts(current => [...current, { ...input, id }]);
      if (!input.sticky) {
        timers.current.set(
          id,
          window.setTimeout(() => dismiss(id), lifetimeMs(input))
        );
      }
      return id;
    },
    [dismiss]
  );

  const update = useCallback(
    (id: number, patch: Partial<ToastInput>) => {
      setToasts(current =>
        current.map(toast => (toast.id === id ? { ...toast, ...patch } : toast))
      );
      // A toast that stops being sticky starts its clock now, so "copied" fades
      // like any other confirmation instead of waiting to be closed by hand.
      const stopsBeingSticky = patch.sticky === false;
      if (stopsBeingSticky && !timers.current.has(id)) {
        timers.current.set(
          id,
          window.setTimeout(() => dismiss(id), lifetimeMs({ tone: 'success', text: '', ...patch }))
        );
      }
    },
    [dismiss]
  );

  useEffect(() => {
    const pending = timers.current;
    gone.current = false;
    return () => {
      gone.current = true;
      for (const timer of pending.values()) window.clearTimeout(timer);
      pending.clear();
    };
  }, []);

  const value = useMemo<ToastContextValue>(
    () => ({ toasts, push, update, dismiss }),
    [dismiss, push, toasts, update]
  );

  return (
    <ToastContext.Provider value={value}>
      {children}
      <ToastRegion toasts={toasts} onDismiss={dismiss} />
    </ToastContext.Provider>
  );
}

function ToastRegion({
  toasts,
  onDismiss
}: {
  toasts: readonly ToastMessage[];
  onDismiss: (id: number) => void;
}) {
  const host = usePopupHost();
  const { t } = useI18n();
  /*
   * On the body, and always there (024, T113).
   *
   * The region used to be rendered wherever the provider sat — inside the
   * page's `<main>` — while every dialog is portalled to the body. Its
   * `--layer-toast` therefore only counted inside the page's own stacking
   * context: any ancestor that makes one (the page's entrance animation does,
   * with a transform) put a dialog's own Undo underneath the dialog. And it was
   * mounted only once there was a toast, which is too late for some screen
   * readers to treat it as a live region at all; an empty one costs nothing.
   */
  const region = (
    <div className="ui-toast-region" aria-live="polite" aria-atomic="false">
      {toasts.map(toast => (
        <div
          key={toast.id}
          /* The tone decides the role, so a failure in a toast is the same red
             as a failure in an alert or on a badge. */
          className={`ui-toast ui-toast-${toast.tone} ui-color-${
            toast.tone === 'error'
              ? 'error'
              : toast.tone === 'success'
                ? 'success'
                : toast.tone === 'warning'
                  ? 'warning'
                  : 'info'
          }`}
          role={toast.tone === 'error' ? 'alert' : 'status'}
        >
          <div className="ui-toast-body">
            <p className="ui-toast-text">{toast.text}</p>
            {toast.stageLabel && (
              <p className="ui-toast-text">
                {toast.stageLabel}
                {typeof toast.progress === 'number'
                  ? ` ${Math.floor(Math.max(0, Math.min(100, toast.progress)) / 5) * 5}%`
                  : ''}
              </p>
            )}
            {toast.detail && <p className="ui-toast-text">{toast.detail}</p>}
            {toast.tracks && toast.tracks.length > 0 && (
              <div className="ui-toast-tracks" aria-live="off">
                {toast.tracks.map(track => (
                  <div key={track.id} className="ui-toast-track">
                    <div className="ui-toast-track-heading">
                      <span>{track.label}</span>
                      {track.detail && <span>{track.detail}</span>}
                    </div>
                    <Progress
                      value={typeof track.value === 'number' ? track.value : undefined}
                      color={track.color}
                      size="xs"
                      flowing={track.active}
                      label={track.label}
                      valueText={track.detail ? `${track.label} ${track.detail}` : undefined}
                    />
                  </div>
                ))}
              </div>
            )}
            {toast.progress !== undefined && (
              <div aria-live="off">
                <Progress
                  value={typeof toast.progress === 'number' ? toast.progress : undefined}
                  color={toast.tone === 'error' ? 'error' : 'info'}
                  size="xs"
                  label={toast.stageLabel ?? toast.text}
                  valueText={
                    typeof toast.progress === 'number'
                      ? `${toast.stageLabel ?? toast.text} ${Math.floor(Math.max(0, Math.min(100, toast.progress)) / 5) * 5}%`
                      : undefined
                  }
                />
              </div>
            )}
          </div>
          <div className="ui-toast-controls">
            {toast.action && (
              /* The inventory's controls (024, T035): the toast stays ours —
                 its tones, lifetimes, action and progress — but what is
                 pressed in it is the same button as everywhere else. */
              <Button
                size="sm"
                variant="ghost"
                color="primary"
                className="ui-toast-action"
                onClick={() => {
                  const run = toast.action?.run;
                  // Dismiss first: the affordance is one-shot, and leaving it
                  // clickable while the undo is in flight invites a double undo.
                  onDismiss(toast.id);
                  // The action reports its own outcome through this provider.
                  if (run) void Promise.resolve(run()).catch(() => undefined);
                }}
              >
                {toast.action.label}
              </Button>
            )}
            {toast.dismissible !== false && (
              <IconButton
                size="sm"
                className="ui-toast-dismiss"
                label={t('toastDismiss')}
                onClick={() => onDismiss(toast.id)}
              >
                <X size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
              </IconButton>
            )}
          </div>
        </div>
      ))}
    </div>
  );
  return host ? createPortal(region, host) : region;
}

export function ToastContextOverride({
  value,
  children
}: {
  value: ToastContextValue;
  children: ReactNode;
}) {
  return <ToastContext.Provider value={value}>{children}</ToastContext.Provider>;
}

export function useToasts(): ToastContextValue {
  const value = useContext(ToastContext);
  if (!value) throw new Error('useToasts must be used inside ToastProvider');
  return value;
}

/** Local operation providers also mount in isolated previews without a toast host. */
export function useOptionalToasts(): ToastContextValue | null {
  return useContext(ToastContext);
}

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  launchValuesEqual,
  type LaunchDraft,
  type LaunchDetail,
  type LaunchSourceSnapshot
} from '@video-compressor/shared';
import { newLaunchDraft } from './launchDraftDefaults';
import { withSeedCreatives, type LaunchSeedCreatives } from './launchSeed';
/**
 * A new launch opened with a creative already chosen (Explorer's «Launch») starts from
 * an edit, not from a blank form: the baseline is the blank form, so the chosen creative
 * is unsaved and autosave keeps the launch as a draft at once. With the creative as the
 * baseline, closing the editor without touching anything else lost the launch.
 */
export function useLaunchDraft(detail: LaunchDetail | null, seed?: LaunchSeedCreatives | null) {
  const [blank] = useState<LaunchDraft>(() => detail?.draft ?? newLaunchDraft());
  const [config, setConfig] = useState<LaunchDraft>(() =>
    detail ? detail.draft : withSeedCreatives(blank, seed?.materials, seed?.kind)
  );
  const [sources, setSources] = useState<LaunchSourceSnapshot | null>(
    detail?.expectedSourceSnapshot ?? null
  );
  const [baseVersion, setBaseVersion] = useState(detail?.version ?? null);
  const saved = useRef({
    config: blank,
    sources: detail?.expectedSourceSnapshot ?? null
  });
  const id = useRef(detail?.id ?? null);
  const current = useRef({ config, sources });
  current.current = { config, sources };
  const dirty = !launchValuesEqual({ config, sources }, saved.current);
  useEffect(() => {
    if ((detail?.id ?? null) !== id.current) {
      const adoptingOwnDraft =
        id.current === null &&
        detail !== null &&
        launchValuesEqual(saved.current.config, detail.draft);
      id.current = detail?.id ?? null;
      setBaseVersion(detail?.version ?? null);
      const next = detail?.draft ?? newLaunchDraft();
      saved.current = {
        config: next,
        sources: detail?.expectedSourceSnapshot ?? null
      };
      if (!adoptingOwnDraft) {
        setConfig(next);
        setSources(detail?.expectedSourceSnapshot ?? null);
      }
    } else if (detail && !dirty) {
      setBaseVersion(detail.version);
      // A Launch that was never generated (and every fresh copy of one) has no saved
      // source snapshot: the editor resolves it live. A re-read of the same, unchanged
      // draft must not wipe that resolution back to null, or Generate is refused with
      // nothing to point at and nothing re-resolves it (1.4.3, found on next).
      const sources =
        detail.expectedSourceSnapshot === null &&
        current.current.sources !== null &&
        launchValuesEqual(current.current.config, detail.draft)
          ? current.current.sources
          : detail.expectedSourceSnapshot;
      saved.current = { config: detail.draft, sources };
      setConfig(detail.draft);
      setSources(sources);
    } else if (
      detail &&
      detail.version !== baseVersion &&
      launchValuesEqual(
        { config: detail.draft, sources: detail.expectedSourceSnapshot },
        saved.current
      )
    ) {
      // The launch version moved without a draft change (an account assignment, a
      // status or dictionary write). Keep local edits; only rebase their next save.
      setBaseVersion(detail.version);
    }
  }, [detail, dirty]);
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);
  const acknowledge = (
    draft: LaunchDraft,
    expectedSources: LaunchSourceSnapshot | null = sources,
    version?: string
  ) => {
    saved.current = { config: draft, sources: expectedSources };
    if (version !== undefined) setBaseVersion(version);
  };
  /**
   * The server's saved draft becomes both the baseline and the editor's value. Only for
   * a draft the editor submitted unchanged: the server may spell it more fully (defaults
   * filled in), and keeping the shorter local shape would read as an edit and be
   * autosaved back over the fuller one.
   */
  const adopt = (
    draft: LaunchDraft,
    expectedSources: LaunchSourceSnapshot | null = sources,
    version?: string
  ) => {
    acknowledge(draft, expectedSources, version);
    setConfig(draft);
    setSources(expectedSources);
  };
  const resolveSources = useCallback((next: LaunchSourceSnapshot) => {
    // Filling an initially absent authoritative snapshot is not an edit.
    // A changed configuration or a previously saved snapshot still stays dirty.
    if (
      current.current.sources === null &&
      saved.current.sources === null &&
      launchValuesEqual(current.current.config, saved.current.config)
    )
      saved.current.sources = next;
    setSources(next);
  }, []);
  return {
    config,
    setConfig,
    sources,
    setSources,
    resolveSources,
    dirty,
    acknowledge,
    adopt,
    baseVersion,
    isDirty: () => !launchValuesEqual({ config, sources }, saved.current)
  };
}

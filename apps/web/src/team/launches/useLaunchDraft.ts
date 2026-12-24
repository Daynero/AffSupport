import { useCallback, useEffect, useRef, useState } from 'react';
import {
  launchValuesEqual,
  type LaunchDraft,
  type LaunchDetail,
  type LaunchSourceSnapshot
} from '@video-compressor/shared';
import { newLaunchDraft } from './launchDraftDefaults';
import { mergeLaunchDraft } from './launchDraftMerge';
import { withSeedCreatives, type LaunchSeedCreatives } from './launchSeed';
/**
 * A new launch opened with a creative already chosen (Explorer's «Launch») starts from
 * an edit, not from a blank form: the baseline is the blank form, so the chosen creative
 * is unsaved and autosave keeps the launch as a draft at once. With the creative as the
 * baseline, closing the editor without touching anything else lost the launch.
 */
export function useLaunchDraft(
  detail: LaunchDetail | null,
  seed?: LaunchSeedCreatives | null,
  /** Fields this editor and a newer saved draft both changed; `from` is the version it knew. */
  onClash?: (
    clashes: string[],
    latest: LaunchDetail,
    from: string | null,
    kept: LaunchDraft
  ) => void
) {
  const clashHandler = useRef(onClash);
  clashHandler.current = onClash;
  const [blank] = useState<LaunchDraft>(() => detail?.draft ?? newLaunchDraft());
  const [config, setConfig] = useState<LaunchDraft>(() =>
    detail ? detail.draft : withSeedCreatives(blank, seed?.materials, seed?.kind)
  );
  const [sources, setSources] = useState<LaunchSourceSnapshot | null>(
    detail?.expectedSourceSnapshot ?? null
  );
  const [baseVersion, setBaseVersion] = useState(detail?.version ?? null);
  const knownVersion = useRef(baseVersion);
  knownVersion.current = baseVersion;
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
    } else if (detail && baseVersion !== null && newer(baseVersion, detail.version)) {
      // The page has not read again what a save here already merged with: taking its older copy
      // would write everything saved since back over it.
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
    } else if (detail && detail.version !== baseVersion && newer(detail.version, baseVersion)) {
      // The launch moved on under local edits: an RK assignment, a status, this person's own
      // save seen before its reply, or another tab or person. Local edits are rebased onto it
      // field by field and saved over it — never parked behind a «changed elsewhere» banner
      // that also kept the dialog from closing (1.8.2, owner, a copied launch).
      rebaseOnto(detail);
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
  /**
   * Takes a newer saved launch as the base of local edits: what only this editor changed is
   * kept, what only the newer draft changed is taken, a field both changed keeps the value on
   * screen. Returns what the form holds afterwards, for a save to send at once.
   */
  const rebaseOnto = (latest: LaunchDetail) => {
    const merged = mergeLaunchDraft(saved.current, current.current, {
      config: latest.draft,
      sources: latest.expectedSourceSnapshot
    });
    const from = knownVersion.current;
    saved.current = { config: latest.draft, sources: latest.expectedSourceSnapshot };
    current.current = { config: merged.config, sources: merged.sources };
    knownVersion.current = latest.version;
    if (merged.clashes.length) clashHandler.current?.(merged.clashes, latest, from, merged.config);
    setConfig(merged.config);
    setSources(merged.sources);
    setBaseVersion(latest.version);
    return merged;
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
    rebase: rebaseOnto,
    isDirty: () => !launchValuesEqual({ config, sources }, saved.current)
  };
}

/** Launch versions are decimal integers; a missing base is older than any saved version. */
function newer(next: string, base: string | null) {
  if (base === null) return true;
  try {
    return BigInt(next) > BigInt(base);
  } catch {
    return next !== base;
  }
}

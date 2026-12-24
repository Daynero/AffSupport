import { useEffect, useRef, useState } from 'react';
import {
  fitCatalogToCreatives,
  launchValuesEqual,
  resolveLaunchDefaults,
  type LaunchDraft
} from '@video-compressor/shared';
import { launchApi } from '../../api/team';
import { observeLaunchDefaults } from '../../analytics/launch-defaults';
import { launchBrowserTimezone } from './launchTimezone';
import { applyProfileValues, profileValues } from './profileValues';
import { withNamedEnd, withSpaceEndKind } from './RestitchModeControl';

type Profile = Awaited<ReturnType<typeof launchApi.defaults>>;
export function resolvedLaunchDefaults(profile: Profile): LaunchDraft {
  return profileValues(resolveLaunchDefaults(profile, new Date(), launchBrowserTimezone()));
}

/** Whether a launch holds these values; without an end of its own it ends on a picture. */
const holds = (config: LaunchDraft, values: LaunchDraft) =>
  launchValuesEqual(withNamedEnd(profileValues(config), 'image'), withNamedEnd(values, 'image'));

export function useOfferDefaults({
  teamId,
  config,
  workspace,
  existing,
  disabled,
  buyers,
  shape,
  onApply
}: {
  teamId: string;
  config: LaunchDraft;
  workspace: Profile;
  existing: boolean;
  disabled: boolean;
  buyers: { id: string }[];
  /** Lays what the user remembered (the stitch duration) over a profile's values before use. */
  shape?: (values: LaunchDraft) => LaunchDraft;
  onApply: (next: LaunchDraft) => void;
}) {
  const shaped = (values: LaunchDraft) => (shape ? shape(values) : values);
  const openedExisting = useRef(existing);
  const lastSelection = useRef({ teamId, offerId: config.offerId });
  const selectionChanged = useRef(false);
  const proposalEpoch = useRef(0);
  const readFlow = useRef<{ offerId?: string; id: string } | null>(null);
  const [retry, setRetry] = useState(0);
  const [state, setState] = useState<{
    offerId?: string;
    loading: boolean;
    error?: unknown;
    profile: Profile;
  }>({ loading: Boolean(config.offerId), profile: null });
  const [proposal, setProposal] = useState<{
    offerId?: string;
    values: LaunchDraft;
    source: 'offer' | 'workspace' | 'builtin';
  } | null>(null);
  const [source, setSource] = useState<'offer' | 'workspace' | 'builtin' | 'current'>(
    existing ? 'current' : workspace ? 'workspace' : 'builtin'
  );
  const baseline = useRef(
    existing ? profileValues(config) : shaped(resolvedLaunchDefaults(workspace))
  );
  const [buyerMissing, setBuyerMissing] = useState(false);
  const latest = useRef({ config, workspace, existing, disabled, buyers, onApply });
  latest.current = { config, workspace, existing, disabled, buyers, onApply };
  const applied = useRef<ReturnType<typeof observeLaunchDefaults> | null>(null);
  const apply = (values: LaunchDraft, nextSource: 'offer' | 'workspace' | 'builtin') => {
    if (latest.current.disabled) return;
    const safe = { ...values };
    const missing = Boolean(
      safe.buyerId && !latest.current.buyers.some(row => row.id === safe.buyerId)
    );
    if (missing) delete safe.buyerId;
    setBuyerMissing(missing);
    applied.current = observeLaunchDefaults(
      'apply',
      nextSource === 'offer' ? 'offer' : 'workspace'
    );
    baseline.current = safe;
    setSource(nextSource);
    setProposal(null);
    latest.current.onApply(fitCatalogToCreatives(applyProfileValues(latest.current.config, safe)));
  };
  const applyRef = useRef(apply);
  applyRef.current = apply;
  useEffect(() => {
    if (applied.current && holds(config, baseline.current)) {
      applied.current.finish('success');
      applied.current = null;
    }
  }, [config]);
  useEffect(() => () => applied.current?.finish('cancelled'), []);
  useEffect(() => {
    if (disabled) {
      proposalEpoch.current++;
      setProposal(null);
    }
  }, [disabled]);
  const first = useRef(true);
  useEffect(() => {
    const initial = first.current;
    first.current = false;
    const offerId = config.offerId;
    if (lastSelection.current.teamId !== teamId || lastSelection.current.offerId !== offerId) {
      selectionChanged.current = true;
      lastSelection.current = { teamId, offerId };
    }
    const epoch = proposalEpoch.current;
    const allowProposal = !latest.current.disabled;
    let active = true;
    if (!readFlow.current || readFlow.current.offerId !== offerId)
      readFlow.current = { offerId, id: crypto.randomUUID() };
    const observation = observeLaunchDefaults(
      'read',
      offerId ? 'offer' : 'workspace',
      readFlow.current.id
    );
    setState({ offerId, loading: true, profile: null });
    setProposal(null);
    setBuyerMissing(false);
    // Fresh general defaults are read on each actual selection, not on realtime.
    const request = offerId ? launchApi.defaults(teamId, offerId) : Promise.resolve(null);
    // An offer just picked: the general ones are read beside its own, not after them — most
    // offers have none saved, and Generate waits for both. Opening a saved launch asks only
    // for what it needs.
    const generalRead =
      offerId && selectionChanged.current ? (async () => launchApi.defaults(teamId))() : null;
    generalRead?.catch(() => undefined);
    void request
      .then(async profile => {
        if (!active) return;
        const general = !profile
          ? generalRead
            ? await generalRead
            : initial && !offerId
              ? latest.current.workspace
              : await launchApi.defaults(teamId)
          : null;
        if (!active) return;
        const nextSource = profile ? 'offer' : general ? 'workspace' : 'builtin';
        // Defaults that name no end start on the person's own, as a new launch does.
        const values = await withSpaceEndKind(
          teamId,
          shaped(resolvedLaunchDefaults(profile ?? general))
        );
        if (!active) return;
        setState({ offerId, loading: false, profile });
        // No reset decision when there is no saved profile, or nothing would change.
        const available: typeof proposal =
          nextSource !== 'builtin' && !holds(latest.current.config, values)
            ? { offerId, values, source: nextSource }
            : null;
        observation.finish('success');
        // Reopening a saved launch is not an offer-selection action.
        // Effect replay in StrictMode is still the same initial selection.
        if (openedExisting.current && !selectionChanged.current) return;
        if (initial && !offerId) return;
        // A retry/operation can lock and unlock while this read is in flight.
        // It must never resurrect an obsolete reset decision over generation.
        if (!allowProposal || latest.current.disabled || epoch !== proposalEpoch.current) return;
        // Every actual selection uses the same explicit decision, including
        // fresh drafts that autosave has already assigned an ID.
        setProposal(available);
      })
      .catch(error => {
        if (!active) return;
        observation.finish('failure', error);
        setState({ offerId, loading: false, profile: null, error });
      });
    return () => {
      active = false;
      observation.finish('cancelled');
    };
  }, [teamId, config.offerId, retry]);
  return {
    ...state,
    loading: state.loading || state.offerId !== config.offerId,
    source: !holds(config, baseline.current) ? ('current' as const) : source,
    proposal: !disabled && state.offerId === config.offerId ? proposal : null,
    buyerMissing,
    apply: () => {
      if (proposal && proposal.offerId === latest.current.config.offerId)
        applyRef.current(proposal.values, proposal.source);
    },
    keep: () => {
      setProposal(null);
      setSource('current');
    },
    retry: () => setRetry(value => value + 1),
    reviewed: (profile: Profile, scope: 'offer' | 'workspace') => {
      if (scope === 'offer') setState(old => ({ ...old, profile }));
      setProposal(old => (scope === 'workspace' && old?.source === 'offer' ? old : null));
    },
    saved: (profile: NonNullable<Profile>, scope: 'offer' | 'workspace' = 'offer') => {
      if (scope === 'offer') setState(old => ({ ...old, profile }));
      setProposal(old => (scope === 'workspace' && old?.source === 'offer' ? old : null));
      baseline.current = profileValues(profile.config);
      setSource(scope);
    }
  };
}

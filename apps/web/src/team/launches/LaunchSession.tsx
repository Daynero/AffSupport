import {
  LaunchPendingResult,
  LaunchStoppedResult,
  launchResultPending,
  launchResultStopped
} from './LaunchPendingResult.js';
import { launchAction, launchMutation, launchObservedGeneration, launchVisible } from './analytics';
import { launchPublicationTimePassed } from './launchPublicationTiming';
import { launchDeleteLocked } from './launchPresentation.js';
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Check, ChevronDown, Copy, History as HistoryIcon, Trash2, X } from 'lucide-react';
import {
  launchInputsLocked,
  launchPreview,
  launchCarriedOverrides,
  launchKeptByDefault,
  launchManualEdits,
  launchRevisionImpact,
  launchValuesEqual,
  parseLaunchConfig,
  parseLaunchOverrides,
  type LaunchDetail,
  type LaunchDraft,
  type LaunchConfig,
  type LaunchSourceSnapshot,
  type LaunchCarriedOverrides,
  type LaunchManualEdits,
  type LaunchOverrides,
  type TeamAccountSummary
} from '@video-compressor/shared';
import { launchApi, teamApi, TeamApiError } from '../../api/team';
import type { LaunchDictionaryItem } from '../../api/launches';
import {
  Alert,
  Button,
  Card,
  Checkbox,
  ConfirmDialog,
  IconButton,
  Switch,
  Tabs
} from '../../components/ui/index';
import { useInsideSidePanel } from '../../components/ui/SidePanel';
import { ICON_SIZE, ICON_STROKE } from '../../components/icons';
import { useOptionalToasts } from '../../components/toast';
import { previewCatalogName as previewCatalogNameFor } from './catalogNamePreview';
import { useI18n, type TranslationKey } from '../../i18n';
import { teamErrorMessageFor } from '../errors';
import { buildTeamRoute, emptyTeamRouteQuery, parseTeamRoute } from '../routes';
import { BEFORE_NAVIGATION_EVENT, navigateTo } from '../../lib/navigation';
import { DeferredLaunchEditor } from './DeferredLaunchEditor';
import { LaunchResult } from './LaunchResult';
import { LaunchHistory, type LaunchHistoryRow } from './LaunchHistory';
import { LaunchChangeReview } from './LaunchChangeReview';
import { resolvedLaunchDefaults, useOfferDefaults } from './useOfferDefaults';
import { observeLaunchDefaults } from '../../analytics/launch-defaults';
import { LaunchDefaultsReview } from './LaunchDefaultsReview';
import { LaunchDefaultsActions, LaunchDefaultsProposal } from './LaunchDefaultsActions';
import { prepareOriginalVideo } from './originalVideo';
import { restitchSettingsError } from './recovery';
import { LaunchGenerationProgress } from './LaunchGenerationProgress';
import { useLaunchProgressScroll } from './useLaunchProgressScroll';
import {
  createCatalogReadinessWarmer,
  isLaunchCatalogReady,
  readLaunchPreparation,
  LaunchPreparationError
} from './preparation';
import { useLaunchDraft } from './useLaunchDraft';
import { usePreviewCopies } from './usePreviewCopies';
import {
  useDurationPreference,
  withRememberedDuration
} from '../product-catalog/useDurationPreference';
import { useRememberedCatalog } from '../product-catalog/useRememberedCatalog';
import { useDefaultRestitchMode, withNamedEnd, withSpaceEndKind } from './RestitchModeControl';
import { withRememberedCatalog } from '../product-catalog/catalogPreferences';
import { newLaunchDraft } from './launchDraftDefaults';
import { withSeedCreatives, type LaunchSeedCreatives } from './launchSeed';
import { mergeLaunchOverrides, useLaunchOverrides } from './useLaunchOverrides';
import { useLaunchGeneration } from './useLaunchGeneration';
import { useSpaceLaunchVariants } from './useSpaceLaunchVariants';
import { RefusalAlert } from '../pool/RefusalAlert';
import { useCatalogFeedSpace } from '../product-catalog/CatalogFeedAddress';
import { catalogComparable, withCatalogGenerationDefaults } from './catalogGenerationDefaults';
import { useLaunchCopy } from './useLaunchCopy';
import { useRestitchExecutor } from './useRestitchExecutor';
import { useAgentLock } from '../../agent-lock/AgentLockProvider';
import { useGenerateShortcut } from './useGenerateShortcut';
import { stoppedForSilence } from './computerWait';
import { useLaunchAutosave } from './useLaunchAutosave';
import { addPickedCreatives } from './launchCreatives';
import { useCreativeUploads } from './useCreativeUploads';
import type { CreativePickError } from './creativeDelivery';
import { creativeErrorText } from './creativeErrorText';
import { LAUNCH_FIELD_LABELS, launchDraftChanges, undoLaunchRestore } from './launchFieldLabels';
import { privateCacheActorEpoch } from '../private-cache-scope';
import { LaunchAssignmentControls } from './LaunchAssignmentControls';
import { applyProfileValues, profileValues } from './profileValues';
import { launchCreativesRefusal } from './launchCreativesRefusal';
import { useKnowledgeAnchor } from '../../knowledge/useKnowledgePlace';

export { preloadLaunchEditor } from './DeferredLaunchEditor';
// Opened from the board, but loaded with this chunk (see DeferredQuickCatalogs).
export { QuickCatalogs } from './QuickCatalogs';
// The same for the naming settings (096): a button's dialog, not the board's first file.
export { LaunchNameSettings } from './LaunchNameSettings';

/** Reads and rebases before a save gives up on a launch that keeps moving under it. */
const LAUNCH_REBASE_ATTEMPTS = 3;
function versionMoved(error: unknown) {
  return error instanceof TeamApiError && error.code === 'LAUNCH_VERSION_CONFLICT';
}
function newerVersion(left: string | null, right: string | null) {
  if (left === null || right === null) return left ?? right;
  try {
    return BigInt(left) >= BigInt(right) ? left : right;
  } catch {
    return left;
  }
}
/** Two note lists hold the same notes; an absent list is an empty one. */
function sameNotes(left: LaunchDraft['notes'], right: LaunchDraft['notes']): boolean {
  return launchValuesEqual(left ?? [], right ?? []);
}

/** Fields the editor draws in a row of their own, where a one-line note can sit. */
const LAUNCH_ROW_FIELDS = new Set([
  'agentRowId',
  'offerId',
  'buyerId',
  'originalUrl',
  'budgets',
  'campaignCount',
  'adsCount',
  'maxBudget',
  'minBudget',
  'age'
]);
export function LaunchSession({
  onNameTemplate,
  campaignTemplate,
  catalogTemplate,
  templateReadError,
  teamId,
  detail,
  initialSeed,
  defaults,
  accounts,
  offers,
  buyers,
  editable,
  manage,
  deletable,
  tab,
  revisionId,
  onTab,
  onRevision,
  historical,
  onChange,
  onClose,
  closeRequestRef,
  onDictionaries,
  refusedCode = null
}: {
  templateReadError?: unknown;
  campaignTemplate?: NonNullable<Awaited<ReturnType<typeof launchApi.nameTemplates>>>['campaign'];
  catalogTemplate?: NonNullable<Awaited<ReturnType<typeof launchApi.nameTemplates>>>['catalog'];
  onNameTemplate?: () => void;
  teamId: string;
  detail: LaunchDetail | null;
  /** A new launch opened with its creatives already chosen in Explorer. */
  initialSeed?: LaunchSeedCreatives | null;
  defaults: Awaited<ReturnType<typeof launchApi.defaults>>;
  accounts: TeamAccountSummary[];
  offers: LaunchDictionaryItem[];
  buyers: LaunchDictionaryItem[];
  editable: boolean;
  manage: boolean;
  deletable: boolean;
  tab: 'result' | 'settings';
  revisionId: string | null;
  /** `replace` corrects the address in place, for a tab that had nothing to show. */
  onTab: (tab: 'result' | 'settings', replace?: boolean) => void;
  onRevision: (id: string) => void;
  historical: boolean;
  onChange: (detail: LaunchDetail, tab?: 'result' | 'settings') => void;
  onClose: () => void;
  closeRequestRef: { current: (() => void) | null };
  onDictionaries: () => Promise<void>;
  /**
   * Why a batch did not start this launch, when it refused it (070, 9и). The card says
   * «Error»; the open launch says what failed, above the settings that fix it.
   */
  refusedCode?: string | null;
}) {
  const { t } = useI18n();
  const toasts = useOptionalToasts();
  /* Fields another person also changed while this editor held edits: the value on screen was
     kept and saved over theirs, and the field says so in one line until it changes again.
     The same person's other tab or earlier save is never mentioned (1.8.2, owner). */
  const [keptOverOthers, setKeptOverOthers] = useState<Record<string, unknown>>({});
  const draft = useLaunchDraft(detail, initialSeed, (clashes, latest, from, kept) => {
    if (!from) return;
    void Promise.resolve()
      .then(() => launchApi.draftOtherWriters(teamId, latest.id, from))
      .then(others => {
        if (!others || !inputAuthority.current.mounted) return;
        setKeptOverOthers(current => {
          const next = { ...current };
          for (const key of clashes) next[key] = (kept as Record<string, unknown>)[key];
          return next;
        });
      })
      .catch(() => undefined);
  });
  // A note belongs to the launch it was said about.
  useEffect(() => setKeptOverOthers({}), [detail?.id]);
  const keptFields = new Set(
    Object.keys(keptOverOthers).filter(key =>
      launchValuesEqual((draft.config as Record<string, unknown>)[key], keptOverOthers[key])
    )
  );
  // Fields the editor draws without a row of their own are named in one line under the form.
  const keptElsewhere = [...keptFields].filter(
    key => !LAUNCH_ROW_FIELDS.has(key) && LAUNCH_FIELD_LABELS[key]
  );
  const progressScroll = useLaunchProgressScroll();
  /*
   * 094: the window's own title is read by screen readers only, so the guide's pin stands by
   * the tabs, which are what a person sees as the window's head.
   */
  const knowledgeAnchor = useKnowledgeAnchor('launch-editor');
  const header = useRef<HTMLElement>(null);
  useEffect(() => {
    knowledgeAnchor(header.current?.querySelector<HTMLElement>('[role="tablist"]') ?? null);
    return () => knowledgeAnchor(null);
  }, [knowledgeAnchor]);
  const rememberedDuration = useDurationPreference(teamId);
  const rememberedCatalog = useRememberedCatalog(teamId);
  const latestProgressDetail = useRef(detail);
  latestProgressDetail.current = detail;
  const generationClick = useRef(false);
  const [previewCopies, setPreviewCopies] = usePreviewCopies(teamId, detail?.id);
  const rememberPreviewCopy = (field: string, value: string) => {
    const flowId = previewCopies?.flowId ?? detail?.generation?.requestKey;
    if (!flowId) return;
    setPreviewCopies(current =>
      current && current.flowId !== flowId
        ? current
        : { flowId, values: { ...current?.values, [field]: value } }
    );
  };
  const previewFlowId = previewCopies?.flowId ?? detail?.generation?.requestKey;
  const previewGeneration =
    detail?.generation?.requestKey === previewFlowId ? detail?.generation : null;
  const previewCatalogName = previewGeneration
    ? previewCatalogNameFor({
        pending: detail?.pendingCatalogName,
        template: catalogTemplate,
        creativeCount: draft.config.creatives?.length ?? 1,
        date: draft.config.launchDate,
        offer: draft.sources?.offer,
        buyer: draft.sources?.buyer
      })
    : null;
  const reportPreviewCopy = (
    field: 'catalog_name' | 'campaign_name',
    outcome: 'success' | 'failure'
  ) =>
    launchAction(
      {
        flowId: previewFlowId ?? undefined,
        launchId: detail?.id,
        generationId: previewGeneration?.id
      },
      'copy_field',
      outcome,
      undefined,
      field
    );
  const failedRestitch = useRef<string | null>(null);
  const observeFailedRestitch = useCallback((id: string | null) => {
    failedRestitch.current = id;
  }, []);
  const preflightAbort = useRef<AbortController | null>(null);
  useEffect(() => () => preflightAbort.current?.abort(), []);
  const [preflighting, setPreflighting] = useState(false);
  const [openingGenerationResult, setOpeningGenerationResult] = useState(false);
  const manual = useLaunchOverrides(detail);
  const { overrides, setOverrides } = manual;
  const [error, setError] = useState<string | null>(null);
  const [requestErrorCode, setRequestErrorCode] = useState<string | null>(null);
  const [requestFailure, setRequestFailure] = useState<{ text: string; cause: unknown } | null>(
    null
  );
  const feedSpace = useCatalogFeedSpace(teamId);
  // A non-retryable refusal: the server decided, nothing is running.
  const [requestErrorDefinitive, setRequestErrorDefinitive] = useState(false);
  const reportError = (failure: unknown) => {
    setRequestErrorDefinitive(failure instanceof TeamApiError && !failure.retryable);
    setRequestErrorCode(
      failure instanceof TeamApiError
        ? failure.code
        : failure instanceof Error
          ? failure.message
          : null
    );
    const text =
      failure instanceof TeamApiError &&
      failure.code === 'AGENT_REQUIRED' &&
      draft.config.method === 'catalog' &&
      draft.config.catalog?.catalogVideoProtocolVersion === 1
        ? // 057 T119: an R2 space's variations need Soty open here or background work.
          t(feedSpace ? 'launchesSpaceVariationsAgentRequired' : 'launchesCatalogExecutorRequired')
        : failure instanceof TeamApiError && failure.code === 'SOURCE_CHANGED'
          ? t('launchesSourceChanged')
          : teamErrorMessageFor(failure, t);
    setError(text);
    setRequestFailure({ text, cause: failure });
  };
  // `error` is also set in words alone: the last failure speaks only for its own.
  const requestCause = requestFailure?.text === error ? requestFailure.cause : undefined;
  const [catalogImagesUnavailable, setCatalogImagesUnavailable] = useState(false);
  // 077: a launch that re-stitches needs a computer to do it. Asked before the start, so
  // the answer is a locked button with its reason, not a batch nobody prepares.
  const agentLock = useAgentLock();
  const restitchNobody =
    useRestitchExecutor(
      teamId,
      draft.config.method === 'catalog' &&
        Boolean(draft.config.catalog?.restitchEnabled) &&
        !historical
    ) === 'none';
  const [working, setWorking] = useState(false);
  const [autosaving, setAutosaving] = useState(false);
  const preparationStatusId = useId();
  const autosaveError = useRef<string | null>(null);
  const ownSavedId = useRef<string | null>(detail?.id ?? null);
  const [pendingExit, setPendingExit] = useState<(() => void) | null>(null);
  /** Where the last navigation held back for a save leads. */
  const exitTo = useRef<{ path: string; replace?: boolean; animate?: boolean } | null>(null);
  /** Leaves the way that was pressed last: to another address, or by closing. */
  const followExit = useRef(() => {});
  followExit.current = () => {
    const to = exitTo.current;
    exitTo.current = null;
    if (to) navigateTo(to.path, to.replace, to.animate);
    else onClose();
  };
  const exitAction = useRef<(leave: () => void) => void>(() => {});
  const exitInFlight = useRef(false);
  /** The last save on the way out failed: the next close leaves anyway. */
  const exitFailed = useRef(false);
  /** The same, on screen: what is unsaved is named, with the two ways on from it. */
  const [exitHeld, setExitHeld] = useState(false);
  /** Leaving without the unsaved edits was chosen, so nothing stands in the way of it. */
  const leavingUnsaved = useRef(false);
  const workingRef = useRef(false);
  const [dictionaryBusy, setDictionaryBusy] = useState(false);
  const dictionaryRequests = useRef(0);
  const [submitted, setSubmitted] = useState(false);
  const [submitAttempt, setSubmitAttempt] = useState(0);
  const [history, setHistory] = useState<LaunchHistoryRow[]>([]);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [restoreTarget, setRestoreTarget] = useState<{
    id: string;
    /** The version's number; a kept draft has none. */
    revisionNo: number | null;
    config: LaunchDraft;
  } | null>(null);
  const [retention, setRetention] = useState<{
    hasCatalog: boolean;
    hasRestitch: boolean;
    suppressed: boolean;
  } | null>(null);
  const [suppress, setSuppress] = useState(false);
  const [defaultsFeedback, setDefaultsFeedback] = useState<string | null>(null);
  /* A failed profile save is said beside its buttons: the launch-wide alert sits at the top of
     the form, and is hidden while a generation carries its own error (1.8.2, owner). */
  const [defaultsError, setDefaultsError] = useState<string | null>(null);
  useEffect(() => setDefaultsFeedback(null), [draft.config]);
  // A new edit after a failed save on the way out is saved again before the dialog goes.
  useEffect(() => {
    exitFailed.current = false;
    leavingUnsaved.current = false;
    setExitHeld(false);
  }, [draft.config, manual.overrides]);
  const defaultsObservation = useRef<ReturnType<typeof observeLaunchDefaults> | null>(null);
  useEffect(() => () => defaultsObservation.current?.finish('cancelled'), []);
  const [defaultsVersion, setDefaultsVersion] = useState(defaults?.version ?? null);
  /* The general profile as last saved here, so the form can say it matches it. */
  const [generalProfile, setGeneralProfile] = useState(defaults);
  const ownEnd = useDefaultRestitchMode(teamId);
  // A new launch still waiting to learn the person's own end.
  const [endPending, setEndPending] = useState(false);
  useEffect(() => setGeneralProfile(defaults), [defaults]);
  const [defaultsConflict, setDefaultsConflict] = useState<{ offerId?: string } | null>(null);
  const [defaultsReview, setDefaultsReview] = useState<{
    current: Awaited<ReturnType<typeof launchApi.defaults>>;
    offerId?: string;
  } | null>(null);
  const copying = useLaunchCopy(teamId, next => {
    ownSavedId.current = next.id;
    onChange(next, 'settings');
  });
  const saveIntent = useRef<Parameters<typeof launchApi.save>[0] | null>(null);
  // An uncertain defaults save keeps its request for an identical retry, but it
  // is a profile write, not a Launch mutation: it must never lock the Launch
  // inputs, and a later save of another offer or other values is a new request.
  const defaultsIntent = useRef<Parameters<typeof launchApi.setDefaults> | null>(null);
  const defaultsRunning = useRef<'offer' | 'workspace' | null>(null);
  const overridesIntent = useRef<Parameters<typeof launchApi.overrides> | null>(null);
  const overridesRetry = useRef<() => Promise<void>>(async () => {});
  const overridesRetryAttempt = useRef(0);
  const archiveIntent = useRef<Parameters<typeof launchApi.archive> | null>(null);
  const workingCopyIntent = useRef<Parameters<typeof launchApi.saveWorkingCopy>[0] | null>(null);
  type GenerationRequest = {
    detail: LaunchDetail | null;
    config: LaunchConfig;
    sources: LaunchSourceSnapshot;
    version: string | null;
    key: string;
    impact: ReturnType<typeof launchRevisionImpact> | null;
    /** Result edits made by hand, which this generation would otherwise leave behind. */
    edits: LaunchManualEdits | null;
  };
  const [originalVideoReview, setOriginalVideoReview] = useState(false);
  const [originalVideoPreparing, setOriginalVideoPreparing] = useState(false);
  const originalVideoAbort = useRef<AbortController | null>(null);
  useEffect(() => () => originalVideoAbort.current?.abort(), []);
  const [changeReview, setChangeReview] = useState<GenerationRequest | null>(null);
  const ownedKey = useRef<string | null>(null);
  const pendingGeneration = useRef<string | null>(null);
  const approvedOutputs = useRef<LaunchOverrides | null>(null);
  /** What the person kept in the last «Update launch», for the repeats of that same press. */
  const approvedCarry = useRef<{
    overrides: LaunchOverrides;
    carry?: LaunchCarriedOverrides;
  } | null>(null);
  const approvedConfig = useRef<{ config: LaunchConfig; sources: LaunchSourceSnapshot } | null>(
    null
  );
  const currentConfig = parseLaunchConfig(draft.config);
  const currentSignature = {
    config: currentConfig.ok ? currentConfig.value : draft.config,
    sources: draft.sources
  };
  const unchangedApproval =
    approvedOutputs.current !== null &&
    approvedConfig.current !== null &&
    launchValuesEqual(approvedOutputs.current, overrides) &&
    launchValuesEqual(approvedConfig.current, currentSignature);
  const generated = (next: LaunchDetail) => {
    const own = next.generation?.requestKey === ownedKey.current;
    if (own && launchValuesEqual(approvedOutputs.current, overrides)) {
      manual.acknowledge({});
      setOverrides({});
    }
    // Untouched since Generate: take the saved draft as the editor's value too, so a
    // fuller server spelling of the same settings is not autosaved back as an edit.
    if (own && launchValuesEqual(approvedConfig.current, currentSignature))
      draft.adopt(next.draft, next.expectedSourceSnapshot, next.version);
    pendingGeneration.current = null;
    ownedKey.current = null;
    approvedOutputs.current = null;
    approvedConfig.current = null;
    approvedCarry.current = null;
    onChange(next, 'result');
  };
  const generation = useLaunchGeneration(
    teamId,
    next => {
      const g = next.generation;
      const acceptedFlow = g?.requestKey;
      if (acceptedFlow)
        setPreviewCopies(current =>
          current?.flowId === acceptedFlow ? current : { flowId: acceptedFlow, values: {} }
        );
      if (g && !['succeeded', 'canceled'].includes(g.state)) {
        ownedKey.current ??= g.requestKey ?? null;
        if (g.requestKey === ownedKey.current) pendingGeneration.current = g.id;
      }
      if (g?.state === 'succeeded') generated(next);
      else {
        if (!draft.dirty || launchValuesEqual(approvedConfig.current, currentSignature))
          draft.acknowledge(next.draft, next.expectedSourceSnapshot, next.version);
        if (g?.state === 'canceled') {
          pendingGeneration.current = null;
          ownedKey.current = null;
          approvedOutputs.current = null;
          approvedConfig.current = null;
        }
        onChange(next, 'result');
      }
    },
    receipt => {
      draft.acknowledge(receipt.config, receipt.sources, receipt.version);
      if (!detail) {
        onChange(
          {
            id: receipt.id,
            version: receipt.version,
            draft: receipt.config,
            expectedSourceSnapshot: receipt.sources,
            assigneeId: null,
            workStatus: 'todo',
            activeRevision: null,
            generation: null
          },
          'result'
        );
      } else if (detail.id === receipt.id) {
        if (manual.revision?.id === detail.activeRevision?.id) manual.advanceBase(receipt.version);
        onChange(
          {
            ...detail,
            version: receipt.version,
            draft: receipt.config,
            expectedSourceSnapshot: receipt.sources
          },
          'result'
        );
      }
    }
  );
  const observeProgress = useRef(generation.observe);
  observeProgress.current = generation.observe;
  useEffect(() => {
    if (detail && observeProgress.current?.(detail)) {
      setError(null);
      setRequestErrorCode(null);
      setRequestErrorDefinitive(false);
    }
  }, [detail]);
  const sessionBusy =
    pendingExit !== null ||
    preflighting ||
    generation.busy ||
    copying.busy ||
    copying.hasUnresolvedRequest ||
    working ||
    generation.hasUnresolvedRequest ||
    saveIntent.current !== null ||
    overridesIntent.current !== null ||
    archiveIntent.current !== null ||
    workingCopyIntent.current !== null ||
    restoreTarget !== null ||
    changeReview !== null;
  const inputLocked =
    sessionBusy ||
    launchInputsLocked(detail?.generation?.state ?? null, detail?.generation?.errorCode);
  const locked = inputLocked || autosaving;
  const formShown = useRef(true);
  /* The session, not the settings form, carries an upload: the form closes with its tab and
     locks with every save, and the files still have to reach this launch. When the session goes
     too, `creativeDelivery` brings them there. */
  const sayUploadError = (failure: CreativePickError) => {
    // Beside the drop zone when the form is there and stays, said aloud when it does not.
    if (formShown.current && pendingExit === null && !exitInFlight.current) return;
    toasts?.push({
      tone: 'error',
      text: t('launchCreativeUploadFailed', { reason: creativeErrorText(failure, t) })
    });
  };
  const creativeUploads = useCreativeUploads({
    teamId,
    scope: `${privateCacheActorEpoch()}:${teamId}`,
    launch: {
      get launchId() {
        return detail?.id ?? ownSavedId.current;
      },
      config: draft.config,
      sources: draft.sources,
      receives: editable && !historical
    },
    ready: editable && !historical && !inputLocked,
    onArrived: picked => {
      const { patch, refusal } = addPickedCreatives(draft.config, picked);
      if (patch)
        draft.setConfig(old => ({ ...old, ...(addPickedCreatives(old, picked).patch ?? {}) }));
      if (refusal) sayUploadError({ kind: refusal });
      return refusal;
    },
    onFailed: cause => sayUploadError({ kind: 'upload', cause })
  });
  const uploading = creativeUploads.transferring;
  // A reload ends an upload for good, so the page asks before it unloads.
  const uploadUnsettled = uploading || creativeUploads.held;
  useEffect(() => {
    if (!uploadUnsettled) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [uploadUnsettled]);
  // Deleting waits for the same things as editing, except a cancelled launch that is only
  // removing its leftovers: it can be deleted, its inputs stay closed.
  const deleteLocked =
    sessionBusy || autosaving || launchDeleteLocked(detail?.generation?.state ?? null);
  const offerDefaults = useOfferDefaults({
    teamId,
    config: draft.config,
    workspace: defaults,
    existing: detail !== null,
    shape: values =>
      withRememberedCatalog(
        withRememberedDuration(values, rememberedDuration.read()),
        rememberedCatalog.read()
      ),
    disabled: !editable || inputLocked || historical || Boolean(defaultsConflict),
    buyers,
    onApply: next => draft.setConfig(next)
  });
  const generationLocked =
    preflighting ||
    launchInputsLocked(detail?.generation?.state ?? null, detail?.generation?.errorCode) ||
    generation.busy ||
    generation.hasUnresolvedRequest;
  // A launch being generated refuses the save on the way out, so what it holds does not go with
  // it: the closed window leaves it to `creativeDelivery`, which adds it once that is over.
  const heldForExit = creativeUploads.held && !generationLocked;
  const inputAuthority = useRef({ locked, editable, mounted: true, generationLocked });
  inputAuthority.current.locked = inputLocked;
  inputAuthority.current.editable = editable;
  inputAuthority.current.generationLocked = generationLocked;
  useEffect(() => {
    inputAuthority.current.mounted = true;
    return () => {
      inputAuthority.current.mounted = false;
    };
  }, []);
  useEffect(() => {
    const g = detail?.generation;
    if (!g) return;
    if (g.state === 'succeeded' && pendingGeneration.current === g.id) {
      generated(detail);
    } else if (g.state === 'canceled') pendingGeneration.current = null;
  }, [detail, draft.acknowledge, onChange]);
  const active = manual.revision;
  const displayedRevision = historical ? (detail?.activeRevision ?? null) : active;
  const displayedOverrides = historical ? (detail?.activeRevision?.overrides ?? {}) : overrides;
  const overridesDirty = manual.dirty;
  useEffect(() => {
    if (!detail || !active || !overridesDirty || manual.baseVersion === detail.version) return;
    const merged = mergeLaunchOverrides(
      active.overrides,
      overrides,
      detail.activeRevision?.overrides ?? {}
    );
    manual.replace(detail);
    manual.setOverrides(merged);
  }, [
    detail,
    active,
    overridesDirty,
    overrides,
    manual.baseVersion,
    manual.replace,
    manual.setOverrides
  ]);
  const observed = useRef(new Set<string>());
  useEffect(() => {
    if (!detail?.generation) return;
    const g = detail.generation;
    const key = `${g.id}:${g.stage}:${g.state}`;
    if (observed.current.has(key)) return;
    observed.current.add(key);
    launchObservedGeneration({ launchId: detail.id, generationId: g.id }, g);
  }, [detail?.id, detail?.generation]);
  useEffect(() => {
    if (tab !== 'result' || !displayedRevision) return;
    const key = `visible:${displayedRevision.id}`;
    if (observed.current.has(key)) return;
    observed.current.add(key);
    launchVisible({
      launchId: detail?.id,
      revisionId: displayedRevision.id,
      generationId:
        displayedRevision.kind === 'generated'
          ? (displayedRevision.generationId ?? undefined)
          : undefined
    });
  }, [tab, displayedRevision, detail?.id]);
  const initial = useRef(false);
  const sourceRequest = useRef(0);
  const sourceChoice = useRef({ offers: 0, buyers: 0 });
  const [sourcesPending, setSourcesPending] = useState(false);
  const selectedAccount = accounts.find(account =>
    account.agents.some(agent => agent.id === draft.config.agentRowId)
  );
  const selectedAgent = selectedAccount?.agents.find(agent => agent.id === draft.config.agentRowId);
  const sourceChanged =
    draft.sources !== null &&
    (selectedAccount?.id !== draft.sources.accountId ||
      selectedAccount.name !== draft.sources.social ||
      selectedAgent?.agentId !== draft.sources.agentId ||
      buyers.find(buyer => buyer.id === draft.config.buyerId)?.value !== draft.sources.buyer ||
      offers.find(offer => offer.id === draft.config.offerId)?.value !== draft.sources.offer);
  useEffect(() => {
    if (initial.current) return;
    initial.current = true;
    // A space with no saved defaults profile still starts from what the user chose last for the
    // stitch duration (1.8.2): `defaults` is null there, and the form used to keep the built-in 30-40.
    // The product count and «later» time likewise (1.8.2): what this person used last, over
    // the space's defaults.
    const remembered = rememberedDuration.read();
    const rememberedValues = rememberedCatalog.read();
    if (
      !detail &&
      (defaults || remembered || rememberedValues.count || rememberedValues.publication)
    ) {
      const blank = withRememberedCatalog(
        withRememberedDuration(
          defaults
            ? applyProfileValues(newLaunchDraft(), resolvedLaunchDefaults(defaults))
            : newLaunchDraft(),
          remembered
        ),
        rememberedValues
      );
      if (blank.buyerId && !buyers.some(buyer => buyer.id === blank.buyerId)) {
        delete blank.buyerId;
        setError(t('launchesDefaultBuyerMissing'));
      }
      // The workspace defaults are the blank form; a creative chosen before the editor
      // opened is the first edit, so autosave keeps it even if nothing else is touched.
      draft.acknowledge(blank);
      draft.setConfig(withSeedCreatives(blank, initialSeed?.materials, initialSeed?.kind));
      // FR-003: a default-on re-stitch starts on the space's own end kind. The read is async, so it
      // lands as a second step, only while the person has not touched the re-stitch meanwhile.
      setEndPending(true);
      void withSpaceEndKind(teamId, blank).then(withTail => {
        setEndPending(false);
        if (withTail === blank) return;
        // Saved meanwhile: then the end is an edit of what was saved.
        if (!ownSavedId.current) draft.acknowledge(withTail);
        draft.setConfig(current =>
          current.catalog?.restitchEnabled && !current.catalog.restitchTail
            ? { ...current, catalog: { ...current.catalog, restitchTail: 'video' as const } }
            : current
        );
      });
    }
  }, [detail, defaults, draft, buyers, t, initialSeed, teamId]);
  useEffect(() => {
    if (!overridesDirty) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [overridesDirty]);
  useEffect(() => {
    const before = (event: Event) => {
      if (!(event instanceof CustomEvent) || typeof event.detail?.path !== 'string') return;
      const route = parseTeamRoute(event.detail.path);
      if (
        route?.kind === 'space' &&
        route.spaceId === teamId &&
        route.section === 'launches' &&
        (route.query.launchId === (detail?.id ?? 'new') ||
          route.query.launchId === ownSavedId.current) &&
        (route.query.revisionId ?? null) === revisionId
      )
        return;
      // Another space, another tab or any page outside the space leaves this launch the
      // same way: what is unsaved is saved first, then the navigation goes on. Only
      // another revision of this same launch still asks.
      const leavingSection =
        route?.kind !== 'space' ||
        route.spaceId !== teamId ||
        route.section !== 'launches' ||
        route.query.launchId !== (detail?.id ?? 'new');
      // A copy whose answer was lost holds nobody: made after all, it is in the list.
      if (leavingSection && copying.busy) {
        event.preventDefault();
        return;
      }
      if (leavingSection && leavingUnsaved.current) return;
      if (
        leavingSection &&
        (draft.isDirty() || manual.isDirty() || autosaving || exitInFlight.current || heldForExit)
      ) {
        event.preventDefault();
        // Pressed again while the edits are being saved: it is the last press that is followed.
        // A new launch taking its own address as it is saved is not a press.
        if (!(exitInFlight.current && !detail && event.detail.replace))
          exitTo.current = event.detail;
        if (!exitInFlight.current) setPendingExit(() => () => followExit.current());
        return;
      }
      if ((draft.isDirty() || manual.isDirty()) && !window.confirm(t('launchesUnsaved')))
        event.preventDefault();
    };
    window.addEventListener(BEFORE_NAVIGATION_EVENT, before);
    return () => window.removeEventListener(BEFORE_NAVIGATION_EVENT, before);
  }, [draft, manual, teamId, detail?.id, revisionId, t, autosaving, heldForExit, copying.busy]);
  // The selection key whose sources this session last resolved. When unchanged ids lose
  // their sources (a re-read of a never-generated draft, which the server holds without a
  // snapshot), they are looked up once more; a refusal or an empty answer clears the key,
  // so nothing loops on a selection that cannot resolve.
  const resolvedSourceIds = useRef<string | null>(null);
  const refreshSources = useCallback(
    async (live = false) => {
      const seq = ++sourceRequest.current;
      const key = [
        draft.config.agentRowId,
        draft.config.offerId,
        draft.config.buyerId,
        draft.config.materialId,
        draft.config.method,
        draft.config.catalog?.restitchEnabled,
        draft.config.creativeKind,
        (draft.config.creatives ?? []).map(creative => creative.materialId).join(',')
      ].join('|');
      setSourcesPending(true);
      try {
        const sources = await (live
          ? launchApi.refreshSources(teamId, draft.config)
          : launchApi.selection(teamId, draft.config));
        if (
          seq === sourceRequest.current &&
          inputAuthority.current.mounted &&
          !inputAuthority.current.locked &&
          inputAuthority.current.editable
        ) {
          resolvedSourceIds.current = sources ? key : null;
          draft.resolveSources(sources);
        } else if (seq === sourceRequest.current && inputAuthority.current.mounted)
          lastIds.current = null;
        return seq === sourceRequest.current ? sources : null;
      } catch (e) {
        if (
          seq === sourceRequest.current &&
          inputAuthority.current.mounted &&
          !inputAuthority.current.locked
        ) {
          resolvedSourceIds.current = null;
          draft.setSources(null);
          reportError(e);
        }
        return null;
      } finally {
        if (seq === sourceRequest.current && inputAuthority.current.mounted)
          setSourcesPending(false);
      }
    },
    [teamId, draft.config, draft.resolveSources, t]
  );
  const sourceRefreshAfterRefusal = useRef(false);
  // A SOURCE_CHANGED refusal means something the snapshot froze moved in the background
  // (catalog pools, restitch or video settings): nothing the member did or has to read
  // about. The sources are refreshed and the same Generate goes again once, unasked; only
  // a second refusal in a row is shown (next QA 2026-11-17: "press Generate again").
  const silentRegenerations = useRef(0);
  const regenerateAfterRefresh = useRef(false);
  const [regenerateTick, setRegenerateTick] = useState(0);
  useEffect(() => {
    if (!sourceRefreshAfterRefusal.current || inputLocked || !editable) return;
    sourceRefreshAfterRefusal.current = false;
    void refreshSources(true).then(sources => {
      if (!inputAuthority.current.mounted) return;
      if (regenerateAfterRefresh.current) {
        regenerateAfterRefresh.current = false;
        if (sources) {
          setRegenerateTick(tick => tick + 1);
          return;
        }
      }
      setError(t('launchesSourcesRefreshed'));
    });
  }, [inputLocked, editable, refreshSources, t]);
  const sourceIds = [
    draft.config.agentRowId,
    draft.config.offerId,
    draft.config.buyerId,
    draft.config.materialId,
    draft.config.method,
    draft.config.catalog?.restitchEnabled,
    // 062: every creative is a source; adding or removing one re-reads them.
    draft.config.creativeKind,
    (draft.config.creatives ?? []).map(creative => creative.materialId).join(',')
  ].join('|');
  const lastIds = useRef<string | null>(draft.sources ? sourceIds : null);
  const catalogReadiness = useMemo(
    () => createCatalogReadinessWarmer(() => isLaunchCatalogReady(teamApi, teamId)),
    [teamId]
  );
  const warmsCatalog =
    editable && !historical && tab === 'settings' && draft.config.method === 'catalog';
  const warmCatalog = () => {
    if (warmsCatalog && !inputLocked) catalogReadiness.warm();
  };
  // Asked while the form is filled in, and again when its sources change.
  useEffect(warmCatalog, [catalogReadiness, warmsCatalog, inputLocked, sourceIds]);
  const generateSlot = useGenerateShortcut<HTMLSpanElement>();
  useEffect(() => {
    if (!editable || locked) return;
    const idsChanged = sourceIds !== lastIds.current;
    // Unchanged ids normally mean the sources are already resolved. If sources this
    // session resolved for exactly these ids were wiped since, look them up again rather
    // than leave Generate to refuse a draft that only lacks what the editor can look up.
    const lostResolved =
      !idsChanged &&
      draft.sources === null &&
      !sourcesPending &&
      resolvedSourceIds.current === sourceIds;
    if (!idsChanged && !lostResolved) return;
    lastIds.current = sourceIds;
    resolvedSourceIds.current = null;
    if (idsChanged) {
      sourceRequest.current++;
      setSourcesPending(false);
      draft.setSources(null);
    }
    if (
      ![
        draft.config.agentRowId,
        draft.config.offerId,
        draft.config.buyerId,
        draft.config.materialId
      ].every(Boolean)
    )
      return;
    void refreshSources();
  }, [sourceIds, refreshSources, draft.sources, draft.config, editable, locked, sourcesPending]);
  const run = async (action: () => Promise<void>) => {
    if (workingRef.current) return;
    workingRef.current = true;
    setWorking(true);
    inputAuthority.current.locked = true;
    setError(null);
    setRequestErrorCode(null);
    setRequestErrorDefinitive(false);
    try {
      await action();
    } catch (e) {
      // Only a proven rejection releases the frozen mutation. A transport/invalid
      // response may have committed and must replay the same key and payload.
      if (
        e instanceof TeamApiError &&
        [
          'LAUNCH_VERSION_CONFLICT',
          'FORBIDDEN',
          'PERMISSION_DENIED',
          'NOT_FOUND',
          'INVALID_INPUT',
          'SOURCE_CHANGED',
          'LAUNCH_SUB_INVALID'
        ].includes(e.code)
      ) {
        if (
          defaultsRunning.current &&
          defaultsIntent.current &&
          e.code === 'LAUNCH_VERSION_CONFLICT'
        )
          setDefaultsConflict({ offerId: defaultsIntent.current[4] });
        saveIntent.current = null;
        defaultsIntent.current = null;
        overridesIntent.current = null;
        archiveIntent.current = null;
        workingCopyIntent.current = null;
      }
      if (inputAuthority.current.mounted) reportError(e);
    } finally {
      workingRef.current = false;
      defaultsRunning.current = null;
      if (inputAuthority.current.mounted) setWorking(false);
    }
  };
  const reload = async (id: string) => {
    const next = await launchApi.detail(teamId, id);
    if (inputAuthority.current.mounted) onChange(next);
  };
  // 057 T119: an R2 Launch's variations are handed to this computer's Soty while it is open.
  const sotyAway = useSpaceLaunchVariants({
    teamId,
    generation: detail?.generation,
    onMade: () => {
      if (detail) void reload(detail.id).catch(() => undefined);
    },
    onStopped: code => reportError(new Error(code))
  });
  const refreshProgress = async (signal: AbortSignal) => {
    const requested = latestProgressDetail.current;
    if (!requested) return;
    let next: LaunchDetail;
    try {
      next = await launchApi.detail(teamId, requested.id, null, signal);
    } catch (error) {
      if (
        !signal.aborted &&
        inputAuthority.current.mounted &&
        latestProgressDetail.current?.id === requested.id &&
        error instanceof TeamApiError &&
        ['PERMISSION_DENIED', 'SPACE_BLOCKED', 'NOT_FOUND', 'INVALID_RESPONSE'].includes(error.code)
      )
        onClose();
      throw error;
    }
    const current = latestProgressDetail.current;
    if (
      signal.aborted ||
      !inputAuthority.current.mounted ||
      current?.id !== requested.id ||
      current.generation?.id !== requested.generation?.id ||
      BigInt(next.version) < BigInt(current.version)
    )
      return;
    if (
      next.generation?.id === current.generation?.id &&
      next.generation &&
      current.generation &&
      BigInt(next.generation.stateVersion) < BigInt(current.generation.stateVersion)
    )
      return;
    // A later read that shows the same run moving on or finished settles an error left by
    // an earlier attempt: «Помилка — перевірте стан» used to stay until a reload after the
    // run had succeeded (1.4.3 QA).
    const settled =
      next.generation &&
      current.generation &&
      next.generation.id === current.generation.id &&
      (next.generation.state === 'succeeded' ||
        (['accepted', 'running', 'waiting_dependency'].includes(next.generation.state) &&
          BigInt(next.generation.stateVersion) > BigInt(current.generation.stateVersion)));
    if (generation.observe?.(next) || settled) setError(null);
    setRequestErrorCode(null);
    setRequestErrorDefinitive(false);
    onChange(next);
  };
  overridesRetry.current = async () => {
    const intended = overridesIntent.current;
    if (!intended) return;
    try {
      await launchMutation(
        { flowId: intended[4], launchId: intended[1], revisionId: intended[2] },
        'save_overrides',
        () => launchApi.overrides(...intended)
      );
    } catch (retryError) {
      if (!(retryError instanceof TeamApiError) || retryError.code !== 'LAUNCH_VERSION_CONFLICT')
        throw retryError;
      const latest = await launchApi.detail(teamId, intended[1]);
      if (!inputAuthority.current.mounted) return;
      const merged = mergeLaunchOverrides(
        manual.revision?.overrides ?? {},
        manual.overrides,
        latest.activeRevision?.overrides ?? {}
      );
      overridesIntent.current = null;
      overridesRetryAttempt.current = 0;
      manual.replace(latest);
      manual.setOverrides(merged);
      onChange(latest);
      return;
    }
    overridesIntent.current = null;
    overridesRetryAttempt.current = 0;
    const next = await launchApi.detail(teamId, intended[1]);
    if (!inputAuthority.current.mounted) return;
    manual.acknowledge();
    onChange(next);
  };
  useEffect(() => {
    if (working || !overridesIntent.current) return;
    const delay = Math.min(30_000, 800 * 2 ** Math.min(overridesRetryAttempt.current, 5));
    const timer = window.setTimeout(() => {
      overridesRetryAttempt.current += 1;
      void run(() => overridesRetry.current());
    }, delay);
    return () => window.clearTimeout(timer);
  }, [working]);
  const save = async () => {
    if (!saveIntent.current)
      saveIntent.current = {
        teamId,
        id: detail?.id ?? null,
        version: draft.baseVersion,
        requestKey: crypto.randomUUID(),
        config: draft.config,
        sources: draft.sources
      };
    const intended = saveIntent.current;
    const result = await launchMutation(
      { flowId: intended.requestKey, launchId: intended.id ?? undefined },
      'save_draft',
      () => launchApi.save(intended)
    );
    saveIntent.current = null;
    // Leaving may follow before the page shows the saved launch; it is this one all the same.
    ownSavedId.current = result.id;
    draft.acknowledge(intended.config, intended.sources, result.version);
    await reload(result.id);
  };
  useLaunchAutosave({
    enabled: editable && !historical && !inputLocked && !manual.dirty && !sourcesPending,
    dirty: draft.dirty,
    teamId,
    id: detail?.id ?? null,
    version: draft.baseVersion,
    config: draft.config,
    sources: draft.sources,
    // A launch that moved on since the last save (an RK assignment, another tab, this
    // person's own earlier save) is read and the edits are rebased onto it and saved again:
    // a version conflict is never handed to the person (1.8.2, owner, a copied launch).
    save: async request => {
      let current = request;
      for (let attempt = 0; ; attempt++) {
        const correlation = { flowId: current.requestKey, launchId: current.id ?? undefined };
        const sent = current;
        try {
          const result = await launchMutation(correlation, 'save_draft', async () => {
            const saved = await launchApi.save(sent);
            correlation.launchId = saved.id;
            return saved;
          });
          return { ...result, config: sent.config, sources: sent.sources };
        } catch (error) {
          const latest = await latestAfterMove(error, attempt, sent.id);
          const rebased = draft.rebase(latest);
          current = {
            ...sent,
            version: latest.version,
            requestKey: crypto.randomUUID(),
            config: rebased.config,
            sources: rebased.sources
          };
        }
      }
    },
    onSaving: setAutosaving,
    onSaved: (request, result) => {
      const previousError = autosaveError.current;
      if (previousError) setError(current => (current === previousError ? null : current));
      autosaveError.current = null;
      setExitHeld(false);
      ownSavedId.current = result.id;
      // A save rebased onto a newer launch sent the merged settings, not the first request's.
      const config = result.config ?? request.config;
      const sources = result.config ? (result.sources ?? null) : request.sources;
      draft.acknowledge(config, sources, result.version);
      manual.advanceBase(result.version);
      onChange({
        ...(detail ?? {
          assigneeId: null,
          workStatus: 'todo',
          activeRevision: null,
          generation: null
        }),
        id: result.id,
        version: result.version,
        draft: config,
        expectedSourceSnapshot: sources
      });
    },
    onError: error => {
      const message = teamErrorMessageFor(error, t);
      autosaveError.current = message;
      setError(message);
    },
    canRecoverOnEdit: error =>
      error instanceof TeamApiError &&
      [
        'INVALID_INPUT',
        'LAUNCH_URL_INVALID',
        'LAUNCH_BUDGET_INVALID',
        'LAUNCH_SUB_INVALID'
      ].includes(error.code),
    retryable: error => (error instanceof TeamApiError ? error.retryable : true)
  });
  const copy = async () => {
    if (!detail) return;
    await copying.copy({
      id: detail.id,
      version: detail.version,
      revisionId: historical ? detail.activeRevision?.id : active?.id
    });
  };
  /**
   * A refusal names its fields, never a bare «Перевірте значення»: the editor marks the
   * same keys once submitted, and the message says which ones to look at.
   */
  const invalidFieldsMessage = (errors: Record<string, string>) => {
    const creatives = launchCreativesRefusal(errors.creatives, draft.config);
    if (creatives) return t(creatives.key, creatives.values);
    const labels = [
      ...new Set(
        Object.keys(errors)
          .map(key => LAUNCH_FIELD_LABELS[key])
          .filter((label): label is TranslationKey => Boolean(label))
          .map(label => t(label))
      )
    ];
    return labels.length
      ? t('launchesInvalidFields', { fields: labels.join(', ') })
      : t('launchesInvalid');
  };
  /** The refusal of the fields as the draft stands now, or null when they pass. */
  const previewOf = (
    value: Extract<ReturnType<typeof parseLaunchConfig>, { ok: true }>['value'],
    sources: NonNullable<typeof draft.sources>
  ) => {
    const waitForCatalog =
      value.method === 'catalog' &&
      campaignTemplate?.some(block => block.kind === 'field' && block.field === 'catalogName');
    return launchPreview(
      value,
      sources,
      undefined,
      campaignTemplate && !waitForCatalog
        ? { blocks: campaignTemplate, maxLength: 2000 }
        : undefined
    );
  };
  const fieldsRefusalFor = (config: LaunchDraft, sources: typeof draft.sources) => {
    const parsed = parseLaunchConfig(config);
    if (!parsed.ok) return invalidFieldsMessage(parsed.errors);
    if (!sources) return null;
    const preview = previewOf(parsed.value, sources);
    return preview.ok ? null : invalidFieldsMessage(preview.errors);
  };
  /* «Перевірте поля: РК, Баєр, URL» is said once at the press, then follows the draft: it
     names what is still wrong and goes away when the fields pass, as the captions under them
     do (1.8.2 click test — it stayed after every field was filled). */
  const fieldsRefusal = useRef<string | null>(null);
  const showFieldsRefusal = (message: string) => {
    fieldsRefusal.current = message;
    setError(message);
  };
  useEffect(() => {
    const shown = fieldsRefusal.current;
    if (!shown) return;
    const next = fieldsRefusalFor(draft.config, draft.sources);
    fieldsRefusal.current = next;
    setError(current => (current === shown ? next : current));
  }, [draft.config, draft.sources]);
  const generate = async (silent = false) => {
    if (generationClick.current || generation.busy || offerDefaults.loading || endPending) return;
    if (!silent) silentRegenerations.current = 1;
    generationClick.current = true;
    const preflight = new AbortController();
    preflightAbort.current = preflight;
    progressScroll.reveal();
    setError(null);
    setRequestErrorCode(null);
    setRequestErrorDefinitive(false);
    setPreflighting(true);
    try {
      await generateRequested(preflight.signal, silent);
    } catch (failure) {
      if (inputAuthority.current.mounted) {
        generation.blocked(failure instanceof TeamApiError ? failure.code : 'UNKNOWN');
        reportError(failure);
      }
    } finally {
      if (preflightAbort.current === preflight) preflightAbort.current = null;
      generationClick.current = false;
      if (inputAuthority.current.mounted) setPreflighting(false);
    }
  };
  const generateRequested = async (signal: AbortSignal, silent = false) => {
    if (generation.hasUnresolvedRequest) {
      setPreflighting(false);
      try {
        await generation.retry(detail, draft.config, draft.sources, draft.baseVersion);
      } catch (e) {
        if (inputAuthority.current.mounted) reportError(e);
      }
      return;
    }
    setSubmitted(true);
    setSubmitAttempt(attempt => attempt + 1);
    const key = generation.intent(draft.config.method ?? 'other', detail?.id);
    if (uploading || creativeUploads.held || sourcesPending || dictionaryRequests.current > 0) {
      generation.blocked('WRONG_STATE');
      setError(
        t(
          uploading
            ? 'launchesPreparingCreative'
            : sourcesPending
              ? 'launchesCheckingSources'
              : 'launchesSavingSelection'
        )
      );
      return;
    }
    if (draft.config.method === 'catalog' && launchPublicationTimePassed(draft.config.catalog)) {
      // The editor scrolls to the field error under the deferred-link block.
      generation.blocked('INVALID_INPUT');
      setError(t('catalogPublicationTimePassed'));
      return;
    }
    if (sourceChanged) {
      generation.blocked('SOURCE_CHANGED');
      setError(t('launchesSourceChanged'));
      return;
    }
    const parsed = parseLaunchConfig(draft.config);
    if (!parsed.ok) {
      generation.blocked('INVALID_INPUT');
      showFieldsRefusal(invalidFieldsMessage(parsed.errors));
      return;
    }
    // Sources are looked up, not typed: when they are missing, look them up now
    // rather than refuse a draft whose every field is valid.
    const sources = draft.sources ?? (await refreshSources());
    if (signal.aborted || !inputAuthority.current.mounted) return;
    if (!sources) {
      generation.blocked('INVALID_INPUT');
      setError(t('launchesSourcesUnavailable'));
      return;
    }
    const preview = previewOf(parsed.value, sources);
    if (!preview.ok) {
      generation.blocked('INVALID_INPUT');
      showFieldsRefusal(invalidFieldsMessage(preview.errors));
      return;
    }
    if (parsed.value.method === 'catalog') {
      try {
        const ready = await readLaunchPreparation(catalogReadiness.read(), signal);
        if (!ready) {
          generation.blocked('WRONG_STATE');
          setCatalogImagesUnavailable(true);
          setError(t('launchesCatalogImagesUnavailable'));
          return;
        }
        setCatalogImagesUnavailable(false);
      } catch (e) {
        if (!inputAuthority.current.mounted) return;
        if (e instanceof LaunchPreparationError) {
          generation.blocked(
            e.reason === 'canceled' ? 'PROCESS_CANCELED' : 'LAUNCH_RESULT_UNCERTAIN'
          );
          if (e.reason === 'timeout') setError(t('launchesProgressPreparationFailed'));
          return;
        }
        generation.blocked(e instanceof TeamApiError ? e.code : 'UNKNOWN');
        reportError(e);
        return;
      }
    }
    if (signal.aborted || !inputAuthority.current.mounted) return;
    const shown = detail?.activeRevision ?? active;
    const request: GenerationRequest = {
      detail,
      config: parsed.value,
      sources,
      version: draft.baseVersion,
      key,
      impact:
        (detail?.activeRevision ?? active)
          ? launchRevisionImpact(
              (detail?.activeRevision ?? active)!.baseline,
              preview.value,
              (detail?.activeRevision ?? active)!.config,
              parsed.value,
              (detail?.activeRevision ?? active)!.sources,
              sources
            )
          : null,
      edits: shown
        ? launchManualEdits(overrides, shown.baseline, preview.value, parsed.value)
        : null
    };
    // The member already reviewed the change on the click that was refused.
    if (active && !silent) setChangeReview(request);
    else await executeGeneration(request, approvedCarry.current?.carry);
  };
  const executeGeneration = async (
    submitted: GenerationRequest,
    carry?: LaunchCarriedOverrides
  ) => {
    approvedCarry.current = { overrides, ...(carry ? { carry } : {}) };
    // Hold exactly what is generated: the generation fills in the catalog video
    // defaults, and an editor left on the shorter shape would autosave it back.
    const request = { ...submitted, config: withCatalogGenerationDefaults(submitted.config) };
    if (!generationClick.current) progressScroll.reveal();
    setPreflighting(false);
    setError(null);
    setRequestErrorCode(null);
    setRequestErrorDefinitive(false);
    setChangeReview(null);
    inputAuthority.current.locked = true;
    inputAuthority.current.generationLocked = true;
    setPreviewCopies({ flowId: request.key, values: {} });
    draft.setConfig(request.config);
    setOpeningGenerationResult(true);
    onTab('result');
    ownedKey.current = request.key;
    approvedOutputs.current = overrides;
    approvedConfig.current = { config: request.config, sources: request.sources };
    try {
      await generation.generate(
        request.detail,
        request.config,
        request.sources,
        request.version,
        carry
      );
    } catch (e) {
      if (!inputAuthority.current.mounted) return;
      // Restitch settings or a file changed after the sources were resolved: refresh them
      // once the editor unlocks, and send the Generate again with the current snapshot.
      if (e instanceof TeamApiError && e.code === 'SOURCE_CHANGED') {
        sourceRefreshAfterRefusal.current = true;
        if (silentRegenerations.current > 0) {
          silentRegenerations.current--;
          regenerateAfterRefresh.current = true;
          return;
        }
      }
      reportError(e);
    } finally {
      if (inputAuthority.current.mounted) setOpeningGenerationResult(false);
    }
  };
  const regenerate = useRef(generate);
  regenerate.current = generate;
  useEffect(() => {
    if (regenerateTick > 0) void regenerate.current(true);
  }, [regenerateTick]);
  const resumeGeneration = async () => {
    if (!detail || generationClick.current || generation.busy || workingRef.current) return;
    generationClick.current = true;
    progressScroll.reveal();
    setError(null);
    setRequestErrorCode(null);
    setRequestErrorDefinitive(false);
    try {
      await generation.resume(detail, failedRestitch.current ?? undefined);
    } catch (error) {
      if (inputAuthority.current.mounted) reportError(error);
    } finally {
      generationClick.current = false;
    }
  };
  const createWithOriginalVideo = () => {
    if (!detail || workingRef.current || generation.busy || generation.hasUnresolvedRequest) return;
    setOriginalVideoReview(false);
    const controller = new AbortController();
    originalVideoAbort.current = controller;
    setOriginalVideoPreparing(true);
    void run(async () => {
      try {
        const prepared = await prepareOriginalVideo({
          detail,
          cancel: generation.cancel,
          read: () => launchApi.detail(teamId, detail.id),
          selection: config => launchApi.selection(teamId, config),
          signal: controller.signal,
          onWaiting: next => {
            if (inputAuthority.current.mounted) onChange(next);
          }
        });
        if (!inputAuthority.current.mounted) return;
        prepared.config = withCatalogGenerationDefaults(prepared.config);
        draft.setConfig(prepared.config);
        draft.setSources(prepared.sources);
        const key = generation.intent('catalog', prepared.detail.id);
        ownedKey.current = key;
        approvedOutputs.current = overrides;
        approvedConfig.current = { config: prepared.config, sources: prepared.sources };
        setOriginalVideoPreparing(false);
        // The same update by another way: the edits it was to keep go with it, and so do the ones
        // made since. When this page never asked (it was reopened), what «Update launch» would
        // have ticked is kept.
        const revision = prepared.detail.activeRevision;
        const next = previewOf(prepared.config, prepared.sources);
        const edits =
          revision && next.ok
            ? launchManualEdits(overrides, revision.baseline, next.value, prepared.config)
            : null;
        const carry = launchCarriedOverrides(
          edits,
          launchKeptByDefault(edits, approvedCarry.current)
        );
        approvedCarry.current = { overrides, ...(carry ? { carry } : {}) };
        await generation.generate(
          prepared.detail,
          prepared.config,
          prepared.sources,
          prepared.detail.version,
          carry
        );
      } finally {
        if (originalVideoAbort.current === controller) originalVideoAbort.current = null;
        if (inputAuthority.current.mounted) setOriginalVideoPreparing(false);
      }
    });
  };
  /** The launch as it is now, when a save was refused because it moved on; any other failure goes on. */
  const latestAfterMove = async (error: unknown, attempt: number, id: string | null) => {
    if (!id || !versionMoved(error) || attempt >= LAUNCH_REBASE_ATTEMPTS) throw error;
    const latest = await launchApi.detail(teamId, id);
    if (!inputAuthority.current.mounted) throw error;
    return latest;
  };
  /**
   * Saves the working copy in `workingCopyIntent`. A launch that moved on since this editor
   * last saved (an RK assignment, another tab, this person's own earlier save) is read, the
   * local edits are rebased onto it field by field, and the save goes again: a version
   * conflict is never handed to the person (1.8.2, owner, a copied launch).
   */
  const saveWorkingCopyRebased = async () => {
    for (let attempt = 0; ; attempt++) {
      const intended = workingCopyIntent.current;
      if (!intended) throw new TeamApiError('LAUNCH_VERSION_CONFLICT', false);
      try {
        const saved = await launchMutation(
          { flowId: intended.requestKey, launchId: intended.id },
          'save_draft',
          () => launchApi.saveWorkingCopy(intended)
        );
        return { intended, saved };
      } catch (error) {
        const latest = await latestAfterMove(error, attempt, intended.id);
        let rebasedOverrides = intended.overrides;
        if (intended.overrides) {
          const latestBaseline = latest.activeRevision
            ? (latest.activeRevision.baselineRevisionId ?? latest.activeRevision.id)
            : null;
          // Output edits belong to the result they were made on; a newer result is not theirs.
          if (latestBaseline !== intended.baselineId) throw error;
          rebasedOverrides = mergeLaunchOverrides(
            manual.revision?.overrides ?? {},
            intended.overrides,
            latest.activeRevision?.overrides ?? {}
          );
          manual.replace(latest);
          manual.setOverrides(rebasedOverrides);
        }
        const rebased = intended.config ? draft.rebase(latest) : null;
        workingCopyIntent.current = {
          ...intended,
          version: latest.version,
          requestKey: crypto.randomUUID(),
          config: rebased ? rebased.config : null,
          sources: rebased ? rebased.sources : null,
          overrides: rebasedOverrides
        };
      }
    }
  };
  /** The newer of the settings' and the outputs' base: a stale one is rebased on save. */
  const workingCopyVersion = () => {
    if (draft.dirty && manual.dirty) return newerVersion(draft.baseVersion, manual.baseVersion);
    return draft.dirty ? draft.baseVersion : manual.baseVersion;
  };
  const saveAndLeave = (leave: () => void) => {
    if (workingRef.current || autosaving) return;
    if (!draft.dirty && !manual.dirty) {
      leave();
      return;
    }
    exitInFlight.current = true;
    setExitHeld(false);
    void run(async () => {
      try {
        await saveForExit();
      } catch (error) {
        // Closing is never held hostage by a save: the error is shown, and the next close
        // goes (1.8.2, owner: «an error will not let me close»).
        exitFailed.current = true;
        if (inputAuthority.current.mounted) setExitHeld(true);
        throw error;
      }
      exitInFlight.current = false;
      leave();
    }).finally(() => {
      exitInFlight.current = false;
    });
  };
  const saveForExit = async () => {
    if (!inputAuthority.current.editable) throw new TeamApiError('PERMISSION_DENIED', false);
    if (!detail) {
      await save();
    } else {
      const parsed = parseLaunchOverrides(overrides, active?.config.campaignCount ?? 0);
      if (manual.dirty && (!active || !parsed.ok)) throw new TeamApiError('INVALID_INPUT', false);
      const version = workingCopyVersion();
      if (!version) throw new TeamApiError('LAUNCH_VERSION_CONFLICT', false);
      workingCopyIntent.current ??= {
        teamId,
        id: detail.id,
        version,
        requestKey: crypto.randomUUID(),
        config: draft.dirty ? draft.config : null,
        sources: draft.dirty ? draft.sources : null,
        baselineId: manual.dirty && active ? (active.baselineRevisionId ?? active.id) : null,
        overrides: manual.dirty && parsed.ok ? parsed.value : null
      };
      const { intended, saved } = await saveWorkingCopyRebased();
      workingCopyIntent.current = null;
      draft.acknowledge(
        intended.config ?? draft.config,
        intended.sources ?? draft.sources,
        saved.version
      );
      manual.acknowledge(intended.overrides ?? overrides);
      manual.advanceBase(saved.version);
    }
  };
  exitAction.current = saveAndLeave;
  // The press that was held back came from the list: what holds it is brought into view.
  // An autosave that goes on failing holds it just the same, and tries again by itself.
  const exitNamed =
    exitHeld ||
    (pendingExit !== null && autosaving && error !== null && error === autosaveError.current);
  const exitNotice = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (exitNamed) exitNotice.current?.scrollIntoView?.({ block: 'nearest' });
  }, [exitNamed]);
  /**
   * Every way out — the close button, a click beside the dialog, Escape — keeps the
   * launch: unsaved edits are saved before the dialog goes. A creative still uploading goes
   * on without it and is added to the saved launch.
   */
  const requestExit = (leave: () => void) => {
    // An autosave that goes on failing has held one press on a window already: the next one leaves.
    // The panel names it instead, with «Leave without saving» beside.
    if (
      (exitFailed.current ||
        (!import.meta.env.VITE_SIDE_PANEL && pendingExit && autosaveError.current)) &&
      !exitInFlight.current &&
      !workingRef.current
    ) {
      leavingUnsaved.current = true;
      leave();
      return;
    }
    if (
      !draft.isDirty() &&
      !manual.isDirty() &&
      !heldForExit &&
      !autosaving &&
      !workingRef.current &&
      !copying.busy &&
      !exitInFlight.current
    )
      leave();
    else if (!exitInFlight.current) setPendingExit(() => leave);
  };
  const close = () => {
    exitTo.current = null;
    requestExit(() => followExit.current());
  };
  const closeNow = useRef(close);
  closeNow.current = close;
  useLayoutEffect(() => {
    const own = () => closeNow.current();
    closeRequestRef.current = own;
    return () => {
      // The next session may have put its own there already.
      if (closeRequestRef.current === own) closeRequestRef.current = null;
    };
  }, [closeRequestRef]);
  useEffect(() => {
    if (!pendingExit || autosaving || working || sourcesPending || copying.busy) return;
    if (heldForExit) {
      // What arrived while the form was closed goes with the launch; the next pass saves it.
      creativeUploads.flush();
      return;
    }
    const leave = pendingExit;
    setPendingExit(null);
    exitAction.current(leave);
  }, [
    pendingExit,
    heldForExit,
    creativeUploads.flush,
    autosaving,
    working,
    sourcesPending,
    copying.busy
  ]);
  const readHistory = async (launchId: string): Promise<LaunchHistoryRow[]> => {
    const [revisions, drafts] = await Promise.all([
      launchApi.history(teamId, launchId),
      launchApi.draftSnapshots(teamId, launchId)
    ]);
    return [...revisions, ...drafts].sort(
      (left, right) => new Date(right.createdAt).getTime() - new Date(left.createdAt).getTime()
    );
  };
  /** Reads what a restore would bring, so that the changes are named before it is pressed. */
  const askRestore = async (row: LaunchHistoryRow) => {
    if (!detail) return;
    if (row.kind === 'draft') {
      setRestoreTarget({ id: row.id, revisionNo: null, config: row.config });
      return;
    }
    const old = await launchApi.detail(teamId, detail.id, row.id);
    if (!inputAuthority.current.mounted || !inputAuthority.current.editable)
      throw new TeamApiError('PERMISSION_DENIED', false);
    if (!old.activeRevision) throw new TeamApiError('NOT_FOUND', false);
    setRestoreTarget({
      id: row.id,
      revisionNo: row.revisionNo,
      config: old.activeRevision.config
    });
  };
  const undoRestore = (restored: LaunchDraft, previous: LaunchDraft) => {
    const authority = inputAuthority.current;
    if (!authority.mounted || !authority.editable || authority.generationLocked) {
      toasts?.push({ tone: 'info', text: t('launchesRestoreUndoLocked') });
      return;
    }
    lastIds.current = null;
    draft.setConfig(now => undoLaunchRestore(now, restored, previous));
    draft.setSources(null);
  };
  const undoRestoreRef = useRef(undoRestore);
  undoRestoreRef.current = undoRestore;
  const restore = async (target: NonNullable<typeof restoreTarget>, saveEdits: boolean) => {
    if (!detail) return;
    return launchMutation(
      { flowId: crypto.randomUUID(), launchId: detail.id, revisionId: target.id },
      'restore_config',
      async () => {
        let saved: Awaited<ReturnType<typeof launchApi.saveWorkingCopy>> | null = null;
        if (saveEdits) {
          if (!workingCopyIntent.current) {
            const version = workingCopyVersion();
            if (!version) throw new TeamApiError('LAUNCH_VERSION_CONFLICT', false);
            const parsed = parseLaunchOverrides(overrides, active?.config.campaignCount ?? 0);
            if (manual.dirty && (!active || !parsed.ok))
              throw new TeamApiError('INVALID_INPUT', false);
            workingCopyIntent.current = {
              teamId,
              id: detail.id,
              version,
              requestKey: crypto.randomUUID(),
              config: draft.dirty ? draft.config : null,
              sources: draft.dirty ? draft.sources : null,
              baselineId: manual.dirty && active ? (active.baselineRevisionId ?? active.id) : null,
              overrides: manual.dirty && parsed.ok ? parsed.value : null
            };
          }
          saved = (await saveWorkingCopyRebased()).saved;
        }
        const latest = await launchApi.detail(teamId, detail.id);
        if (!inputAuthority.current.mounted || !inputAuthority.current.editable)
          throw new TeamApiError('PERMISSION_DENIED', false);
        if (saved && workingCopyIntent.current) {
          const intended = workingCopyIntent.current;
          draft.acknowledge(
            intended.config ?? draft.config,
            intended.config ? intended.sources : draft.sources,
            saved.version
          );
          manual.acknowledge(intended.overrides ?? overrides);
          workingCopyIntent.current = null;
          onChange(latest);
        }
        // What stands there now goes to the history first: without it nothing is written over.
        await launchApi.keepDraft(teamId, detail.id);
        if (!inputAuthority.current.mounted || !inputAuthority.current.editable)
          throw new TeamApiError('PERMISSION_DENIED', false);
        if (
          inputAuthority.current.generationLocked ||
          launchInputsLocked(latest.generation?.state ?? null, latest.generation?.errorCode)
        )
          throw new TeamApiError('LAUNCH_BUSY', true);
        if (!saved) manual.discard();
        workingCopyIntent.current = null;
        // Notes are said about the launch, not about a version of its settings: the saved ones, a
        // colleague's included, with what this page has not saved yet. What is saved now is the
        // base from here on, so the restored settings are not merged with it once more.
        const { notes } = draft.rebase(latest).config;
        onChange(latest);
        lastIds.current = null;
        const restored: LaunchDraft = { ...target.config, notes };
        draft.setConfig(restored);
        draft.setSources(null);
        setRestoreTarget(null);
        onTab('settings');
        toasts?.push({
          tone: 'success',
          text:
            target.revisionNo === null
              ? t('launchesRestoredDraft')
              : t('launchesRestored', { version: target.revisionNo }),
          action: {
            label: t('launchesRestoreUndo'),
            run: () => undoRestoreRef.current(restored, latest.draft)
          }
        });
        void readHistory(detail.id)
          .then(rows => {
            if (inputAuthority.current.mounted) setHistory(rows);
          })
          .catch(() => undefined);
      }
    );
  };
  const archive = async (suppressWarning: boolean) => {
    if (!detail) return;
    archiveIntent.current ??= [
      teamId,
      detail.id,
      detail.version,
      crypto.randomUUID(),
      suppressWarning
    ];
    const intended = archiveIntent.current;
    await launchMutation({ flowId: intended[3], launchId: intended[1] }, 'archive_launch', () =>
      launchApi.archive(...intended)
    );
    archiveIntent.current = null;
    if (inputAuthority.current.mounted) onClose();
  };
  const openRestitchSettings = () =>
    navigateTo(
      buildTeamRoute({
        spaceId: teamId,
        section: 'launches',
        query: {
          ...emptyTeamRouteQuery(),
          launchId: detail?.id ?? 'new',
          launchTab: shownTab,
          settings: true,
          settingsTab: 'restitch'
        }
      })
    );
  const showProgress =
    Boolean(
      detail?.generation?.videoGeneration &&
      ['accepted', 'preparing', 'cancel_requested', 'canceled', 'unknown'].includes(
        detail.generation.videoGeneration.state
      )
    ) ||
    originalVideoPreparing ||
    preflighting ||
    generation.busy ||
    generation.hasUnresolvedRequest ||
    Boolean(
      detail?.generation &&
      !['succeeded', 'canceled', 'cancel_requested', 'canceled_with_cleanup_pending'].includes(
        detail.generation.state
      )
    );
  // «Preparing your result» only while a result can still come (070, 9и).
  const resultPending =
    !historical &&
    launchResultPending({
      busy: generation.busy,
      unresolved: generation.hasUnresolvedRequest,
      stage: generation.pendingStage,
      state: detail?.generation?.state
    });
  // Canceled before anything was made: the tab says so and points to the settings.
  const resultStopped =
    !historical &&
    !displayedRevision &&
    !resultPending &&
    launchResultStopped(detail?.generation?.state, showProgress);
  /* The Result tab is offered only when it has something to show. `?launchTab=result` on a
     launch with nothing there (a batch launch refused before it started) lit the tab over the
     settings; now the settings tab is the one shown and the address follows it. */
  const resultAvailable = Boolean(
    displayedRevision ||
    showProgress ||
    resultPending ||
    resultStopped ||
    openingGenerationResult ||
    // Committed, its revision still on the way: the link is a moment off, not missing.
    (!historical && detail?.generation?.state === 'succeeded')
  );
  // Once this launch had a result to show, the tab stays where the person is: a blink between
  // the progress and the committed revision must not throw them back to the settings.
  const resultSeenFor = useRef<string | null>(null);
  if (resultAvailable) resultSeenFor.current = detail?.id ?? 'new';
  const resultSeen = resultSeenFor.current === (detail?.id ?? 'new');
  const shownTab = tab === 'result' && !resultAvailable && !resultSeen ? 'settings' : tab;
  const tabCorrected = shownTab !== tab;
  // In the side panel one scroll holds both: what came out, then what it was made from.
  const inPanel = useInsideSidePanel();
  formShown.current = shownTab !== 'result' || inPanel;
  const resultShown = shownTab === 'result' || (inPanel && (resultAvailable || resultSeen));
  const settingsPart = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!import.meta.env.VITE_SIDE_PANEL || !inPanel) return;
    // The panel's own scroll and no other: `scrollIntoView` would move the board as well.
    const body = header.current?.closest('.ui-side-panel-body');
    const part = shownTab === 'settings' && resultShown ? settingsPart.current : null;
    const top =
      part && body ? part.getBoundingClientRect().top - body.getBoundingClientRect().top : 0;
    body?.scrollTo?.({ top: part ? body.scrollTop + top : 0 });
  }, [inPanel, shownTab, resultShown]);
  useEffect(() => {
    if (tabCorrected) onTab('settings', true);
  }, [tabCorrected, onTab]);
  const preparationStatus = uploading
    ? t('launchesPreparingCreative')
    : historical
      ? null
      : sourcesPending
        ? t('launchesCheckingSources')
        : dictionaryBusy
          ? t('launchesSavingSelection')
          : autosaving
            ? t('launchesSavingDraft')
            : null;
  // One persistent status owns all ordinary edit/save feedback. Debounce and network
  // saves share a label, so typing does not cycle through several fleeting messages.
  const unsavedChanges = draft.dirty || overridesDirty;
  const saveNeedsAttention = unsavedChanges && Boolean(error || sourceChanged);
  const savingChanges =
    !historical &&
    editable &&
    !saveNeedsAttention &&
    (autosaving || (unsavedChanges && (!inputLocked || overridesIntent.current !== null)));
  const statusBusy = !saveNeedsAttention && (savingChanges || Boolean(preparationStatus));
  const saveStatus = historical
    ? t(uploading ? 'launchesPreparingCreative' : 'launchesSavedVersion')
    : saveNeedsAttention
      ? t('launchesDraftPending')
      : uploading
        ? t('launchesPreparingCreative')
        : savingChanges
          ? t('launchesSavingDraft')
          : (preparationStatus ??
            // A running generation locks the editor and works from the saved launch: an edit
            // that could not be saved says so above, so "unsaved changes" here only alarmed.
            (unsavedChanges && showProgress
              ? t('launchesAutosave')
              : unsavedChanges
                ? t('launchesDraftPending')
                : detail
                  ? t(shownTab === 'result' ? 'launchesChangesSaved' : 'launchesDraftSaved')
                  : t('launchesAutosave')));
  /* Which saved profile the form matches right now: the buttons say so for as
     long as it is true, not only in a message that the next edit clears. */
  const currentDefaultValues = withNamedEnd(profileValues(draft.config), 'image');
  // A profile that names no end stands for the person's own.
  const savedValues = (profile: Parameters<typeof resolvedLaunchDefaults>[0]) =>
    withNamedEnd(profileValues(resolvedLaunchDefaults(profile)), ownEnd ?? 'image');
  const savedScopes = {
    offer: Boolean(
      draft.config.offerId &&
      !offerDefaults.loading &&
      offerDefaults.profile &&
      launchValuesEqual(currentDefaultValues, savedValues(offerDefaults.profile))
    ),
    workspace: Boolean(
      generalProfile && launchValuesEqual(currentDefaultValues, savedValues(generalProfile))
    )
  };
  const saveDefaultsDisabled = (scope: 'offer' | 'workspace') =>
    historical ||
    working ||
    dictionaryBusy ||
    // Until the person's own end is known, neither is named for them.
    endPending ||
    Boolean(defaultsConflict) ||
    generation.busy ||
    (scope === 'offer' &&
      (!draft.config.offerId || offerDefaults.loading || Boolean(offerDefaults.error))) ||
    locked;
  const saveDefaults = (scope: 'offer' | 'workspace') => {
    // Read at click time: the selected offer and values are what the button names.
    const offerId = scope === 'offer' ? draft.config.offerId : undefined;
    // A saved profile without an end stands for the person's own; this launch makes a picture.
    const config = withNamedEnd(draft.config, 'image');
    const version = offerId ? (offerDefaults.profile?.version ?? null) : defaultsVersion;
    void run(async () => {
      const pending = defaultsIntent.current;
      // Replay an uncertain request only for the same target and the same values;
      // anything else is a new save and must never reach the earlier offer.
      if (
        !pending ||
        pending[4] !== offerId ||
        !launchValuesEqual(profileValues(pending[3]), profileValues(config))
      )
        defaultsIntent.current = [teamId, version, crypto.randomUUID(), config, offerId];
      const intended = defaultsIntent.current!;
      defaultsRunning.current = intended[4] ? 'offer' : 'workspace';
      setDefaultsFeedback(null);
      setDefaultsError(null);
      const observation = observeLaunchDefaults(
        'save',
        intended[4] ? 'offer' : 'workspace',
        intended[2]
      );
      try {
        const result = await launchMutation({ flowId: intended[2] }, 'save_defaults', () =>
          launchApi.setDefaults(...intended)
        );
        // The note is the field people check first in a new launch: read the profile back and
        // say so when it did not keep what was sent, instead of a success that is not one.
        const stored = await launchApi.defaults(intended[0], intended[4]);
        if (!stored || !sameNotes(stored.config.notes, intended[3].notes))
          throw new TeamApiError('INVALID_RESPONSE', true);
        defaultsIntent.current = null;
        if (!inputAuthority.current.mounted) {
          observation.finish('cancelled');
          return;
        }
        offerDefaults.saved(
          {
            version: result.version,
            config: intended[3],
            subConfig: intended[3].subConfig!
          },
          intended[4] ? 'offer' : 'workspace'
        );
        if (!intended[4]) {
          setDefaultsVersion(result.version);
          setGeneralProfile({
            version: result.version,
            config: intended[3],
            subConfig: intended[3].subConfig!
          });
        }
        toasts?.push({
          tone: 'success',
          text: t(intended[4] ? 'launchesDefaultsOfferSaved' : 'launchesDefaultsGeneralSaved')
        });
        setDefaultsFeedback(
          t(intended[4] ? 'launchesDefaultsOfferSaved' : 'launchesDefaultsGeneralSaved')
        );
        defaultsObservation.current = observation;
      } catch (error) {
        observation.finish('failure', error);
        if (inputAuthority.current.mounted) {
          const text = t(
            intended[4] ? 'launchesDefaultsOfferSaveFailed' : 'launchesDefaultsGeneralSaveFailed'
          );
          setDefaultsError(text);
          toasts?.push({ tone: 'error', text });
        }
        throw error;
      }
    });
  };
  const cancellationPending = Boolean(
    detail?.generation &&
    (['cancel_requested', 'canceled_with_cleanup_pending'].includes(detail.generation.state) ||
      detail.generation.videoGeneration?.state === 'cancel_requested')
  );
  const generationRetryActions = (
    <>
      {!cancellationPending && generation.hasUnresolvedRequest && (
        <Button color="neutral" disabled={generation.busy} onClick={() => void generate()}>
          {t(generation.pendingStage === 'cancel' ? 'launchesProgressRetryCancel' : 'retry')}
        </Button>
      )}
      {!cancellationPending &&
        !generation.hasUnresolvedRequest &&
        editable &&
        detail?.generation?.requestKey &&
        !['succeeded', 'canceled'].includes(detail.generation.state) && (
          <Button
            color="neutral"
            disabled={
              working || generation.busy || draft.dirty || (overridesDirty && !unchangedApproval)
            }
            onClick={() => void resumeGeneration()}
          >
            {t('retry')}
          </Button>
        )}
    </>
  );
  return (
    <div
      ref={progressScroll.anchor}
      className="launch-detail mx-auto box-border flex w-full min-w-0 max-w-5xl flex-col gap-3"
    >
      <header ref={header} className="launch-detail-header">
        <div className="launch-detail-toolbar flex flex-wrap items-center gap-2">
          {!inPanel && (
            <Button
              variant="ghost"
              className="launch-detail-close"
              onClick={close}
              aria-label={t('teamClose')}
            >
              <X size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
            </Button>
          )}
          <Tabs
            label={t('launchesTitle')}
            value={shownTab}
            onChange={next => {
              if (next === 'result' || next === 'settings') onTab(next);
            }}
            items={[
              {
                id: 'result',
                label: t('launchesResult'),
                disabled: !resultAvailable && !resultSeen
              },
              { id: 'settings', label: t('launchesSettings') }
            ]}
          />
          {detail && editable && (
            <Button
              variant="ghost"
              color="neutral"
              className="launch-detail-copy"
              aria-label={t('launchesCopy')}
              title={t(
                unsavedChanges || preparationStatus ? 'launchesCopySavedNotice' : 'launchesCopy'
              )}
              disabled={
                // The files on their way belong to this launch, not to its copy.
                creativeUploads.transferring ||
                creativeUploads.held ||
                working ||
                copying.busy ||
                generation.busy ||
                ((locked || unsavedChanges || Boolean(preparationStatus)) &&
                  !copying.hasUnresolvedRequest)
              }
              onClick={() =>
                void run(async () => {
                  await copy();
                })
              }
            >
              <Copy size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
            </Button>
          )}
          {detail && deletable && (
            <IconButton
              label={t('launchesArchive')}
              title=""
              variant="ghost"
              color="error"
              className="launch-detail-delete"
              disabled={
                working || generation.busy || (deleteLocked && archiveIntent.current === null)
              }
              onClick={() =>
                void run(async () => {
                  if (archiveIntent.current) {
                    await archive(archiveIntent.current[4]);
                    return;
                  }
                  const warning = await launchApi.archiveWarning(teamId, detail.id);
                  if (!inputAuthority.current.mounted) return;
                  if (warning.hasCatalog && !warning.suppressed) {
                    setRetention(warning);
                    setSuppress(false);
                  } else {
                    await archive(false);
                  }
                })
              }
            >
              <Trash2 size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
            </IconButton>
          )}
          {/* The receipt ends the line, beside the close, as Linear keeps "Saved" (070, 9и):
              on a line of its own under the tabs it cost the form a row on a laptop screen. */}
          <div
            className="launch-draft-save-status"
            id={preparationStatusId}
            role="status"
            aria-live="polite"
            aria-atomic="true"
          >
            <span className="launch-draft-save-indicator" aria-hidden="true">
              {statusBusy ? (
                <span className="ui-spinner" />
              ) : !unsavedChanges && detail ? (
                <Check size={ICON_SIZE} strokeWidth={ICON_STROKE} />
              ) : null}
            </span>
            <span className="launch-draft-save-label" title={saveStatus}>
              {saveStatus}
            </span>
          </div>
        </div>
      </header>
      {sourceChanged && (
        <p role="status" className="text-warning-text">
          {t('launchesSourceChanged')}
        </p>
      )}
      {keptElsewhere.length > 0 && (
        <p role="status" className="m-0 text-caption text-ink-muted">
          {t('launchesFieldsKeptOverOther', {
            fields: [...new Set(keptElsewhere.map(key => t(LAUNCH_FIELD_LABELS[key]!)))].join(', ')
          })}
        </p>
      )}
      {!showProgress && generationRetryActions}
      {saveIntent.current && (
        <Button color="neutral" disabled={working} onClick={() => void run(save)}>
          {t('retry')}
        </Button>
      )}
      {exitNamed && (
        <div ref={exitNotice}>
          <Alert
            color="error"
            live="alert"
            title={t('launchesExitUnsaved')}
            action={
              <>
                <Button
                  size="sm"
                  color="error"
                  variant="ghost"
                  onClick={() => {
                    leavingUnsaved.current = true;
                    followExit.current();
                  }}
                >
                  {t('launchesExitWithoutSaving')}
                </Button>
                {exitHeld && (
                  <Button
                    size="sm"
                    color="neutral"
                    onClick={() => exitAction.current(() => followExit.current())}
                  >
                    {t('retry')}
                  </Button>
                )}
              </>
            }
          >
            {requestErrorDefinitive ? error : null}
          </Alert>
        </div>
      )}
      {error && !exitNamed && !showProgress && !detail?.generation?.errorCode && (
        // A refusal of the whole launch reads as an alert, not as a line of body text above
        // the form (next QA 2026-11-21); the field it is about is marked in the editor.
        <RefusalAlert teamId={teamId} cause={requestCause} live="alert">
          {error}
        </RefusalAlert>
      )}
      {!showProgress && error && restitchSettingsError(requestErrorCode) && (
        <Button color="neutral" onClick={openRestitchSettings}>
          {t('launchesOpenRestitchSettings')}
        </Button>
      )}
      {defaultsConflict && manage && (
        <Button
          color="neutral"
          disabled={locked}
          onClick={() =>
            void run(async () => {
              const current = await launchApi.defaults(teamId, defaultsConflict.offerId);
              if (inputAuthority.current.mounted)
                setDefaultsReview({ current, offerId: defaultsConflict.offerId });
            })
          }
        >
          {t('launchesDefaultsReload')}
        </Button>
      )}
      {defaultsReview && manage && (
        <LaunchDefaultsReview
          current={defaultsReview.current}
          offerName={
            defaultsReview.offerId
              ? (offers.find(row => row.id === defaultsReview.offerId)?.value ?? t('launchesOffer'))
              : undefined
          }
          buyer={
            buyers.find(item => item.id === defaultsReview.current?.config.buyerId)?.value ?? ''
          }
          disabled={locked}
          onReview={() => {
            if (defaultsReview.offerId === draft.config.offerId && defaultsReview.offerId)
              offerDefaults.reviewed(defaultsReview.current, 'offer');
            else if (!defaultsReview.offerId) {
              setDefaultsVersion(defaultsReview.current?.version ?? null);
              offerDefaults.reviewed(defaultsReview.current, 'workspace');
            }
            setDefaultsConflict(null);
            setDefaultsReview(null);
          }}
        />
      )}
      {changeReview?.impact && (
        <LaunchChangeReview
          impact={changeReview.impact}
          restitch={
            changeReview.config.method === 'catalog' && changeReview.config.catalog.restitchEnabled
          }
          edits={changeReview.edits}
          disabled={working || generationLocked}
          onConfirm={carry => void executeGeneration(changeReview, carry)}
          onCancel={() => {
            setChangeReview(null);
            generation.abandon();
          }}
        />
      )}
      {retention && detail && (
        <Card
          role="section"
          title={t(retention.hasRestitch ? 'launchesRetentionVideo' : 'launchesRetention')}
        >
          <Checkbox
            label={t('launchesSuppress')}
            checked={suppress}
            onChange={setSuppress}
            disabled={deleteLocked}
          />
          <Button
            variant="danger"
            disabled={
              working || generation.busy || (deleteLocked && archiveIntent.current === null)
            }
            onClick={() => void run(() => archive(suppress))}
          >
            {t('launchesArchive')}
          </Button>
          <Button variant="ghost" disabled={locked} onClick={() => setRetention(null)}>
            {t('launchesCancel')}
          </Button>
        </Card>
      )}
      {originalVideoReview && (
        <ConfirmDialog
          nested
          tone="neutral"
          title={t('launchesOriginalVideoTitle')}
          body={t('launchesOriginalVideoConfirm')}
          confirmLabel={t('launchesUseOriginalVideo')}
          cancelLabel={t('launchesCancel')}
          onConfirm={createWithOriginalVideo}
          onCancel={() => setOriginalVideoReview(false)}
        />
      )}
      {showProgress && (
        <LaunchGenerationProgress
          launchId={detail?.id}
          onUseOriginalVideo={
            editable && !historical && !generation.busy
              ? () => setOriginalVideoReview(true)
              : undefined
          }
          onFailedRestitch={observeFailedRestitch}
          creativeAliases={draft.config.creatives?.map(creative => creative.alias)}
          teamId={teamId}
          space={Boolean(feedSpace)}
          sotyAway={sotyAway}
          method={draft.config.method ?? 'other'}
          restitchEnabled={draft.config.catalog?.restitchEnabled === true}
          pendingStage={
            originalVideoPreparing
              ? 'preparing'
              : (generation.pendingStage ?? (preflighting ? 'validation' : null))
          }
          requestError={error}
          requestErrorCode={error ? requestErrorCode : null}
          requestErrorDefinitive={Boolean(error) && requestErrorDefinitive}
          requestCause={requestCause}
          onOpenRestitchSettings={openRestitchSettings}
          onRefresh={detail ? refreshProgress : undefined}
          generation={detail?.generation ?? null}
          disabled={working || !editable}
          retryActions={generationRetryActions}
          onCancel={() => {
            if (preflighting && !generation.busy) preflightAbort.current?.abort();
            else if (generation.hasUnresolvedRequest) void run(generation.cancelPending);
            else if (detail?.generation) void run(() => generation.cancel(detail));
          }}
        />
      )}
      {resultShown && resultPending && displayedRevision && (
        <>
          <LaunchPendingResult
            config={draft.config}
            sources={draft.sources}
            catalogName={previewCatalogName}
            campaignTemplate={campaignTemplate}
            copies={previewCopies?.values}
            onCopied={rememberPreviewCopy}
            onCopyOutcome={reportPreviewCopy}
            showNotes={false}
          />
          <p className="text-label text-ink-muted">{t('launchesBulkPreviousResult')}</p>
        </>
      )}
      {resultShown && resultStopped ? (
        <LaunchStoppedResult
          onSettings={() => onTab('settings')}
          silentComputer={stoppedForSilence(detail?.generation)}
        />
      ) : resultShown && !displayedRevision ? (
        resultPending ? (
          <LaunchPendingResult
            config={draft.config}
            sources={draft.sources}
            catalogName={previewCatalogName}
            campaignTemplate={campaignTemplate}
            copies={previewCopies?.values}
            onCopied={rememberPreviewCopy}
            onCopyOutcome={reportPreviewCopy}
          />
        ) : null
      ) : resultShown && displayedRevision ? (
        <LaunchResult
          teamId={teamId}
          launchId={detail?.id}
          revision={displayedRevision}
          seedCopies={
            !historical &&
            previewCopies?.flowId === detail?.generation?.requestKey &&
            displayedRevision.generationId === detail?.generation?.id
              ? previewCopies?.values
              : undefined
          }
          notes={historical ? (displayedRevision.config.notes ?? []) : (draft.config.notes ?? [])}
          settingsChanged={
            !historical &&
            (() => {
              const parsed = parseLaunchConfig(draft.config);
              return (
                !parsed.ok ||
                !launchValuesEqual(
                  { ...catalogComparable(parsed.value), notes: undefined },
                  { ...catalogComparable(displayedRevision.config), notes: undefined }
                )
              );
            })()
          }
          onRegenerate={() => void generate()}
          overrides={displayedOverrides}
          onChange={setOverrides}
          editable={editable && !historical}
          disabled={locked}
          onSave={() => {
            if (!active || historical) return;
            const parsed = parseLaunchOverrides(overrides, active.config.campaignCount);
            if (!parsed.ok) {
              setError(t('launchesInvalid'));
              return;
            }
            void run(async () => {
              overridesIntent.current ??= [
                teamId,
                detail!.id,
                active.baselineRevisionId ?? active.id,
                manual.baseVersion ?? detail!.version,
                crypto.randomUUID(),
                parsed.value
              ];
              const intended = overridesIntent.current;
              for (let attempt = 0; ; attempt++) {
                try {
                  await launchMutation(
                    { flowId: intended[4], launchId: intended[1], revisionId: intended[2] },
                    'save_overrides',
                    () => launchApi.overrides(...intended)
                  );
                  break;
                } catch (saveError) {
                  if (
                    saveError instanceof TeamApiError &&
                    saveError.code === 'LAUNCH_VERSION_CONFLICT'
                  ) {
                    const latest = await launchApi.detail(teamId, detail!.id);
                    if (!inputAuthority.current.mounted) return;
                    const merged = mergeLaunchOverrides(
                      active.overrides,
                      overrides,
                      latest.activeRevision?.overrides ?? {}
                    );
                    overridesIntent.current = null;
                    manual.replace(latest);
                    manual.setOverrides(merged);
                    onChange(latest);
                    return;
                  }
                  const definitive =
                    saveError instanceof TeamApiError &&
                    [
                      'FORBIDDEN',
                      'PERMISSION_DENIED',
                      'NOT_FOUND',
                      'INVALID_INPUT',
                      'SOURCE_CHANGED',
                      'LAUNCH_SUB_INVALID'
                    ].includes(saveError.code);
                  if (attempt > 0 || definitive) throw saveError;
                  await new Promise(resolve => window.setTimeout(resolve, 350));
                }
              }
              overridesIntent.current = null;
              const next = await launchApi.detail(teamId, detail!.id);
              if (!inputAuthority.current.mounted) return;
              manual.acknowledge();
              onChange(next);
            });
          }}
        />
      ) : null}
      {(!resultShown || inPanel) && (
        <>
          {import.meta.env.VITE_SIDE_PANEL && inPanel && (
            <div ref={settingsPart} className="launch-settings-part" />
          )}
          {refusedCode && !detail?.generation && !displayedRevision && (
            <RefusalAlert
              teamId={teamId}
              cause={{ code: refusedCode }}
              title={t('launchesRefusedTitle')}
            >
              {teamErrorMessageFor({ code: refusedCode }, t)}
            </RefusalAlert>
          )}
          <DeferredLaunchEditor
            templateReadError={templateReadError}
            campaignTemplate={campaignTemplate}
            onNameTemplate={onNameTemplate}
            teamId={teamId}
            config={draft.config}
            sourceNotice={
              editable ? (
                <LaunchDefaultsProposal
                  offerName={offers.find(row => row.id === draft.config.offerId)?.value}
                  proposalSource={offerDefaults.proposal?.source}
                  loading={offerDefaults.loading}
                  loadError={Boolean(offerDefaults.error)}
                  disabled={inputLocked || historical || Boolean(defaultsConflict)}
                  onApply={offerDefaults.apply}
                  onKeep={offerDefaults.keep}
                />
              ) : undefined
            }
            creativeUploads={creativeUploads}
            unnamedEnd={endPending ? ownEnd : 'image'}
            submitted={submitted}
            submitAttempt={submitAttempt}
            keptFields={keptFields}
            sources={draft.sources}
            onChange={patch => {
              if (
                inputAuthority.current.mounted &&
                !inputAuthority.current.locked &&
                inputAuthority.current.editable
              ) {
                if (patch.method && patch.method !== 'catalog' && catalogImagesUnavailable) {
                  setCatalogImagesUnavailable(false);
                  setError(null);
                  setRequestErrorCode(null);
                  setRequestErrorDefinitive(false);
                }
                if ('offerId' in patch) sourceChoice.current.offers++;
                if ('buyerId' in patch) sourceChoice.current.buyers++;
                draft.setConfig(old => ({ ...old, ...patch }));
              }
            }}
            accountAssignment={
              detail && !historical ? (
                <LaunchAssignmentControls
                  key={detail.id}
                  teamId={teamId}
                  launchId={detail.id}
                  sourceAgentRowId={draft.config.agentRowId ?? null}
                  accounts={accounts}
                  // A settings check (preparationStatus) must not grey the switch out:
                  // assignment is independent of saved inputs; only real work locks it.
                  editable={editable && !working}
                  hasResults={Boolean(detail.activeRevision)}
                  // Assigning the RK moves the launch's version; the editor reads it at once
                  // so its next save is not sent against the old one (1.8.2, owner, a copy).
                  onConfirmed={async () => {
                    await Promise.all([onDictionaries(), reload(detail.id).catch(() => undefined)]);
                  }}
                />
              ) : (
                <Switch size="sm" label={t('launchesAssignmentAssign')} checked={false} disabled />
              )
            }
            accounts={accounts}
            offers={offers}
            buyers={buyers}
            disabled={!editable || inputLocked || historical || Boolean(defaultsConflict)}
            onRefreshSources={() => void refreshSources(true)}
            onDictionaryBusyChange={setDictionaryBusy}
            onDictionaryChanged={
              manage
                ? async (kind, removedId, replacement) => {
                    if (removedId) {
                      const field = kind === 'offers' ? 'offerId' : 'buyerId';
                      draft.setConfig(old =>
                        old[field] === removedId ? { ...old, [field]: replacement } : old
                      );
                    }
                    await onDictionaries();
                  }
                : undefined
            }
            onCreate={
              manage
                ? async (kind, value) => {
                    dictionaryRequests.current++;
                    setDictionaryBusy(true);
                    try {
                      const choice = ++sourceChoice.current[kind];
                      const row = await launchApi.createDictionary(
                        teamId,
                        kind,
                        value,
                        crypto.randomUUID()
                      );
                      if (!row) throw new TeamApiError('INVALID_RESPONSE', false);
                      // The row exists now; a slow list refresh is retried once. If it
                      // still fails the choice is refused and the field shows the offer
                      // that is actually selected, never the typed name over it.
                      if (inputAuthority.current.mounted)
                        await onDictionaries().catch(() =>
                          inputAuthority.current.mounted ? onDictionaries() : undefined
                        );
                      if (
                        !inputAuthority.current.mounted ||
                        inputAuthority.current.locked ||
                        !inputAuthority.current.editable ||
                        sourceChoice.current[kind] !== choice
                      )
                        return;
                      return row.id;
                    } finally {
                      dictionaryRequests.current--;
                      if (inputAuthority.current.mounted)
                        setDictionaryBusy(dictionaryRequests.current > 0);
                    }
                  }
                : undefined
            }
          />
          {editable && (
            <LaunchDefaultsActions
              manage={manage}
              hasOffer={Boolean(draft.config.offerId)}
              offerName={offers.find(row => row.id === draft.config.offerId)?.value}
              loading={offerDefaults.loading}
              loadError={Boolean(offerDefaults.error)}
              buyerMissing={offerDefaults.buyerMissing}
              disabled={inputLocked || historical || Boolean(defaultsConflict)}
              saveDisabled={{
                offer: saveDefaultsDisabled('offer'),
                workspace: saveDefaultsDisabled('workspace')
              }}
              savedScopes={savedScopes}
              savingScope={working && defaultsRunning.current ? defaultsRunning.current : undefined}
              primaryAction={
                <span
                  ref={generateSlot}
                  className="contents"
                  onPointerOver={warmCatalog}
                  onFocus={warmCatalog}
                >
                  <Button
                    color="primary"
                    variant="solid"
                    aria-keyshortcuts="Meta+Enter Control+Enter"
                    aria-label={t('launchesGenerate')}
                    aria-describedby={preparationStatus ? preparationStatusId : undefined}
                    disabled={
                      locked ||
                      offerDefaults.loading ||
                      endPending ||
                      historical ||
                      uploading ||
                      creativeUploads.held ||
                      dictionaryBusy ||
                      sourcesPending ||
                      sourceChanged ||
                      detail?.generation?.state === 'failed'
                    }
                    locked={restitchNobody}
                    onClick={() =>
                      restitchNobody
                        ? agentLock.explain({ subject: t('launchesRestitch') })
                        : void generate()
                    }
                  >
                    <span className="launch-generate-short">{t('launchesGenerateShort')}</span>
                    <span className="launch-generate-full">{t('launchesGenerate')}</span>
                  </Button>
                </span>
              }
              onSave={saveDefaults}
              onRetry={offerDefaults.retry}
              feedback={
                defaultsError ? (
                  <p role="alert" className="m-0 text-caption text-error-text">
                    {defaultsError}
                  </p>
                ) : (
                  defaultsFeedback && (
                    <p
                      role="status"
                      className="m-0 text-caption text-success-text"
                      ref={node => {
                        if (node) {
                          defaultsObservation.current?.finish('success');
                          defaultsObservation.current = null;
                        }
                      }}
                    >
                      {defaultsFeedback}
                    </p>
                  )
                )
              }
            />
          )}
        </>
      )}
      {detail && (
        <div className={shownTab === 'result' ? 'launch-result-footer' : undefined}>
          <Button
            variant="secondary"
            className="self-start"
            disabled={working}
            aria-expanded={historyOpen}
            onClick={() => {
              if (historyOpen) {
                setHistoryOpen(false);
                return;
              }
              void run(async () => {
                setHistory(await readHistory(detail.id));
                setHistoryOpen(true);
              });
            }}
          >
            <HistoryIcon size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
            {t('launchesHistory')}
            <ChevronDown
              className={historyOpen ? 'rotate-180' : ''}
              size={ICON_SIZE}
              aria-hidden="true"
            />
          </Button>
        </div>
      )}
      {historyOpen && (
        <LaunchHistory
          rows={history}
          editable={editable}
          disabled={locked}
          confirming={restoreTarget?.id ?? null}
          changes={
            restoreTarget
              ? launchDraftChanges(
                  withNamedEnd(draft.config, 'image'),
                  withNamedEnd(restoreTarget.config, 'image')
                )
              : []
          }
          unsaved={draft.dirty || overridesDirty}
          decisionBusy={working || generationLocked}
          savePending={workingCopyIntent.current !== null}
          onView={onRevision}
          onRestore={row => void run(() => askRestore(row))}
          onSave={() => {
            if (restoreTarget)
              void run(() =>
                restore(
                  restoreTarget,
                  draft.dirty || overridesDirty || workingCopyIntent.current !== null
                )
              );
          }}
          onDiscard={() => {
            if (restoreTarget && !workingCopyIntent.current)
              void run(() => restore(restoreTarget, false));
          }}
          onCancel={() => {
            if (!workingCopyIntent.current) setRestoreTarget(null);
          }}
        />
      )}
    </div>
  );
}

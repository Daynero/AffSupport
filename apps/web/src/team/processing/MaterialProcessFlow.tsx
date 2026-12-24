import { useEffect, useId, useRef, useState } from 'react';
import type { TeamAnalyticsStage, TeamProcessStartResult } from '@video-compressor/shared';
import { useOptionalAgent } from '../../AgentContext';
import { startTeamAgentProcess } from '../../api/client';
import { teamApi, type TeamProcessStartInput } from '../../api/team';
import {
  completeTeamWorkflow,
  startTeamWorkflow,
  type TeamWorkflowFlow
} from '../../analytics/service';
import { Alert, Button } from '../../components/ui/index';
import { Modal } from '../../components/Modal';
import { useToasts } from '../../components/toast';
import { useI18n } from '../../i18n';
import type { FolderPickerClient } from '../catalog/FolderPicker';
import { teamErrorMessage } from '../errors';
import { carryTranscriptAfterProcess, defaultTailClient } from '../materials/tail';
import { pushFailure } from '../pool/quotaRefusal';
import { useStorageWords } from '../storage/useSpaceStorage';
import { runOverLink } from './agent-run';
import { OperationStatus } from './OperationStatus';
import { ProcessMaterialDialog, type ProcessableMaterial } from './ProcessMaterialDialog';
import { useTeamOperation } from './useTeamOperation';

/**
 * "Process" from a row, start to finish: the tool dialog, the local run on
 * the paired agent, the operation's progress until it settles. The catalog
 * and the explorer share it (011, findings K2 — the explorer's menu had the
 * button and nothing behind it).
 */
export function MaterialProcessFlow({
  teamId,
  material,
  destinationFolderId,
  browseClient,
  onClose,
  initialTool,
  onProgress,
  onFinished
}: {
  teamId: string;
  material: ProcessableMaterial;
  destinationFolderId: string | null;
  browseClient: FolderPickerClient;
  onClose: () => void;
  initialTool?: 'compressor' | 'transcription' | 'imageEmbedding' | 'landingOptimizer';
  /** Live progress of the running operation, for a caller that mirrors it. */
  onProgress?: (info: { progress: number; state: string }) => void;
  /**
   * The material the run wrote, once it has (024, FR-078) — for a caller that
   * puts it somewhere, such as the task the run was started from.
   */
  onFinished?: (materialId: string) => void;
}) {
  const words = useStorageWords();
  const { t } = words;
  const { push } = useToasts();
  const agent = useOptionalAgent();
  const [operation, setOperation] = useState<{
    id: string;
    workflow: TeamWorkflowFlow;
    failureCode: string | null;
  } | null>(null);
  // Cancelling aborts the agent's still-running request, which then rejects.
  // That rejection is expected — the overlay already shows "canceled" — so it
  // must not surface as an error toast. Each run keeps the person's stop: it swallows
  // that run's rejection only, and ends the wait for a Soty that is away.
  const runStops = useRef<Map<string, AbortController>>(new Map());

  const start = (result: TeamProcessStartResult, input: TeamProcessStartInput) => {
    const workflow = startTeamWorkflow({
      category: material.category ?? 'other',
      cacheState: 'unknown',
      attemptNumber: 1,
      stage: 'downloading'
    });
    setOperation({ id: result.operationId, workflow, failureCode: null });
    const stop = new AbortController();
    runStops.current.set(result.operationId, stop);
    void runOverLink({
      teamId,
      operationId: result.operationId,
      signal: stop.signal,
      send: () =>
        startTeamAgentProcess({
          operationId: result.operationId,
          toolId: input.toolId,
          options: {},
          sourceGrant: result.sourceGrant,
          finalizeGrant: result.finalizeGrant
        })
    })
      .then(async outcome => {
        if (outcome.state === 'succeeded' && outcome.materialId) onFinished?.(outcome.materialId);
        // 012 (T010): a compressed or embedded copy takes the source's transcript along.
        if (outcome.state === 'succeeded') {
          await carryTranscriptAfterProcess({
            teamId,
            toolId: input.toolId,
            source: { id: material.id, name: material.name, category: material.category },
            result: { materialId: outcome.materialId, name: input.outputName },
            versionOf: input.versionOfMaterialId,
            destinationFolderId: input.destinationFolderId,
            client: defaultTailClient
          });
        }
        /*
         * A transcription is the one run that learns what language the file is
         * in, and language is a field nobody was ever going to fill five
         * hundred times by hand. It goes on the video and on the transcript
         * that came out of it; the server writes it only where there is none,
         * so a member's own choice stands, and a member without
         * `manage_metadata` simply does not record one.
         */
        if (outcome.state !== 'succeeded' || !outcome.sourceLanguage) return;
        const language = outcome.sourceLanguage;
        const targets = [material.id, outcome.materialId].filter(
          (id): id is string => typeof id === 'string'
        );
        for (const id of targets) {
          await teamApi.recordMaterialSourceLanguage(teamId, id, language).catch(() => undefined);
        }
      })
      .catch(async (cause: unknown) => {
        // A rejection from an operation the person cancelled is not a failure.
        if (stop.signal.aborted) return;
        const code = cause instanceof Error ? cause.message : 'PROCESS_FAILED';
        setOperation(current =>
          current && current.id === result.operationId ? { ...current, failureCode: code } : current
        );
        pushFailure(teamId, cause, teamErrorMessage(code, t), words, push);
        await teamApi.cancelOperation(teamId, result.operationId).catch(() => undefined);
      })
      .finally(() => runStops.current.delete(result.operationId));
  };

  if (operation) {
    return (
      <ActiveOperation
        teamId={teamId}
        operationId={operation.id}
        workflow={operation.workflow}
        localFailureCode={operation.failureCode}
        agentEnabled={agent?.teamWorkspaceAvailable === true}
        onClose={onClose}
        onRetry={() => setOperation(null)}
        onCancelIntent={() =>
          runStops.current.get(operation.id)?.abort(new Error('PROCESS_CANCELED'))
        }
        onProgress={onProgress}
      />
    );
  }
  return (
    <ProcessMaterialDialog
      teamId={teamId}
      material={material}
      destinationFolderId={destinationFolderId}
      browseClient={browseClient}
      agentAvailability={agent?.teamWorkspaceAvailability ?? 'disconnected'}
      toolContracts={agent?.toolContracts ?? {}}
      onClose={onClose}
      onStarted={start}
      initialTool={initialTool}
    />
  );
}

export function ActiveOperation({
  teamId,
  operationId,
  workflow,
  agentEnabled,
  localFailureCode = null,
  onClose,
  onRetry,
  onCancelIntent,
  onProgress
}: {
  teamId: string;
  operationId: string;
  workflow: TeamWorkflowFlow;
  agentEnabled: boolean;
  localFailureCode?: string | null;
  onClose: () => void;
  onRetry: () => void;
  /** Marks the run cancelled before aborting, so its rejection stays quiet. */
  onCancelIntent?: () => void;
  /** Reports live progress so a caller (e.g. the side card) can mirror it. */
  onProgress?: (info: { progress: number; state: string }) => void;
}) {
  const { t } = useI18n();
  const titleId = useId();
  const state = useTeamOperation({
    teamId,
    operationId,
    agentEnabled,
    workflowId: workflow.workflowId
  });
  useEffect(() => {
    const operation = state.operation;
    if (!operation || !['succeeded', 'failed', 'canceled'].includes(operation.state)) return;
    completeTeamWorkflow(workflow, {
      outcome:
        operation.state === 'succeeded'
          ? 'success'
          : operation.state === 'canceled'
            ? 'cancelled'
            : 'failure',
      retryable: operation.retryable,
      stage: operationStage(operation.stage)
    });
  }, [state.operation, workflow]);
  useEffect(() => {
    const operation = state.operation;
    if (!operation || !onProgress) return;
    const localValue = state.localProgress?.progress;
    const progress = Math.max(
      operation.progress,
      typeof localValue === 'number' && Number.isFinite(localValue) ? localValue : 0
    );
    onProgress({ progress, state: operation.state });
  }, [state.operation, state.localProgress, onProgress]);
  const canClose =
    localFailureCode !== null ||
    (state.operation !== null && !['pending', 'running'].includes(state.operation.state)) ||
    Boolean(state.error);
  return (
    <Modal
      labelledBy={titleId}
      className="team-operation-overlay"
      onClose={canClose ? onClose : undefined}
      closeOnBackdrop={canClose}
      closeOnEscape={canClose}
    >
      <h3 id={titleId}>{t('teamOperationProgressLabel')}</h3>
      {state.error && (
        <Alert color="error" variant="soft" live="alert">
          {teamErrorMessage(state.error, t)}
        </Alert>
      )}
      {state.operation ? (
        <OperationStatus
          operation={state.operation}
          localProgress={state.localProgress}
          localFailureCode={localFailureCode}
          onCancel={async () => {
            onCancelIntent?.();
            await state.cancel();
          }}
          onRetry={onRetry}
        />
      ) : !state.error ? (
        <p aria-live="polite">{t('teamOperationLoading')}</p>
      ) : null}
      {canClose && (
        <Button type="button" variant="ghost" onClick={onClose}>
          {t('teamOperationClose')}
        </Button>
      )}
    </Modal>
  );
}

export function operationStage(stage: string | null): TeamAnalyticsStage {
  return ['finding', 'previewing', 'downloading', 'processing', 'uploading', 'finalizing'].includes(
    stage ?? ''
  )
    ? (stage as TeamAnalyticsStage)
    : 'processing';
}

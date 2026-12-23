// @vitest-environment jsdom
import { readFile } from 'node:fs/promises';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { analyticsEventNames, sanitizeAnalyticsProperties } from '../apps/web/src/analytics/events';
import {
  ProductAnalytics,
  completeTeamFileAttempt,
  completeTeamWorkflow,
  startTeamFileAttempt,
  startTeamWorkflow,
  teamAnalyticsSizeBucket,
  trackTeamWorkspaceSession,
  type PendingAnalyticsEvent
} from '../apps/web/src/analytics/service';
import { PRODUCT_SESSION_IDLE_MS, productSessionId } from '../apps/web/src/analytics/session';
import {
  jobTransitionEventNames,
  safeCompressionProperties
} from '../apps/web/src/analytics/compression';
import { toolJobActivityEvents } from '../apps/web/src/analytics/tools';
import { makeJob } from './helpers';

class MemoryStorage implements Storage {
  private values = new Map<string, string>();
  get length() {
    return this.values.size;
  }
  clear() {
    this.values.clear();
  }
  getItem(key: string) {
    return this.values.get(key) ?? null;
  }
  key(index: number) {
    return [...this.values.keys()][index] ?? null;
  }
  removeItem(key: string) {
    this.values.delete(key);
  }
  setItem(key: string, value: string) {
    this.values.set(key, value);
  }
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('privacy-minimized analytics', () => {
  it('uses an explicit event allowlist', () => {
    expect(analyticsEventNames).toContain('compression_completed');
    expect(analyticsEventNames).toContain('marketing_consent_changed');
    expect(analyticsEventNames).toContain('support_feedback_started');
    expect(analyticsEventNames).not.toContain('compression_progress');
    expect(analyticsEventNames).not.toContain('file_opened');
  });

  it('keeps only validated aggregate properties and drops personal file data', () => {
    expect(
      sanitizeAnalyticsProperties({
        video_count: 3,
        total_input_bytes: 50_000,
        mode: 'optimal',
        image_embedding: true,
        file_name: 'private.mov',
        inputPath: '/Users/person/private.mov',
        ffmpeg_command: 'ffmpeg /Users/person/private.mov',
        error_category: '/Users/person/private.mov'
      })
    ).toEqual({
      video_count: 3,
      total_input_bytes: 50_000,
      mode: 'optimal',
      image_embedding: true
    });
  });

  it('preserves typed share and surface through the delivery sanitizer', async () => {
    const sender = vi.fn(async (events: PendingAnalyticsEvent[]) => ({
      acceptedEventIds: events.map(event => event.event_id)
    }));
    const service = new ProductAnalytics(sender, new MemoryStorage());
    service.setUser('11111111-1111-4111-8111-111111111111');
    const flow = startTeamFileAttempt(
      {
        action: 'share',
        surface: 'catalog_manager',
        storageKind: 'shared_drive',
        sizeBucket: 'tiny'
      },
      { tracker: service }
    );
    completeTeamFileAttempt(flow, { outcome: 'success', retryable: false }, { tracker: service });
    await service.flush();
    const events = sender.mock.calls[0][0];
    expect(events).toHaveLength(2);
    expect(events[1]).toMatchObject({
      attempt_id: flow.attemptId,
      properties: { action: 'share', file_surface: 'catalog_manager', outcome: 'success' }
    });
  });

  it('suppresses an old file terminal after the analytics actor changes', async () => {
    const sender = vi.fn(async (events: PendingAnalyticsEvent[]) => ({
      acceptedEventIds: events.map(event => event.event_id)
    }));
    const service = new ProductAnalytics(sender, new MemoryStorage());
    service.setUser('11111111-1111-4111-8111-111111111111');
    const flow = startTeamFileAttempt(
      { action: 'download', storageKind: 'my_drive', sizeBucket: 'tiny' },
      { tracker: service }
    );
    service.setUser('22222222-2222-4222-8222-222222222222');
    completeTeamFileAttempt(
      flow,
      { outcome: 'success', delivery: 'agent_saved', retryable: false },
      { tracker: service }
    );
    await service.flush();
    expect(
      sender.mock.calls
        .flatMap(([events]) => events)
        .filter(event => event.attempt_id === flow.attemptId)
    ).toHaveLength(0);
  });

  it('keeps the file lifecycle callable when diagnostic tracking throws', () => {
    const tracker = {
      track: vi.fn(() => {
        throw new Error('offline diagnostics');
      })
    };
    const flow = startTeamFileAttempt(
      { action: 'share', storageKind: 'my_drive', sizeBucket: 'tiny' },
      { tracker }
    );
    expect(() =>
      completeTeamFileAttempt(flow, { outcome: 'success', retryable: false }, { tracker })
    ).not.toThrow();
    expect(flow.completed).toBe(true);
  });

  it('emits content-free file attempt and processing workflow lifecycles', async () => {
    const sender = vi.fn(async (events: PendingAnalyticsEvent[]) => ({
      acceptedEventIds: events.map(event => event.event_id)
    }));
    const service = new ProductAnalytics(sender, new MemoryStorage());
    service.setUser('11111111-1111-4111-8111-111111111111');

    const fileAttempt = startTeamFileAttempt(
      {
        action: 'download',
        storageKind: 'shared_drive',
        sizeBucket: 'agent',
        cacheState: 'cold',
        attemptNumber: 2,
        stage: 'downloading'
      },
      { now: 1_000, tracker: service }
    );
    completeTeamFileAttempt(
      fileAttempt,
      { outcome: 'failure', retryable: true, stage: 'downloading' },
      { now: 1_375, tracker: service }
    );

    const workflow = startTeamWorkflow(
      {
        category: 'video',
        cacheState: 'warm',
        attemptNumber: 1,
        stage: 'downloading'
      },
      { now: 2_000, tracker: service }
    );
    completeTeamWorkflow(
      workflow,
      { outcome: 'success', retryable: false, stage: 'finalizing' },
      { now: 2_900, tracker: service }
    );

    await service.flush();

    const delivered = sender.mock.calls[0][0];
    expect(delivered.map(event => event.event_name)).toEqual([
      'team_file_attempt_started',
      'team_file_attempt_completed',
      'team_workflow_started',
      'team_workflow_completed'
    ]);
    // 031 — `attempt_id` rides in the envelope column, like flow_id/run_id.
    expect(delivered[1].attempt_id).toBe(fileAttempt.attemptId);
    expect(delivered[1].properties).toEqual({
      action: 'download',
      file_surface: 'material',
      storage_kind: 'shared_drive',
      size_bucket: 'agent',
      cache_state: 'cold',
      attempt_number: 2,
      duration_ms: 375,
      stage: 'downloading',
      outcome: 'failure',
      retryable: true,
      production_completed: false
    });
    expect(delivered[3].properties).toEqual({
      workflow_id: workflow.workflowId,
      category: 'video',
      cache_state: 'warm',
      attempt_number: 1,
      duration_ms: 900,
      stage: 'finalizing',
      outcome: 'success',
      retryable: false,
      production_completed: true
    });
    expect(fileAttempt.attemptId).toMatch(/^[0-9a-f-]{36}$/i);
    expect(workflow.workflowId).toMatch(/^[0-9a-f-]{36}$/i);
    expect(JSON.stringify(delivered.map(event => event.properties))).not.toMatch(
      /team_id|material_id|drive_id|file_name|filename|path|content|metadata|provider|grant|ticket|session/i
    );
  });

  it('maps byte counts to stable non-identifying size buckets', () => {
    expect(teamAnalyticsSizeBucket(512 * 1024)).toBe('tiny');
    expect(teamAnalyticsSizeBucket(8 * 1024 * 1024)).toBe('small');
    expect(teamAnalyticsSizeBucket(24 * 1024 * 1024)).toBe('medium');
    expect(teamAnalyticsSizeBucket(80 * 1024 * 1024)).toBe('large');
    expect(teamAnalyticsSizeBucket(101 * 1024 * 1024)).toBe('agent');
    expect(teamAnalyticsSizeBucket(null)).toBe('agent');
  });

  it('emits a content-free workspace-session denominator', async () => {
    const sender = vi.fn(async (events: PendingAnalyticsEvent[]) => ({
      acceptedEventIds: events.map(event => event.event_id)
    }));
    const service = new ProductAnalytics(sender, new MemoryStorage());
    service.setUser('11111111-1111-4111-8111-111111111111');

    trackTeamWorkspaceSession(service);
    await service.flush();

    expect(sender.mock.calls[0][0]).toMatchObject([
      { event_name: 'team_workspace_session', properties: { workspace_session: true } }
    ]);
  });

  it('does not emit analytics for progress-only state changes', () => {
    const previous = makeJob('job', 'processing', { progress: 10 });
    const current = { ...previous, progress: 75 };
    expect(jobTransitionEventNames(previous, current)).toEqual([]);
    expect(jobTransitionEventNames(previous, { ...current, status: 'completed' })).toEqual([
      'compression_completed'
    ]);
  });

  it('reports a cancelled compression under the tool-neutral name', () => {
    const previous = makeJob('job', 'processing');
    expect(jobTransitionEventNames(previous, { ...previous, status: 'cancelled' })).toEqual([
      'operation_cancelled'
    ]);
    // Reported once, not on every later snapshot of an already cancelled job.
    const cancelled = makeJob('job', 'cancelled');
    expect(jobTransitionEventNames(cancelled, { ...cancelled, progress: 100 })).toEqual([]);
  });

  it('builds aggregate compression properties without names or paths', () => {
    const properties = safeCompressionProperties(
      makeJob('secret-file', 'completed', {
        fileName: 'customer-private.mov',
        inputPath: '/Users/customer/customer-private.mov',
        originalSize: 1000,
        finalSize: 600,
        startedAt: 100,
        finishedAt: 600
      })
    );
    expect(properties).toMatchObject({
      video_count: 1,
      total_input_bytes: 1000,
      total_output_bytes: 600,
      saving_percent: 40,
      processing_duration_ms: 500
    });
    expect(JSON.stringify(properties)).not.toMatch(/customer|private\.mov|\/Users/);
  });

  it('builds one privacy-safe lifecycle for non-team tool queues', () => {
    const events = toolJobActivityEvents(
      'transcription',
      [
        { id: 'private-name.mov', status: 'ready' },
        { id: '/Users/person/secret.wav', status: 'processing' }
      ],
      [
        { id: 'private-name.mov', status: 'processing' },
        { id: '/Users/person/secret.wav', status: 'completed' },
        { id: 'new-private-file.mp3', status: 'ready' }
      ],
      {
        started: ['queued', 'processing'],
        completed: ['completed'],
        failed: ['failed'],
        cancelled: ['cancelled']
      }
    );

    expect(events).toEqual([
      {
        name: 'input_add_completed',
        properties: {
          tool_identifier: 'transcription',
          flow_step: 'transcription_original',
          file_count: 1
        }
      },
      {
        name: 'operation_started',
        properties: {
          tool_identifier: 'transcription',
          flow_step: 'transcription_original',
          file_count: 1
        }
      },
      {
        name: 'operation_completed',
        properties: {
          tool_identifier: 'transcription',
          flow_step: 'transcription_original',
          file_count: 1,
          success: true,
          outcome: 'success'
        }
      }
    ]);
    expect(JSON.stringify(events)).not.toMatch(/private|secret|Users/);
  });

  it('keeps every declared standalone tool identifier', () => {
    for (const tool_identifier of [
      'compressor',
      'landing-optimizer',
      'landing-preview',
      'transcription',
      'stitcher',
      'two-factor',
      'landing-editor'
    ]) {
      expect(sanitizeAnalyticsProperties({ tool_identifier })).toEqual({ tool_identifier });
    }
  });

  it('uses a random session UUID and renews it only after long inactivity', () => {
    const storage = new MemoryStorage();
    const first = productSessionId(1000, storage);
    const same = productSessionId(1000 + PRODUCT_SESSION_IDLE_MS - 1, storage);
    const renewed = productSessionId(1000 + PRODUCT_SESSION_IDLE_MS * 2, storage);
    expect(same).toBe(first);
    expect(renewed).not.toBe(first);
    expect(first).toMatch(/^[0-9a-f-]{36}$/i);
  });

  it('never blocks the product when delivery fails and stops retrying', async () => {
    const storage = new MemoryStorage();
    const sender = vi.fn().mockResolvedValue(false);
    const service = new ProductAnalytics(sender, storage);
    service.setUser('11111111-1111-4111-8111-111111111111');
    expect(() => service.track('home_viewed', {})).not.toThrow();
    await service.flush();
    await service.flush();
    await service.flush();
    expect(sender).toHaveBeenCalledTimes(3);
    expect(service.pendingCount()).toBe(0);
  });

  it('removes accepted events and counts a rejected sibling instead of retrying it', async () => {
    const storage = new MemoryStorage();
    const sender = vi.fn(async (events: PendingAnalyticsEvent[]) => ({
      acceptedEventIds: [events[0].event_id]
    }));
    const service = new ProductAnalytics(sender, storage);
    service.setUser('11111111-1111-4111-8111-111111111111');
    service.track('home_viewed', {});
    service.track('tool_opened', { tool_identifier: 'compressor' });

    await service.flush();

    // 031 FR-049 — a server rejection is deterministic: the event is dropped,
    // counted by name, and the loss is queued as a report in the same flush.
    expect(service.pendingCount()).toBe(1);
    const queued = JSON.parse(storage.getItem('wishly.analytics.queue.v2') ?? '[]');
    expect(queued).toMatchObject([
      { event_name: 'analytics_delivery_report', properties: { rejected_count: 1 } }
    ]);
  });

  it('routes flow and run UUIDs in the event envelope instead of properties', async () => {
    const runId = '33333333-3333-4333-8333-333333333333';
    const flowId = '44444444-4444-4444-8444-444444444444';
    const sender = vi.fn(async (events: PendingAnalyticsEvent[]) => ({
      acceptedEventIds: events.map(event => event.event_id)
    }));
    const service = new ProductAnalytics(sender, new MemoryStorage());
    service.setUser('11111111-1111-4111-8111-111111111111');
    service.track('compression_started', {
      run_id: runId,
      flow_id: flowId,
      tool_identifier: 'compressor',
      video_count: 1
    });

    await service.flush();

    const delivered = sender.mock.calls[0][0][0];
    expect(delivered).toMatchObject({ run_id: runId, flow_id: flowId });
    expect(delivered.properties).toEqual({ tool_identifier: 'compressor', video_count: 1 });
  });

  it('bounds the offline queue instead of storing unlimited events', () => {
    const service = new ProductAnalytics(vi.fn().mockResolvedValue(true), new MemoryStorage());
    service.setUser('11111111-1111-4111-8111-111111111111');
    for (let index = 0; index < 80; index += 1) service.track('home_viewed', {});
    expect(service.pendingCount()).toBeLessThanOrEqual(60);
  });

  it('re-sanitizes browser-queued records before they can be retried', () => {
    const storage = new MemoryStorage();
    storage.setItem(
      'wishly.analytics.queue.v1',
      JSON.stringify([
        {
          event_name: 'compression_completed',
          user_id: '11111111-1111-4111-8111-111111111111',
          session_id: '22222222-2222-4222-8222-222222222222',
          tool: 'private.mov',
          properties: { total_input_bytes: 10, file_name: 'private.mov' },
          app_version: 'tampered',
          agent_version: 'v1',
          locale: 'en',
          platform: 'macos',
          attempts: 0
        }
      ])
    );
    const service = new ProductAnalytics(vi.fn().mockResolvedValue(true), storage);
    const saved = storage.getItem('wishly.analytics.queue.v1') ?? '';
    expect(saved).not.toContain('file_name');
    expect(saved).not.toContain('private.mov');
    expect(service.pendingCount()).toBe(0);
  });

  it('never delivers a queued event under a different signed-in identity', () => {
    const storage = new MemoryStorage();
    storage.setItem(
      'wishly.analytics.queue.v1',
      JSON.stringify([
        {
          event_name: 'home_viewed',
          user_id: '11111111-1111-4111-8111-111111111111',
          session_id: '22222222-2222-4222-8222-222222222222',
          tool: null,
          properties: {},
          app_version: 'test',
          agent_version: null,
          locale: 'en',
          platform: 'macos',
          attempts: 0
        }
      ])
    );
    const service = new ProductAnalytics(vi.fn().mockResolvedValue(true), storage);
    service.setUser('33333333-3333-4333-8333-333333333333');
    expect(service.pendingCount()).toBe(0);
  });

  it('keeps the corrective ingestion migration free of the OUT-parameter conflict', async () => {
    const migration = await readFile(
      'supabase/migrations/20260721113000_fix_analytics_ingestion.sql',
      'utf8'
    );
    const executableSql = migration.replace(/--.*$/gm, '');
    expect(migration).toContain("v_properties := v_properties - 'flow_id' - 'run_id'");
    expect(executableSql).toMatch(/alter column event_id set default gen_random_uuid\(\)/i);
    expect(executableSql).toMatch(/alter column occurred_at set default now\(\)/i);
    expect(executableSql).toMatch(/on conflict do nothing/i);
    expect(executableSql).not.toMatch(/on conflict\s*\(\s*event_id\s*\)/i);
  });
});

it.each(['browser_handoff', 'agent_saved'] as const)(
  'separates %s from proven file production',
  delivery => {
    const track = vi.fn();
    const flow = startTeamFileAttempt(
      { action: 'download', storageKind: 'unknown', sizeBucket: 'tiny' },
      { tracker: { track } }
    );
    completeTeamFileAttempt(
      flow,
      { outcome: 'success', retryable: false, delivery },
      { tracker: { track } }
    );
    expect(track.mock.calls.at(-1)?.[1]).toMatchObject({
      file_delivery: delivery,
      production_completed: delivery === 'agent_saved'
    });
  }
);

it('keeps team workflow telemetry failures out of the product operation', () => {
  const tracker = {
    track: vi.fn(() => {
      throw Error('TELEMETRY_UNAVAILABLE');
    })
  };
  let flow!: ReturnType<typeof startTeamWorkflow>;
  expect(() => {
    flow = startTeamWorkflow({ category: 'video' }, { tracker });
  }).not.toThrow();
  expect(() =>
    completeTeamWorkflow(flow, { outcome: 'success', retryable: false }, { tracker })
  ).not.toThrow();
  expect(flow.completed).toBe(true);
});
it('does not attribute a late team workflow terminal to a replacement actor', () => {
  let actor = '11111111-1111-4111-8111-111111111111';
  const tracker = { track: vi.fn(), journalContext: () => ({ userId: actor }) };
  const flow = startTeamWorkflow({ category: 'video' }, { tracker });
  actor = '22222222-2222-4222-8222-222222222222';
  completeTeamWorkflow(flow, { outcome: 'success', retryable: false }, { tracker });
  expect(tracker.track).toHaveBeenCalledOnce();
  expect(flow.completed).toBe(true);
});

/**
 * The voiceover's transcript in the space, both ways.
 *
 * Reuse: inserts need every word with its time. The space keeps a video's transcript as a
 * companion file, and only a timed one (.srt, .vtt) can stand in for listening; a plain .txt,
 * which is what the space's own Transcribe makes, has the words without their times, so it is
 * never offered. Its cues are read here and each cue's time is shared among its words.
 *
 * Saving: a transcription made here goes into the space as the space's Transcribe makes one
 * (the explorer's queue, team/explorer/useAgentQueue.ts): a transcription run of the video,
 * which the space links to it, retiring the one before, named after the video. The run listens
 * on this computer itself: the space keeps the run's own text.
 */

import type { InsertWord } from '@video-compressor/shared';
import { startTeamAgentProcess } from '../api/client';
import { spaceMaterialUrl, spaceStorageApi } from '../api/space-storage';
import { teamApi } from '../api/team';
import { FormField, SegmentedControl } from '../components/ui/index';
import { useI18n } from '../i18n';
import type { VoiceoverAnalysis } from './api';
import { browserVideoFacts } from './library';

/** A video's transcript in the space; `timed` when it can stand in for listening. */
export interface SpaceTranscript {
  id: string;
  timed: boolean;
}

export async function voiceTranscript(
  teamId: string,
  videoId: string
): Promise<SpaceTranscript | null> {
  const found = await teamApi.getTranscriptCompanion(teamId, videoId);
  return found && { id: found.id, timed: found.hasText && /\.(srt|vtt)$/iu.test(found.name) };
}

const stamp = (text = '') => {
  const part = /(?:(\d+):)?(\d\d?):(\d\d)[.,](\d{3})/u.exec(text);
  return part
    ? ((Number(part[1] ?? 0) * 60 + Number(part[2])) * 60 + Number(part[3])) * 1000 +
        Number(part[4])
    : NaN;
};

/** The words of an .srt or .vtt, each cue's time shared among its words by their length. */
export function timedWords(text: string): InsertWord[] {
  const words: InsertWord[] = [];
  for (const cue of text.replace(/\r/gu, '').split(/\n\s*\n/u)) {
    const lines = cue.split('\n');
    const at = lines.findIndex(line => line.includes('-->'));
    const [start, end] = (lines[at] ?? '').split('-->').map(stamp);
    const tokens = lines
      .slice(at + 1)
      .join(' ')
      .replace(/<[^>]*>/gu, '')
      .split(/\s+/u)
      .filter(Boolean);
    if (at < 0 || !(end > start) || tokens.length === 0) continue;
    const step = (end - start) / tokens.join('').length;
    let from = start;
    for (const token of tokens) {
      const to = from + step * token.length;
      words.push({ text: token, startMs: Math.round(from), endMs: Math.round(to) });
      from = to;
    }
  }
  return words;
}

/**
 * What the reading step knows of the voiceover: from its timed transcript when there is one and
 * it was not asked to listen again, otherwise from `listen`. `save` says the transcription made
 * here belongs in the space: the video had none, or the person asked for it again.
 */
export async function voiceAnalysis(input: {
  teamId: string;
  voiceUrl: string;
  /** undefined: not known yet, so nothing is replaced. */
  transcript: SpaceTranscript | null | undefined;
  fresh: boolean;
  listen: () => Promise<VoiceoverAnalysis>;
  signal: AbortSignal;
}): Promise<{ analysis: VoiceoverAnalysis; save: boolean }> {
  const { transcript, fresh, signal } = input;
  if (!transcript?.timed || fresh)
    return { analysis: await input.listen(), save: transcript === null || fresh };
  const [file, facts] = await Promise.all([
    spaceMaterialUrl({ teamId: input.teamId, materialId: transcript.id }),
    browserVideoFacts(input.voiceUrl, signal)
  ]);
  const words = timedWords(await (await fetch(file.url, { signal })).text());
  if (!facts?.width) throw new Error('INSERTS_SOURCE_NOT_VIDEO');
  if (words.length === 0) throw new Error('INSERTS_ANALYZE_FAILED');
  return {
    analysis: {
      ...facts,
      durationMs: Math.round(facts.durationMs),
      frameRate: 30,
      hasAudio: true,
      language: null,
      words
    },
    save: false
  };
}

/** The space's Transcribe of one video, as its queue runs it; resolves once it is saved. */
export async function saveVoiceTranscript(
  teamId: string,
  video: { id: string; name: string },
  contract: number
) {
  const [row] = await spaceStorageApi.readMaterials(teamId, [video.id]);
  const outputName = `${video.name.replace(/\.[^.]+$/u, '')}.txt`;
  // A video at the space root has no parent row; the run still needs the root folder's id.
  const destinationFolderId = row?.parentMaterialId ?? (await teamApi.spaceRoot(teamId));
  if (!destinationFolderId) throw new Error('INVALID_INPUT');
  const run = await teamApi.startProcess({
    teamId,
    materialId: video.id,
    toolId: 'transcription',
    optionsSummary: {},
    destinationFolderId,
    outputName,
    conflictMode: 'keep_both',
    idempotencyKey: crypto.randomUUID(),
    agentContractVersion: 1,
    toolContractVersion: contract
  });
  const done = await startTeamAgentProcess({
    operationId: run.operationId,
    toolId: 'transcription',
    options: {},
    sourceGrant: run.sourceGrant,
    finalizeGrant: run.finalizeGrant
  });
  if (done.state !== 'succeeded') throw new Error('PROCESS_FAILED');
  // Named after its video the second time too, as the queue does: the one it replaces held it.
  if (done.materialId)
    await teamApi
      .renameMaterial({
        teamId,
        materialId: done.materialId,
        newName: outputName,
        conflictMode: 'cancel',
        idempotencyKey: crypto.randomUUID()
      })
      .catch(() => undefined);
}

/** Shown only for a voiceover whose transcript can stand in for listening. */
export function TranscriptChoice({
  transcript,
  fresh,
  onChange
}: {
  transcript: SpaceTranscript | null | undefined;
  fresh: boolean;
  onChange: (fresh: boolean) => void;
}) {
  const { t } = useI18n();
  if (!transcript?.timed) return null;
  return (
    <FormField label={t('teamTranscriptSection')}>
      <SegmentedControl
        label={t('teamTranscriptSection')}
        value={fresh ? 'fresh' : 'reuse'}
        options={[
          { value: 'reuse', label: t('insertsTranscriptReuse') },
          { value: 'fresh', label: t('transcriptionRepeat') }
        ]}
        onChange={value => onChange(value === 'fresh')}
      />
    </FormField>
  );
}

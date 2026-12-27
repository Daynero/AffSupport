import {
  parseSpaceFolderBoard,
  parseSpaceFolderPass,
  SPACE_FOLDER_CHANNEL,
  SPACE_FOLDER_ROUTES,
  type SpaceFolderBoard,
  type SpaceFolderCommand,
  type SpaceFolderConnect,
  type SpaceFolderPass,
  type SpaceFolderPrepare
} from '@video-compressor/shared';
import { useState } from 'react';
import { useOptionalAgentStatus } from '../../AgentContext';
import { requestBody } from '../../api/client';
import { useAgentEventStream } from '../../api/useAgentEventStream';
import { SpaceFolderServerError } from './access';

/** The host answers within 6 s; the rest is the way there and back. */
const ANSWER_MS = 10_000;

/** What went wrong, by its own code: of the server, of the program, or of the way to it. */
export function codeOf(error: unknown): string {
  const code =
    error instanceof SpaceFolderServerError
      ? error.code
      : error instanceof Error
        ? error.message
        : '';
  return /^[A-Z][A-Z0-9_]{1,63}$/u.test(code) ? code : 'UNKNOWN';
}

/** The host did not confirm in time: the same request may be sent once more. */
async function twice<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (codeOf(error) !== 'SPACE_FOLDER_NO_ANSWER') throw error;
    return run();
  }
}

const ask = <T>(route: string, body: unknown) =>
  twice(() => requestBody<T>(route, body, 'POST', AbortSignal.timeout(ANSWER_MS)));

export async function prepareFolder(input: SpaceFolderPrepare): Promise<SpaceFolderPass> {
  const pass = parseSpaceFolderPass(await ask<unknown>(SPACE_FOLDER_ROUTES.prepare, input));
  if (!pass) throw new Error('INVALID_RESPONSE');
  return pass;
}

export async function connectFolder(input: SpaceFolderConnect): Promise<void> {
  await ask(SPACE_FOLDER_ROUTES.connect, input);
}

export async function commandFolder(command: SpaceFolderCommand): Promise<void> {
  await ask(SPACE_FOLDER_ROUTES.command, command);
}

/** What the program says of its folders. `seq` grows with every word of it. */
export interface HeardBoard {
  board: SpaceFolderBoard;
  seq: number;
}

/** `null` until the program has spoken: that is «not known», and not «no folder». */
export function useFolderBoard(): HeardBoard | null {
  const status = useOptionalAgentStatus();
  const [heard, setHeard] = useState<HeardBoard | null>(null);
  useAgentEventStream<unknown>({
    url: null,
    channel: SPACE_FOLDER_CHANNEL,
    multiplexed: Boolean(status?.capabilities.includes('event-stream')),
    enabled: true,
    onMessage: event => {
      const board = parseSpaceFolderBoard(event);
      if (board) setHeard(before => ({ board, seq: (before?.seq ?? 0) + 1 }));
    }
  });
  return heard;
}

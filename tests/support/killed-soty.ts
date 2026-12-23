import { copyFile, mkdtemp, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { cleaningName } from '../../apps/agent/src/files/strip-metadata.js';
import { TeamDownloadBridge } from '../../apps/agent/src/team-bridge/download.js';
import { TeamOperationEvents } from '../../apps/agent/src/team-bridge/events.js';
import { TeamProcessBridge } from '../../apps/agent/src/team-bridge/process.js';
import { RunJournal } from '../../apps/agent/src/team-bridge/run-journal.js';
import type { TeamSourceDownloadRequest } from '../../apps/agent/src/team-bridge/transfer.js';

/**
 * A process of its own with Soty's bridges in it, for a test that kills it for real. It says
 * where it is on the first line of its output, and then waits to be killed.
 */
const [at, journalRoot, destination] = process.argv.slice(2) as [string, string, string];
const forever = () => new Promise<never>(() => setInterval(() => undefined, 60_000));
const reached = async (what: string) => {
  process.stdout.write(`${what}\n`);
  return forever();
};

async function main() {
  const workspace = await mkdtemp(path.join(os.tmpdir(), 'soty-team-process-'));
  const file = path.join(workspace, 'source.mp4');
  await writeFile(file, 'downloaded');
  const journal = await RunJournal.open(journalRoot);
  const transfer = {
    downloadSource: async (request: TeamSourceDownloadRequest) => {
      await request.onWorkspace?.(workspace);
      if (at === 'downloading') await reached(workspace);
      return {
        workspace,
        file,
        sizeBytes: 10,
        sourceVersion: '1',
        sourceChecksum: null,
        cleanup: async () => undefined
      };
    },
    uploadResult: forever
  };
  const grant = (purpose: 'process_input' | 'finalize' | 'download_range') => ({
    ticket: `opaque-${purpose}-ticket-with-enough-entropy`,
    purpose,
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
    maxRangeBytes: 10,
    maxUses: 1
  });

  if (at === 'encoding') {
    const bridge = new TeamProcessBridge({
      transfer,
      delegates: { compressor: () => reached(workspace) },
      events: new TeamOperationEvents(),
      journal
    });
    await bridge.process(
      {
        operationId: 'run-1',
        toolId: 'compressor',
        options: {},
        sourceGrant: grant('process_input'),
        finalizeGrant: grant('finalize'),
        transferUrl: 'https://project.supabase.co/functions/v1/drive-transfer/range',
        cloudBaseUrl: 'https://project.supabase.co/functions/v1/drive-ops',
        retryOf: null
      },
      { page: true }
    );
  } else {
    // The file is in its place, and the line that says so never reached the disk.
    if (at === 'placed') journal.end = () => reached(workspace);
    const bridge = new TeamDownloadBridge({
      transfer,
      reveal: () => undefined,
      stripMetadata: async copy => {
        if (at !== 'cleaning') return;
        // The clean copy is written beside the file before it takes its place.
        await copyFile(copy, cleaningName(copy));
        await reached(workspace);
      },
      journal
    });
    await bridge.download({
      operationId: 'run-1',
      transferUrl: 'https://project.supabase.co/functions/v1/drive-transfer/range',
      transferGrant: grant('download_range'),
      fileName: 'clip.mp4',
      destination,
      retryOf: null
    });
    await reached(workspace);
  }
}

void main();

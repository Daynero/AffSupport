/** What a tool may need besides the database: the storage of files and its journal. */
import type { SpaceStorageJournalEntry } from '../_shared/space-storage-journal.ts';
import type { SpaceReadGrantConfig } from '../space-storage/read.ts';
import type { SpaceUploadBucket } from '../space-storage/uploads.ts';

export interface ToolServices {
  /** Null until the storage of this environment is configured. */
  bucket: () => SpaceUploadBucket | null;
  links: () => Promise<SpaceReadGrantConfig | null>;
  journal: (entry: SpaceStorageJournalEntry) => Promise<unknown>;
  build: string;
  /** How a tool waits for a file that is being prepared. */
  pause?: (ms: number) => Promise<unknown>;
}

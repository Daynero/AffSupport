type EmptyState = 'uploading' | 'syncing' | 'unchecked' | undefined;

/*
 * Why the open folder's contents are not yet the whole story, and what its empty state says
 * then: a Drive scan running, an upload still landing, or a folder never indexed.
 */
export function folderContentsState({
  syncRunning,
  uploadingThisFolder,
  unindexed
}: {
  syncRunning: boolean;
  uploadingThisFolder: boolean;
  unindexed: boolean;
}): { contentsPending: boolean; emptyState: EmptyState } {
  const emptyState: EmptyState = uploadingThisFolder
    ? 'uploading'
    : syncRunning
      ? 'syncing'
      : unindexed
        ? 'unchecked'
        : undefined;
  return { contentsPending: syncRunning || uploadingThisFolder || unindexed, emptyState };
}

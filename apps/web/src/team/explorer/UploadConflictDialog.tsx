/**
 * What to do about a file whose name the folder already has.
 *
 * A drop used to answer this by itself — silently keeping both under a
 * "(2)" — or, when the catalogue and the drive disagreed, by refusing with
 * "that name is taken". Neither is the person's decision to lose: the same
 * name usually means a newer cut of the same thing, and replacing it is what
 * they came to do.
 *
 * "Replace" is a new version of the material that is already there, not an
 * overwrite: the file keeps its place, its tags and its history, and the
 * previous cut stays reachable.
 */

import { useState } from 'react';
import { Modal } from '../../components/Modal';
import { Button, Checkbox } from '../../components/ui/index';
import { useI18n } from '../../i18n';

export type UploadConflictChoice = 'replace' | 'keep_both' | 'skip';

export interface UploadConflictRequest {
  fileName: string;
  /** The material already carrying that name; the replace target. */
  existingMaterialId: string;
  /** How many files of this drop are still waiting behind this one. */
  remaining: number;
  /**
   * A dropped folder rather than a file (owner, 2026-12-04). Its answers read
   * differently: "replace" there means merge into the folder already here —
   * nothing is replaced, the files inside are asked about one by one.
   */
  subject?: 'folder';
}

export function UploadConflictDialog({
  request,
  onChoose,
  canReplace = true
}: {
  request: UploadConflictRequest;
  onChoose: (choice: UploadConflictChoice, forRest: boolean) => void;
  /**
   * Soty storage keeps no versions of a file yet (owner, 2026-12-04, found clicking through
   * next): "Replace" there was offered and then refused with "invalid input". Without it the
   * file's choice is keep both — the primary — or skip.
   */
  canReplace?: boolean;
}) {
  const { t } = useI18n();
  const [forRest, setForRest] = useState(false);
  const titleId = 'team-upload-conflict-title';
  const folder = request.subject === 'folder';

  return (
    <Modal
      labelledBy={titleId}
      size="sm"
      onClose={() => onChoose('skip', false)}
      closeLabel={t('teamClose')}
    >
      <h2 id={titleId}>
        {t(folder ? 'teamUploadFolderConflictTitle' : 'teamUploadConflictTitle', {
          name: request.fileName
        })}
      </h2>
      <p>
        {folder
          ? t('teamUploadFolderConflictBody', { name: request.fileName })
          : t(canReplace ? 'teamUploadConflictBody' : 'teamUploadConflictBodyNoReplace')}
      </p>
      {/* Only when there is a rest to apply it to. */}
      {request.remaining > 0 && (
        <Checkbox
          className="team-upload-conflict-rest"
          label={t(folder ? 'teamUploadFolderConflictForRest' : 'teamUploadConflictForRest', {
            count: request.remaining
          })}
          checked={forRest}
          onChange={setForRest}
        />
      )}
      {/* The one primary last, where reading ends (docs/DESIGN.md) — it stood first.
          A folder's primary is "keep both": dropping it again is a new folder, like Drive. */}
      {folder ? (
        <div className="team-dialog-actions">
          <Button color="neutral" variant="ghost" onClick={() => onChoose('skip', forRest)}>
            {t('teamUploadFolderConflictSkip')}
          </Button>
          <Button color="neutral" variant="outline" onClick={() => onChoose('replace', forRest)}>
            {t('teamUploadFolderConflictMerge')}
          </Button>
          <Button color="primary" variant="solid" onClick={() => onChoose('keep_both', forRest)}>
            {t('teamUploadFolderConflictKeepBoth')}
          </Button>
        </div>
      ) : (
        <div className="team-dialog-actions">
          <Button color="neutral" variant="ghost" onClick={() => onChoose('skip', forRest)}>
            {t('teamUploadConflictSkip')}
          </Button>
          <Button
            color={canReplace ? 'neutral' : 'primary'}
            variant={canReplace ? 'outline' : 'solid'}
            onClick={() => onChoose('keep_both', forRest)}
          >
            {t('teamUploadConflictKeepBoth')}
          </Button>
          {canReplace && (
            <Button color="primary" variant="solid" onClick={() => onChoose('replace', forRest)}>
              {t('teamUploadConflictReplace')}
            </Button>
          )}
        </div>
      )}
    </Modal>
  );
}

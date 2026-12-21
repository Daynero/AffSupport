import { useMemo, useRef, useState, type FormEvent } from 'react';
import { Modal } from '../../components/Modal';
import { Button, FormField, Input } from '../../components/ui/index';
import { useI18n } from '../../i18n';
import { teamErrorCodeOf } from '../errors';
import { catalogNameKey } from './catalogPostcondition';
import { useExplorerOptional } from './ExplorerProvider';

export function CreateFolderDialog({
  onCreate,
  onClose,
  takenNames
}: {
  onCreate: (name: string) => Promise<void>;
  onClose: () => void;
  /** Folder names the destination already has; by default read from the open folder (FR-026). */
  takenNames?: readonly string[];
}) {
  const { t } = useI18n();
  const explorer = useExplorerOptional();
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [refused, setRefused] = useState<string | null>(null);
  const taken = useMemo(() => {
    const names =
      takenNames ?? explorer?.childrenOf(explorer.currentFolderId).map(node => node.name) ?? [];
    return new Set(names.map(catalogNameKey));
  }, [explorer, takenNames]);
  // A name the folder has is told in the field before anything is sent, and again if the server
  // is the one that finds out (a folder this page had not listed yet).
  const clash = taken.has(catalogNameKey(name.trim())) || refused === catalogNameKey(name.trim());
  const inputRef = useRef<HTMLInputElement>(null);
  const valid =
    name.trim().length > 0 &&
    name.trim().length <= 200 &&
    !name.split('').some(character => character.charCodeAt(0) < 32 || '/\\'.includes(character));
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!valid || busy) return;
    if (clash) {
      inputRef.current?.focus();
      return;
    }
    setBusy(true);
    try {
      await onCreate(name.trim());
    } catch (cause) {
      setBusy(false);
      if (teamErrorCodeOf(cause) === 'NAME_CONFLICT') setRefused(catalogNameKey(name.trim()));
      // Focus goes back to the field: the dialog stays and the name is one edit away.
      setTimeout(() => inputRef.current?.focus(), 0);
    }
  };
  return (
    <Modal
      labelledBy="team-create-folder-title"
      size="sm"
      onClose={onClose}
      closeLabel={t('teamClose')}
      // The name is the one thing this dialog asks for (owner, 2026-12-04): the dialog's own
      // first focus went to its ✕ and took the field's autoFocus away, so one more click was
      // needed before typing.
      initialFocus="input"
    >
      <form className="team-dialog-form" onSubmit={event => void submit(event)}>
        <h3 id="team-create-folder-title">{t('teamExplorerCreateFolder')}</h3>
        <FormField error={clash ? t('teamExplorerFolderExists') : undefined}>
          <Input
            ref={inputRef}
            autoFocus
            aria-label={t('teamExplorerFolderName')}
            value={name}
            maxLength={200}
            disabled={busy}
            invalid={clash}
            onChange={event => setName(event.target.value)}
          />
        </FormField>
        <div className="team-dialog-actions">
          <Button type="button" variant="ghost" onClick={onClose} disabled={busy}>
            {t('teamCancel')}
          </Button>
          <Button type="submit" variant="primary" disabled={!valid || busy || clash}>
            {t('teamExplorerCreateFolder')}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

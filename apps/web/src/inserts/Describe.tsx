import { useRef, useState } from 'react';
import { Pencil } from 'lucide-react';
import { ICON_STROKE } from '../components/icons';
import { IconButton, Input } from '../components/ui/index';
import { useAiWithheld } from '../credits/access';
import { useI18n } from '../i18n';

/**
 * A folder's description, a side matter: the pencil shows when the row is pointed at or
 * focused, the field opens right where the line would be, and a description that exists is a
 * quiet line under the name. It is two parts (the pencil beside the name, the line under it)
 * that the row places apart.
 */
export function Describe({
  group,
  name,
  describing,
  onDescribing,
  onSave,
  part
}: {
  /** What is written, and whether the folder is off: one that is off is not described. */
  group: { description: string; off: boolean };
  name: string;
  describing: boolean;
  onDescribing(on: boolean): void;
  onSave(description: string): void;
  part: 'button' | 'line';
}) {
  const { t } = useI18n();
  // What is written of a folder is read by the model alone.
  if (useAiWithheld()) return null;
  if (part === 'button') {
    if (group.off) return null;
    return (
      <IconButton
        size="xs"
        className="montage-reveal"
        label={t('insertsFolderDescription', { name })}
        title=""
        onClick={() => onDescribing(true)}
      >
        <Pencil size={16} strokeWidth={ICON_STROKE} aria-hidden="true" />
      </IconButton>
    );
  }
  if (describing)
    return (
      <DescribeField
        label={t('insertsFolderDescription', { name })}
        value={group.description}
        onSave={onSave}
        onDone={() => onDescribing(false)}
      />
    );
  return group.description && !group.off ? (
    <p className="montage-muted montage-description" title={group.description}>
      {group.description}
    </p>
  ) : null;
}

/** Enter or leaving the field keeps what was written; Escape drops it. */
function DescribeField({
  label,
  value,
  onSave,
  onDone
}: {
  label: string;
  value: string;
  onSave(description: string): void;
  onDone(): void;
}) {
  const { t } = useI18n();
  const [draft, setDraft] = useState(value);
  // A field that is removed may still report its blur; the first ending is the only one.
  const ended = useRef(false);
  const finish = (save: boolean) => {
    if (ended.current) return;
    ended.current = true;
    if (save && draft !== value) onSave(draft);
    onDone();
  };
  return (
    <Input
      size="sm"
      className="montage-describe"
      autoFocus
      value={draft}
      maxLength={160}
      aria-label={label}
      placeholder={t('insertsFolderDescriptionPlaceholder')}
      onChange={event => setDraft(event.target.value)}
      onBlur={() => finish(true)}
      onKeyDown={event => {
        if (event.key === 'Enter') finish(true);
        else if (event.key === 'Escape') {
          event.stopPropagation();
          finish(false);
        }
      }}
    />
  );
}

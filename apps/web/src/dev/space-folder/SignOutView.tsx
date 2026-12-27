import { ChevronDown, CircleUserRound, LogOut, X } from 'lucide-react';
import { useRef } from 'react';
import { ICON_SIZE, ICON_STROKE } from '../../components/icons';
import { Button, DropdownMenu, IconButton, Modal } from '../../components/ui/index';
import { StoppedIcon, UnsentFiles, type FolderFile } from './SpaceFolderProblems';
import { countFiles, STOPPED } from './words';

const glyph = { size: ICON_SIZE, strokeWidth: ICON_STROKE, 'aria-hidden': true } as const;

/** The account's corner of the bar, with the one row this story needs. */
export function AccountMenu({
  open,
  onOpen,
  onClose,
  onSignOut
}: {
  open: boolean;
  onOpen: () => void;
  onClose: () => void;
  onSignOut: () => void;
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  return (
    <>
      <Button
        ref={trigger}
        size="sm"
        variant="ghost"
        color="neutral"
        aria-haspopup="menu"
        aria-expanded={open}
        leading={<CircleUserRound {...glyph} />}
        trailing={<ChevronDown {...glyph} size={14} />}
        onClick={open ? onClose : onOpen}
      >
        Акаунт
      </Button>
      <DropdownMenu
        open={open}
        onClose={onClose}
        anchor={trigger}
        label="Меню акаунта"
        placement="bottom-end"
        items={[
          {
            id: 'account',
            label: 'Акаунт',
            icon: <CircleUserRound {...glyph} />,
            onSelect: () => undefined
          },
          'separator',
          {
            id: 'sign-out',
            label: 'Вийти',
            icon: <LogOut {...glyph} />,
            destructive: true,
            onSelect: onSignOut
          }
        ]}
      />
    </>
  );
}

/** «Вийти» while some files are only on this Mac: let them finish, or leave them here. */
export function SignOutDialogView({
  open,
  waiting,
  files,
  stopped,
  onClose,
  onWait,
  onLeave
}: {
  open: boolean;
  waiting: boolean;
  files: readonly FolderFile[];
  /** Nothing goes up for now, so there is nothing to wait for. */
  stopped: keyof typeof STOPPED | null;
  onClose: () => void;
  onWait: () => void;
  onLeave: () => void;
}) {
  const moving = !stopped && files.some(file => !file.problem);
  return (
    <Modal
      open={open}
      onClose={onClose}
      title={`${countFiles(files.length)} ще не надіслано`}
      size="sm"
      className="sf-dialog"
      headerAction={
        <IconButton label="Закрити" title="" size="sm" onClick={onClose}>
          <X {...glyph} />
        </IconButton>
      }
    >
      <div className="sf-dialog-body" data-crossfade="off">
        {stopped && (
          <p className="sf-stopped">
            <StoppedIcon why={stopped} />
            {STOPPED[stopped]}
          </p>
        )}
        <UnsentFiles files={files} />
        <div className="sf-acts">
          <Button
            variant={moving ? 'ghost' : undefined}
            color={moving ? 'neutral' : 'primary'}
            onClick={onLeave}
          >
            Вийти, файли лишити на Mac
          </Button>
          {moving && (
            <Button loading={waiting} onClick={onWait}>
              Дочекатись
            </Button>
          )}
        </div>
      </div>
    </Modal>
  );
}

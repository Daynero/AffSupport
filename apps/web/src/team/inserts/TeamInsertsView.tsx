import '../../styles/team-inserts.lazy.css';
import { useId, useState } from 'react';
import { Clapperboard, ChevronDown, Folder, FolderPlus, FolderX, Undo2, X } from 'lucide-react';
import { useI18n, type TranslationKey } from '../../i18n';
import { ICON_SIZE, ICON_STROKE } from '../../components/icons';
import {
  Badge,
  Button,
  Collapse,
  FileName,
  IconButton,
  Progress,
  Skeleton
} from '../../components/ui/index';
import { Describe } from '../../inserts/Describe';
import { PaidButton } from '../../studio/ai/PaidButton';
import { SettingsSection } from '../workspace/SettingsSection';

/** What happened to the clips of a folder since the team was last given them. */
export const INSERT_CHANGES = ['added', 'renamed', 'moved', 'removed'] as const;
export type InsertChange = (typeof INSERT_CHANGES)[number];

const CHANGE_WORDS: Record<InsertChange, TranslationKey> = {
  added: 'teamInsertsAdded',
  renamed: 'teamInsertsRenamed',
  moved: 'teamInsertsMoved',
  removed: 'teamInsertsRemoved'
};

export interface InsertsRootRow {
  id: string;
  name: string;
  /** What the plan is told of the folder. */
  description: string;
  /** It goes with the next press of the button; until then the team still has it. */
  leaving: boolean;
  /** In the trash, or erased: its clips are with nobody until it is back. */
  state: 'live' | 'trashed' | 'gone';
  folders: number;
  clips: number;
  /** How many, and the first of their names. */
  changes: Record<InsertChange, { count: number; names: string[] }>;
}

export interface TeamInsertsRun {
  /** Somebody else's; null when it is the reader's own. */
  by: string | null;
  done: number;
  total: number;
  /** The clips are looked at, and their themes are being named. */
  sorting: boolean;
  /** The server does not answer for the moment: it is asked again by itself. */
  waiting?: boolean;
  /** Today's чарунки are spent: it goes on by itself with tomorrow's. */
  tomorrow: boolean;
}

export interface TeamInsertsViewProps {
  roots: readonly InsertsRootRow[] | null;
  /** Clips the team takes now; null while it was never given any. */
  ready: { clips: number; when: string } | null;
  /** Something the team does not have yet, whether it costs anything or not. */
  changed: boolean;
  /** Clips nobody has looked at yet, and how many of them one press can do today. */
  waiting: number;
  today: number;
  /** Of today's part: nothing within the tariff of the team. Null until it is counted. */
  price: number | null;
  missing: number;
  /** Clips whose frames are still being made: they are looked at after that. */
  preparing: number;
  /** The Soty app is not on here, and clips wait for it. */
  noAgent?: boolean;
  /** Without it one press has nothing to do. */
  blocked?: boolean;
  /** Of the clips the team takes, too short for a montage. */
  short?: number;
  /** The space is in a team that does not take its inserts yet. */
  alone?: boolean;
  /** More folders or clips than the studio reads. */
  limit: string | null;
  run: TeamInsertsRun | null;
  error: string | null;
  /** The last run was cut short by the connection: the button goes on with it. */
  cut?: boolean;
  /** The space gives its inserts to a whole team of spaces. */
  spaces: number | null;
  onAdd(): void;
  /** Marks the folder to go, or lets it stay. */
  onLeaving(id: string, leaving: boolean): void;
  onDescribe(id: string, description: string): void;
  onRefresh(): void;
  onStop(): void;
}

/** The folders a space gives to its team's studio, what has changed in them, and the one button. */
export function TeamInsertsView(props: TeamInsertsViewProps) {
  const { t } = useI18n();
  const titleId = useId();
  const { roots, ready, run, spaces } = props;
  // A run that waits for tomorrow holds nothing: folders are added and taken away meanwhile.
  const working = run !== null && !run.tomorrow;
  return (
    <SettingsSection
      icon={Clapperboard}
      titleId={titleId}
      title={t('teamInsertsTitle')}
      className="team-inserts"
      aside={
        ready && (
          <span className="team-inserts-ready">
            {spaces !== null && (
              <Badge size="sm" variant="soft" color="secondary">
                {t('teamInsertsSpaces', { count: spaces })}
              </Badge>
            )}
            <span>{t('teamInsertsReady', { count: ready.clips, when: ready.when })}</span>
            {Boolean(props.short) && (
              <span>{t('teamInsertsShort', { count: props.short ?? 0 })}</span>
            )}
          </span>
        )
      }
    >
      {roots === null ? (
        <Skeleton shape="row" count={2} label={t('teamInsertsTitle')} />
      ) : (
        <>
          {roots.length > 0 && (
            <ul className="team-inserts-roots">
              {roots.map(root => (
                <Root
                  key={root.id}
                  root={root}
                  locked={working}
                  onLeaving={leaving => props.onLeaving(root.id, leaving)}
                  onDescribe={description => props.onDescribe(root.id, description)}
                />
              ))}
            </ul>
          )}
          {props.alone && <p className="team-inserts-preparing">{t('teamInsertsAlone')}</p>}
          <div className="team-inserts-foot">
            <Button
              variant={roots.length ? 'ghost' : 'solid'}
              color={roots.length ? 'neutral' : 'primary'}
              leading={<FolderPlus size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />}
              disabled={working}
              onClick={props.onAdd}
            >
              {t(roots.length ? 'insertsAddFolder' : 'teamInsertsChoose')}
            </Button>
            {run && <Run run={run} onStop={props.onStop} />}
            {/* Whoever still has чарунки today can take the next part of somebody else's run. */}
            {(!run || (run.tomorrow && run.by !== null)) && <Refresh {...props} />}
          </div>
          {props.error && !working && (
            <p className="team-inserts-error" role="alert">
              {props.error}
            </p>
          )}
          <Collapse open={Boolean(props.noAgent) && !working}>
            <p className="team-inserts-preparing" role="status">
              {t('teamInsertsAgent')}
            </p>
          </Collapse>
          <Collapse open={props.preparing > 0 && !props.noAgent && !working}>
            <p className="team-inserts-preparing" role="status">
              {t('teamInsertsPreparing', { count: props.preparing })}
            </p>
          </Collapse>
        </>
      )}
    </SettingsSection>
  );
}

function Refresh(props: TeamInsertsViewProps) {
  const { ready, waiting, today, price, missing, limit, changed, cut } = props;
  if (!changed) return null;
  const part = waiting > 0 && today < waiting;
  return (
    <div className="team-inserts-refresh">
      {limit ? (
        <p className="team-inserts-limit">{limit}</p>
      ) : (
        <PaidButton
          label={
            part
              ? 'teamInsertsLookPart'
              : cut
                ? 'teamInsertsContinue'
                : ready
                  ? 'teamInsertsRefresh'
                  : 'teamInsertsLook'
          }
          values={{ part: today, total: waiting }}
          free={
            cut
              ? 'jobResume'
              : ready
                ? 'teamInsertsRefreshFree'
                : waiting > 0
                  ? 'teamInsertsLookFree'
                  : 'teamInsertsGive'
          }
          price={price}
          missing={missing}
          foot
          disabled={props.noAgent && props.blocked}
          onPress={props.onRefresh}
        />
      )}
    </div>
  );
}

function Run({ run, onStop }: { run: TeamInsertsRun; onStop(): void }) {
  const { t } = useI18n();
  const words =
    run.sorting && !run.waiting
      ? t('insertsNamingThemes')
      : t(
          run.waiting
            ? 'teamInsertsWaiting'
            : run.tomorrow
              ? 'teamInsertsTomorrow'
              : 'teamInsertsLooking',
          { done: run.done, total: run.total }
        );
  return (
    <div className="team-inserts-run">
      <span className="team-inserts-run-copy">
        <span aria-live="polite">{run.by ? `${run.by} · ${words}` : words}</span>
        <Progress
          value={run.sorting || !run.total ? undefined : Math.round((run.done / run.total) * 100)}
          size="xs"
          color="primary"
          decorative
        />
      </span>
      {!run.by && (
        <Button size="sm" variant="ghost" color="neutral" onClick={onStop}>
          {t('insertsLookStop')}
        </Button>
      )}
    </div>
  );
}

function Root({
  root,
  locked,
  onLeaving,
  onDescribe
}: {
  root: InsertsRootRow;
  locked: boolean;
  onLeaving(leaving: boolean): void;
  onDescribe(description: string): void;
}) {
  const { t } = useI18n();
  const [shown, setShown] = useState<InsertChange | null>(null);
  const [describing, setDescribing] = useState(false);
  // What was open last stays drawn while it folds away.
  const [last, setLast] = useState<InsertChange>('added');
  const listId = useId();
  const live = root.state === 'live' && !root.leaving;
  const describe = {
    group: { description: root.description, off: !live },
    name: root.name,
    describing,
    onDescribing: setDescribing,
    onSave: onDescribe
  };
  const Icon = root.state === 'live' ? Folder : FolderX;
  const names = root.changes[last];
  return (
    <li
      className="team-inserts-root"
      data-state={live ? 'live' : 'away'}
      onKeyDown={event => {
        // The list answers first: the settings around it stay open.
        if (event.key !== 'Escape' || shown === null) return;
        event.stopPropagation();
        setShown(null);
      }}
    >
      <div className="team-inserts-row">
        <Icon size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
        <span className="team-inserts-copy">
          <strong>
            <FileName name={root.name} />
          </strong>
          <span>
            {live
              ? t('insertsScanFound', { folders: root.folders, clips: root.clips })
              : t(
                  root.leaving
                    ? 'teamInsertsLeaving'
                    : root.state === 'trashed'
                      ? 'teamInsertsTrashed'
                      : 'teamInsertsGone'
                )}
          </span>
        </span>
        <span className="team-inserts-changes">
          {live &&
            INSERT_CHANGES.filter(change => root.changes[change].count > 0).map(change => (
              <Button
                key={change}
                size="xs"
                variant="soft"
                color={change === 'removed' ? 'neutral' : 'secondary'}
                aria-expanded={shown === change}
                aria-controls={listId}
                trailing={
                  <ChevronDown
                    size={14}
                    strokeWidth={ICON_STROKE}
                    aria-hidden="true"
                    className={shown === change ? 'team-inserts-turn is-open' : 'team-inserts-turn'}
                  />
                }
                onClick={() => {
                  setLast(change);
                  setShown(now => (now === change ? null : change));
                }}
              >
                {t(CHANGE_WORDS[change], { count: root.changes[change].count })}
              </Button>
            ))}
        </span>
        <span className="team-inserts-acts">
          <Describe {...describe} part="button" />
          <IconButton
            size="sm"
            label={t(root.leaving ? 'teamInsertsKeep' : 'insertsRemoveFolder', { name: root.name })}
            disabled={locked}
            onClick={() => onLeaving(!root.leaving)}
          >
            {root.leaving ? (
              <Undo2 size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
            ) : (
              <X size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
            )}
          </IconButton>
        </span>
      </div>
      <Describe {...describe} part="line" />
      <Collapse open={shown !== null}>
        <ul id={listId} className="team-inserts-names">
          {names.names.map((name, index) => (
            <li key={`${index}-${name}`}>
              <FileName name={name} />
            </li>
          ))}
          {names.count > names.names.length && (
            <li>{t('teamInsertsMore', { count: names.count - names.names.length })}</li>
          )}
        </ul>
      </Collapse>
    </li>
  );
}

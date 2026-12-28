import { useRef, useState } from 'react';
import { Clapperboard, Link2, LockKeyhole } from 'lucide-react';
import { SyncStatusPanel } from '../team/explorer/SyncStatusPanel';
import type { FolderSyncStatus } from '../team/syncStatus';
import { Button as HeroButton } from '@heroui/react/button';
import { Input as HeroInput } from '@heroui/react/input';
import { Switch as HeroSwitch } from '@heroui/react/switch';
import {
  Accordion,
  Alert,
  Badge,
  Calendar,
  TimeWheel,
  RangeCalendar,
  todayHere,
  Breadcrumb,
  Button,
  Card,
  Checkbox,
  Chip,
  ConfirmDialog,
  DropdownMenu,
  Empty,
  FileTrigger,
  PictoToggle,
  FormField,
  IconButton,
  Input,
  InputNumber,
  Modal,
  Pagination,
  Popover,
  Progress,
  StageProgress,
  StorageLine,
  StorageMeter,
  RadioGroup,
  SegmentedControl,
  Select,
  SelectionBar,
  Separator,
  Skeleton,
  Slider,
  Spinner,
  pillDot,
  pillSpinner,
  StatusPill,
  Splitter,
  Switch,
  Table,
  TableCell,
  TableHeader,
  TableHeaderCell,
  TableRow,
  Tabs,
  Textarea,
  Toolbar,
  Link,
  Timeline,
  Tooltip,
  Tree,
  User,
  UI_COLORS,
  UI_SIZES,
  UI_VARIANTS,
  type UiColor,
  type UiSize,
  type UiVariant
} from '../components/ui/index';
import { ShareSlider, type ShareLimit } from '../components/ui/ShareSlider';
import { SidePanel } from '../components/ui/SidePanel';
import { useInnerWidth, useSidePanelWidth } from '../components/ui/useSidePanelWidth';
import { useI18n } from '../i18n';
import { ActivityWidget } from '../widget/ActivityWidget';
import { widgetTranslator } from '../widget/widget-i18n';
import { WIDGET_DONE, WIDGET_FINISHING, WIDGET_LIST, WIDGET_PREVIEWS } from '../widget/fixtures';
/* The widget's sheets are loaded by its own page (widget/widget-entry.css), not by the
   application's cascade, which every reader downloads; this dev-only page brings them along. */
import '../styles/hex-glyph.css';
import '../styles/widget.css';

/**
 * The inventory, on one page (021, T030).
 *
 * Every component in every variant, size and state it declares. This is where
 * a regression shows up without hunting through fifteen routes, and where the
 * light theme and reduced motion are checked in one place rather than screen by
 * screen.
 *
 * Development only: the route that reaches it is guarded, and a production
 * bundle must not contain this module (T032).
 */

function Row({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="ds-row">
      <h3 className="ds-row-title">{title}</h3>
      <div className="ds-row-body">{children}</div>
    </div>
  );
}

const SYNC_STATES = [
  'queued',
  'running',
  'retry_wait',
  'blocked',
  'canceling',
  'canceled',
  'succeeded',
  'failed'
] as const;

function syncStatusSample(state: (typeof SYNC_STATES)[number]): FolderSyncStatus {
  const terminal = state === 'succeeded' || state === 'failed' || state === 'canceled';
  return {
    jobId: 'c0ffee00-0000-4000-8000-000000000001',
    requestId: 'req',
    scopeFolderId: 'doctors',
    state,
    phase: terminal ? 'done' : state === 'blocked' ? 'replaying_changes' : 'listing',
    blockedReason: state === 'blocked' ? 'canonical_failed' : null,
    errorCode:
      state === 'failed' ? 'CANONICAL_FAILED' : state === 'retry_wait' ? 'RATE_LIMITED' : null,
    errorDetail: state === 'failed' ? 'NEEDS_REAUTH' : null,
    nextAttemptAt: state === 'retry_wait' ? '2026-10-07T10:33:00Z' : null,
    startedAt: '2026-10-07T10:12:00Z',
    lastProgressAt: '2026-10-07T10:28:00Z',
    scanCompletedAt: null,
    completedAt: terminal ? '2026-10-07T10:29:00Z' : null,
    filesListed: 184,
    filesAdded: 7,
    filesUpdated: 2,
    filesRemoved: 1,
    itemsUnavailable: state === 'succeeded' ? 0 : 1,
    foldersDone: 12,
    pendingFolders: state === 'queued' ? null : 5,
    coverage: terminal ? 'complete' : 'unknown',
    progressRevision: 10,
    cancelable: !terminal && state !== 'blocked',
    sharedWith: state === 'running' ? 1 : 0
  };
}

const PILL_STEPS = ['Soty 1.8.5', 'Оновити до 1.8.6', 'Завантажується 45%', 'Soty 1.8.6'];
function PillMorphSample() {
  const [step, setStep] = useState(0);
  const text = PILL_STEPS[step % PILL_STEPS.length]!;
  return (
    <span className="topbar-actions" data-pill-row="">
      <StatusPill mark={pillDot('off')} label="Neighbour" onClick={() => {}}>
        {String(99 + step)}
      </StatusPill>
      <StatusPill
        tone={step % PILL_STEPS.length === 1 ? 'action' : 'calm'}
        mark={step % PILL_STEPS.length === 2 ? pillSpinner : pillDot('on')}
        label={text}
        onClick={() => setStep(value => value + 1)}
      >
        {text}
      </StatusPill>
    </span>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="ds-section">
      <h2 className="ds-section-title">{title}</h2>
      {children}
    </section>
  );
}

type DemoSort = { key: 'name' | 'size'; dir: 'ascending' | 'descending' };

/** The same column again turns the order; another column starts it ascending. */
function sortNext(current: DemoSort, key: DemoSort['key']): DemoSort {
  return current.key === key
    ? { key, dir: current.dir === 'ascending' ? 'descending' : 'ascending' }
    : { key, dir: 'ascending' };
}

export default function DesignSystemPage() {
  const [tab, setTab] = useState<
    'foundation' | 'buttons' | 'forms' | 'dates' | 'data' | 'overlays'
  >('foundation');
  const [segment, setSegment] = useState<'all' | 'free'>('all');
  const [demoSort, setDemoSort] = useState<DemoSort>({ key: 'name', dir: 'ascending' });
  const [radio, setRadio] = useState<'optimal' | 'custom'>('optimal');
  const [picto, setPicto] = useState<'fit' | 'fill' | 'blur'>('fit');
  const [checked, setChecked] = useState(true);
  const [switched, setSwitched] = useState(false);
  const [modal, setModal] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [menu, setMenu] = useState(false);
  const [popover, setPopover] = useState(false);
  const [page, setPage] = useState(1);
  const [picked, setPicked] = useState('Nothing chosen yet');
  const [toggled, setToggled] = useState(true);
  const [paneWidth, setPaneWidth] = useState(240);
  const [expanded, setExpanded] = useState<Set<string>>(new Set(['root']));
  const [openPanels, setOpenPanels] = useState<Set<string>>(new Set(['one']));
  const [time, setTime] = useState('14:30');
  const [day, setDay] = useState(todayHere());
  const [range, setRange] = useState({ start: todayHere(), end: todayHere().add({ days: 4 }) });

  return (
    <div className="ds-page">
      <header className="ds-header">
        <h1>Design system</h1>
        <p className="prose">
          Every component the inventory declares, in every variant, size and state. Switch the theme
          and turn on reduced motion; nothing here should become unreadable or start moving when it
          was asked not to.
        </p>
      </header>

      <Tabs
        value={tab}
        onChange={setTab}
        label="Sections"
        items={[
          { id: 'foundation', label: 'Foundation' },
          { id: 'buttons', label: 'Buttons and badges' },
          { id: 'forms', label: 'Forms' },
          { id: 'dates', label: 'Dates' },
          { id: 'data', label: 'Data' },
          { id: 'overlays', label: 'Overlays and feedback' }
        ]}
      />

      {tab === 'foundation' && (
        <>
          <Section title="The theme bridge">
            <p className="prose">
              Left of each pair is HeroUI with nothing done to it; right is the inventory. They
              should agree on the honey, the radius, the border and the focus ring, because the
              library is reading this product&rsquo;s tokens rather than its own defaults. Where
              they disagree, the bridge is missing a variable — not the component.
            </p>
            <Row title="Button">
              <HeroButton variant="primary">HeroUI</HeroButton>
              <Button color="primary" variant="solid">
                Inventory
              </Button>
              <HeroButton variant="secondary">HeroUI</HeroButton>
              <Button color="neutral" variant="outline">
                Inventory
              </Button>
              <HeroButton variant="danger">HeroUI</HeroButton>
              <Button color="error" variant="solid">
                Inventory
              </Button>
            </Row>
            <Row title="Field">
              <HeroInput aria-label="HeroUI field" placeholder="HeroUI" />
              <Input aria-label="Inventory field" placeholder="Inventory" />
            </Row>
            <Row title="Switch">
              <HeroSwitch aria-label="HeroUI switch" />
              <Switch checked={switched} onChange={setSwitched} label="Inventory" />
            </Row>
          </Section>
          <Section title="Colour roles">
            <Row title="Solid">
              {UI_COLORS.map(color => (
                <Badge key={color} color={color} variant="solid">
                  {color}
                </Badge>
              ))}
            </Row>
            <Row title="Soft">
              {UI_COLORS.map(color => (
                <Badge key={color} color={color} variant="soft">
                  {color}
                </Badge>
              ))}
            </Row>
          </Section>
        </>
      )}

      {tab === 'buttons' && (
        <>
          <Section title="Button — variant × colour">
            {UI_VARIANTS.map(variant => (
              <Row key={variant} title={variant}>
                {UI_COLORS.map(color => (
                  <Button key={color} color={color as UiColor} variant={variant as UiVariant}>
                    {color}
                  </Button>
                ))}
              </Row>
            ))}
          </Section>

          <Section title="Button — size and state">
            <Row title="sizes">
              {UI_SIZES.map(size => (
                <Button key={size} color="primary" size={size as UiSize}>
                  {size}
                </Button>
              ))}
            </Row>
            <Row title="states">
              <Button color="primary">rest</Button>
              <Button color="primary" loading>
                loading
              </Button>
              <Button color="primary" disabled>
                disabled
              </Button>
              {/* 077: cannot run yet, and the press says why — pressable, unlike disabled. */}
              <Button color="primary" locked>
                locked
              </Button>
              <Button color="neutral" variant="outline" locked>
                locked
              </Button>
              <Button color="error" variant="soft">
                destructive
              </Button>
              <Button color="primary" block>
                block
              </Button>
            </Row>
            <Row title="icon buttons">
              {UI_SIZES.slice(0, 4).map(size => (
                <IconButton key={size} label={`Icon ${size}`} size={size as UiSize}>
                  <svg viewBox="0 0 20 20" width="20" height="20" aria-hidden="true">
                    <path
                      d="M10 4v12M4 10h12"
                      stroke="currentColor"
                      strokeWidth="1.75"
                      fill="none"
                    />
                  </svg>
                </IconButton>
              ))}
              <IconButton label="Pressed" pressed>
                <svg viewBox="0 0 20 20" width="20" height="20" aria-hidden="true">
                  <circle
                    cx="10"
                    cy="10"
                    r="6"
                    stroke="currentColor"
                    strokeWidth="1.75"
                    fill="none"
                  />
                </svg>
              </IconButton>
            </Row>
          </Section>

          <Section title="StatusPill — the header's one control">
            <Row title="tones">
              <StatusPill mark={pillDot('on')} label="Calm" onClick={() => {}}>
                Soty 1.8.5
              </StatusPill>
              {(['attention', 'action', 'error'] as const).map(tone => (
                <StatusPill
                  key={tone}
                  tone={tone}
                  mark={{ id: 'link', node: <Link2 size={16} aria-hidden="true" /> }}
                  label={tone}
                  onClick={() => {}}
                >
                  {tone}
                </StatusPill>
              ))}
              <StatusPill mark={pillSpinner} label="A fact, not a button">
                Soty оновлюється
              </StatusPill>
              <StatusPill mark={pillDot('off')} label="Mark only" onClick={() => {}} />
            </Row>
            <Row title="press it: the words and the row flow">
              <PillMorphSample />
            </Row>
          </Section>

          <Section title="Badge and Chip">
            <Row title="badges">
              {UI_COLORS.map(color => (
                <Badge key={color} color={color as UiColor}>
                  {color}
                </Badge>
              ))}
            </Row>
            <Row title="chips">
              <Chip>plain</Chip>
              <Chip selected>selected</Chip>
              <Chip color="info" onRemove={() => {}} removeLabel="Remove tag">
                removable
              </Chip>
              <Chip disabled>disabled</Chip>
            </Row>
          </Section>

          <Section title="Card">
            <Row title="roles">
              <Card role="surface" title="Surface" description="A plain container on the page.">
                <p className="prose">Content.</p>
              </Card>
              <Card
                role="panel"
                title="Panel"
                aside="720p · 30 FPS"
                description="A group of controls."
              >
                <p className="prose">Content.</p>
              </Card>
              <Card role="section" title="Section" description="A titled block inside a dialog.">
                <p className="prose">Content.</p>
              </Card>
            </Row>
          </Section>

          <Section title="Alert">
            <Row title="colours">
              {(['info', 'success', 'warning', 'error', 'neutral'] as const).map(color => (
                <Alert key={color} color={color} title={color}>
                  What is true, in one sentence.
                </Alert>
              ))}
            </Row>
          </Section>
        </>
      )}

      {tab === 'forms' && (
        <Section title="Form controls">
          <Row title="input">
            <FormField label="Name" help="One line of help.">
              <Input placeholder="Placeholder" />
            </FormField>
            <FormField label="Invalid" error="This value is not valid.">
              <Input defaultValue="wrong" invalid />
            </FormField>
            <FormField label="With a unit">
              <Input width="narrow" defaultValue="1000" suffix="мс" />
            </FormField>
            <FormField label="Number with steppers">
              <InputNumber steppers defaultValue={50} stepUpLabel="More" stepDownLabel="Less" />
            </FormField>
            <FormField label="With a unit">
              <InputNumber defaultValue={100} suffix="credits/day" />
            </FormField>
          </Row>
          <Row title="select and textarea">
            <FormField label="Select">
              <Select
                placeholder="Any"
                options={[
                  { value: 'a', label: 'First' },
                  { value: 'b', label: 'Second' }
                ]}
              />
            </FormField>
            <FormField label="Textarea">
              <Textarea placeholder="Longer text" />
            </FormField>
          </Row>
          <Row title="choice">
            <Checkbox label="Checkbox" checked={checked} onChange={() => setChecked(!checked)} />
            <Checkbox label="Indeterminate" indeterminate checked={false} />
            <Checkbox label="Disabled" disabled />
            <Switch label="Switch" checked={switched} onChange={() => setSwitched(!switched)} />
            <SegmentedControl
              label="Scope"
              value={segment}
              onChange={setSegment}
              options={[
                { value: 'all', label: 'All' },
                { value: 'free', label: 'Free' }
              ]}
            />
          </Row>
          <Row title="radio group">
            <RadioGroup
              label="Mode"
              value={radio}
              onChange={setRadio}
              options={[
                { value: 'optimal', label: 'Optimal', description: '30 FPS · CRF 26 · 720p' },
                { value: 'custom', label: 'Custom', description: 'Set each value yourself' }
              ]}
            />
            <RadioGroup
              label="Fit"
              variant="pictos"
              value={picto}
              onChange={setPicto}
              summary="Fit — the whole frame"
              options={[
                { value: 'fit', label: 'Fit', short: 'Fit' },
                { value: 'fill', label: 'Fill', short: 'Fill' },
                { value: 'blur', label: 'Blur', short: 'Blur' }
              ]}
            />
          </Row>
          <Row title="slider">
            <Slider min={0} max={100} defaultValue={40} aria-label="Quality" />
            <Slider
              size="lg"
              className="max-w-40"
              min={1}
              max={97}
              defaultValue={25}
              aria-label="Copies"
            />
          </Row>
          <Row title="share slider">
            <ShareSliderDemo />
          </Row>
          <Row title="picto toggle">
            <PictoToggle
              pressed={toggled}
              aria-label="Links"
              title="Links"
              onClick={() => setToggled(value => !value)}
            >
              <Link2 size={20} strokeWidth={1.75} aria-hidden="true" />
            </PictoToggle>
            <PictoToggle pressed={false} unavailable aria-label="Locked" title="Locked">
              <LockKeyhole size={20} strokeWidth={1.75} aria-hidden="true" />
            </PictoToggle>
            <PictoToggle pressed fill={0.6} aria-label="Video, 60%" title="Video, 60%">
              <Clapperboard size={20} strokeWidth={1.75} aria-hidden="true" />
            </PictoToggle>
          </Row>
          <Row title="file trigger">
            <FileTrigger onSelect={files => setPicked(`${files.length} file(s)`)}>
              <Button color="primary">Choose files</Button>
            </FileTrigger>
            <FileTrigger
              acceptDirectory
              onSelect={files => setPicked(`A folder, ${files.length} file(s)`)}
            >
              <Button variant="outline">Choose a folder</Button>
            </FileTrigger>
            <FileTrigger
              acceptedFileTypes={['video/*']}
              allowsMultiple={false}
              onSelect={files => setPicked(files[0]?.name ?? '')}
            >
              <Button variant="outline">One video</Button>
            </FileTrigger>
            <span className="prose">{picked}</span>
          </Row>
        </Section>
      )}

      {tab === 'dates' && (
        <>
          <Section title="Calendar">
            <Row title="Time wheel">
              <TimeWheel
                value={time}
                onChange={setTime}
                hoursLabel="Hours"
                minutesLabel="Minutes"
              />
            </Row>
            <p className="prose">
              One calendar for the whole product: a day, a range, the year jump, and the keyboard
              that comes with them — arrows by day, PageUp and PageDown by month, Home and End to
              the week&rsquo;s ends.
            </p>
            <Row title="one day">
              <Calendar label="A day" value={day} onChange={setDay} />
            </Row>
            <Row title="a range">
              <RangeCalendar label="A range" value={range} onChange={setRange} />
            </Row>
          </Section>
        </>
      )}

      {tab === 'data' && (
        <Section title="Sync status (028)">
          {SYNC_STATES.map(state => (
            <Row key={state} title={state}>
              <SyncStatusPanel
                status={syncStatusSample(state)}
                scopeName="Doctors"
                onCancel={() => {}}
                onRetry={() => {}}
                now={Date.parse('2026-10-07T10:30:00Z')}
              />
            </Row>
          ))}
        </Section>
      )}
      {tab === 'data' && (
        <Section title="Data surfaces">
          <Row title="table">
            <Table columns="minmax(0, 2fr) 1fr 1fr auto" label="Example" size="sm">
              <TableHeader>
                {/* Sortable headers (070): pressed, the name sorts; again, the other way. */}
                <TableHeaderCell
                  sort={demoSort.key === 'name' ? demoSort.dir : 'none'}
                  onSort={() => setDemoSort(sortNext(demoSort, 'name'))}
                >
                  Name
                </TableHeaderCell>
                <TableHeaderCell>Status</TableHeaderCell>
                <TableHeaderCell
                  sort={demoSort.key === 'size' ? demoSort.dir : 'none'}
                  onSort={() => setDemoSort(sortNext(demoSort, 'size'))}
                >
                  Size
                </TableHeaderCell>
                <TableHeaderCell>Actions</TableHeaderCell>
              </TableHeader>
              <TableRow interactive>
                <TableCell>creative-01.mp4</TableCell>
                <TableCell>
                  <Badge color="success">Ready</Badge>
                </TableCell>
                <TableCell>12 MB</TableCell>
                <TableCell>
                  <Button size="xs" variant="ghost">
                    Open
                  </Button>
                </TableCell>
              </TableRow>
              <TableRow selected>
                <TableCell>creative-02.mp4</TableCell>
                <TableCell>
                  <Badge color="warning">Pending</Badge>
                </TableCell>
                <TableCell>8 MB</TableCell>
                <TableCell>
                  <Button size="xs" variant="ghost">
                    Open
                  </Button>
                </TableCell>
              </TableRow>
            </Table>
          </Row>
          <Row title="tree">
            <Tree
              label="Folders"
              expandedIds={expanded}
              selectedId="child"
              onSelect={() => {}}
              onToggle={id =>
                setExpanded(current => {
                  const next = new Set(current);
                  if (next.has(id)) next.delete(id);
                  else next.add(id);
                  return next;
                })
              }
              nodes={[
                {
                  id: 'root',
                  label: 'All files',
                  meta: 14,
                  children: [{ id: 'child', label: 'Creatives', meta: 4 }]
                }
              ]}
            />
          </Row>
          <Row title="splitter">
            <div
              className="ds-split"
              style={{ '--ds-pane-width': `${paneWidth}px` } as React.CSSProperties}
            >
              <div className="ds-split-pane is-start">Tree · {paneWidth}px</div>
              <Splitter
                label="Folder tree width"
                value={paneWidth}
                min={200}
                max={480}
                onChange={setPaneWidth}
              />
              <div className="ds-split-pane">List</div>
            </div>
          </Row>
          <Row title="side panel">
            <SidePanelStory />
          </Row>
          <Row title="accordion">
            <Accordion
              openIds={openPanels}
              onToggle={id =>
                setOpenPanels(current => {
                  const next = new Set(current);
                  if (next.has(id)) next.delete(id);
                  else next.add(id);
                  return next;
                })
              }
              items={[
                { id: 'one', title: 'First', aside: 'two items', content: <p>Body.</p> },
                { id: 'two', title: 'Second', content: <p>Body.</p> }
              ]}
            />
          </Row>
          <Row title="timeline and user">
            <Timeline
              entries={[
                { id: '1', title: 'Storage connected', meta: '12 Sep, 18:58', tone: 'success' },
                { id: '2', title: 'Full scan requested', meta: '12 Sep, 18:59' }
              ]}
            />
            <User name="Beta Tester" meta="beta@soty.local" />
          </Row>
          <Row title="breadcrumb and pagination">
            <Breadcrumb
              label="Path"
              items={[
                { id: 'root', label: 'All files', onSelect: () => {} },
                { id: 'lands', label: 'Lands', onSelect: () => {} },
                { id: 'current', label: 'Current' }
              ]}
            />
            <Pagination
              page={page}
              pageCount={5}
              onChange={setPage}
              label="Pages"
              previousLabel="Back"
              nextLabel="Next"
            />
          </Row>
          <Row title="toolbar and link">
            <Toolbar label="Formatting">
              <Button size="sm" variant="outline" color="neutral">
                Bold
              </Button>
              <Button size="sm" variant="outline" color="neutral">
                Italic
              </Button>
              <Button size="sm" variant="outline" color="neutral">
                Link
              </Button>
            </Toolbar>
            <Link href="#design">Inline link</Link>
            <Link href="#design" variant="standalone">
              Standalone link
            </Link>
          </Row>
          <Row title="selection bar">
            <SelectionBar
              count={3}
              label="3 selected"
              clearLabel="Clear selection (3)"
              onClear={() => {}}
              actions={
                <>
                  <Button size="sm" variant="outline">
                    Process
                  </Button>
                  <Button size="sm" variant="soft" color="error">
                    Delete
                  </Button>
                </>
              }
            />
          </Row>
        </Section>
      )}

      {tab === 'overlays' && (
        <Section title="Overlays and feedback">
          <Row title="empty and loading">
            <Empty
              title="Nothing here yet"
              description="One sentence about what is true, and the way out."
              action={<Button color="primary">Add the first one</Button>}
            />
            <Skeleton shape="row" count={3} label="Loading rows" />
            <Skeleton shape="tile" count={2} label="Loading tiles" />
          </Row>
          <Row title="progress">
            <Progress value={35} label="A third done" />
            <Progress label="Working" />
            <StageProgress
              captionBelow
              label="Re-stitching video"
              detail="63%"
              stepsLabel="Generation steps"
              stages={[
                { id: 'prepare', label: 'Preparation', state: 'complete' },
                { id: 'video', label: 'Video', state: 'active', fraction: 0.63 },
                { id: 'catalog', label: 'Catalog', state: 'pending' },
                { id: 'result', label: 'Result', state: 'pending' }
              ]}
            />
            <Spinner label="Working" />
          </Row>
          <Row title="storage meter">
            <StorageMeterDemo />
          </Row>
          <Row title="storage line">
            <StorageLine usedBytes={42} capacityBytes={100} text="42 GB of 100 GB" />
            <StorageLine
              usedBytes={84}
              capacityBytes={100}
              level="warning"
              text="84 GB of 100 GB"
            />
            <StorageLine usedBytes={100} capacityBytes={100} level="full" text="100 GB of 100 GB" />
          </Row>
          <Row title="activity widget">
            <ActivityWidgetDemo />
          </Row>
          <Row title="tooltip">
            <Tooltip label="The first of a group waits; its neighbours do not.">
              <Button variant="outline">Hover me</Button>
            </Tooltip>
          </Row>
          <Row title="overlays">
            <Button color="neutral" onClick={() => setModal(true)}>
              Open modal
            </Button>
            <Button color="error" variant="soft" onClick={() => setConfirm(true)}>
              Open confirmation
            </Button>
            <span className="ds-anchor">
              <Button variant="outline" onClick={() => setMenu(true)}>
                Open menu
              </Button>
              <DropdownMenu
                open={menu}
                onClose={() => setMenu(false)}
                label="Example menu"
                items={[
                  { id: 'open', label: 'Open', shortcut: '↵', onSelect: () => {} },
                  { id: 'rename', label: 'Rename', shortcut: 'F2', onSelect: () => {} },
                  {
                    id: 'download',
                    label: 'Download',
                    submenu: [
                      { id: 'download-file', label: 'Download', onSelect: () => {} },
                      { id: 'download-meta', label: 'With metadata', onSelect: () => {} },
                      'separator',
                      {
                        id: 'download-restitched',
                        label: 'Restitched',
                        disabled: true,
                        note: 'Not ready yet',
                        onSelect: () => {}
                      }
                    ]
                  },
                  'separator',
                  {
                    id: 'compress',
                    label: 'Compress',
                    locked: true,
                    note: 'Done by Soty on a computer',
                    onSelect: () => {}
                  },
                  {
                    id: 'share',
                    label: 'Share',
                    disabled: true,
                    note: 'No permission',
                    onSelect: () => {}
                  },
                  'separator',
                  {
                    id: 'delete',
                    label: 'Delete',
                    shortcut: '⌫',
                    destructive: true,
                    onSelect: () => {}
                  }
                ]}
              />
            </span>
            <span className="ds-anchor">
              <Button variant="outline" onClick={() => setPopover(true)}>
                Open popover
              </Button>
              <Popover open={popover} onClose={() => setPopover(false)} label="Example popover">
                <p className="prose">A surface that grows from its trigger.</p>
              </Popover>
            </span>
          </Row>
          <Separator label="and that is all of it" />
        </Section>
      )}

      {modal && (
        <Modal
          onClose={() => setModal(false)}
          title="A dialog"
          footer={
            <>
              <Button variant="outline" onClick={() => setModal(false)}>
                Cancel
              </Button>
              <Button color="primary" onClick={() => setModal(false)}>
                Confirm
              </Button>
            </>
          }
        >
          <p className="prose">Focus is trapped here and returns to the trigger on close.</p>
        </Modal>
      )}

      {confirm && (
        <ConfirmDialog
          title="Delete this creative?"
          body="It goes to the trash and can be restored for thirty days."
          confirmLabel="Delete the creative"
          cancelLabel="Keep it"
          onCancel={() => setConfirm(false)}
          onConfirm={() => setConfirm(false)}
        />
      )}
    </div>
  );
}

/* 057 (FR-046): the storage scale in every state it has — calm, 80 %, 95 %, full, with work
   being written, the phone's compact form, and one that only shows. */
const STORAGE_GB = 1_000_000_000;
const storageBytes = (bytes: number) =>
  `${new Intl.NumberFormat('en', { maximumFractionDigits: 1 }).format(bytes / STORAGE_GB)} GB`;
const storageShare = (share: number) =>
  new Intl.NumberFormat('en', { style: 'percent', maximumFractionDigits: 1 }).format(share);
const storageSegments = (scale: number) => [
  { category: 'materials' as const, label: 'Materials', bytes: 4.2 * STORAGE_GB * scale },
  { category: 'catalogs' as const, label: 'Catalogs', bytes: 5.1 * STORAGE_GB * scale },
  { category: 'process' as const, label: 'Processing results', bytes: 1.3 * STORAGE_GB * scale },
  { category: 'attachments' as const, label: 'Task attachments', bytes: 0.4 * STORAGE_GB * scale },
  { category: 'versions' as const, label: 'Previous versions', bytes: 0.2 * STORAGE_GB * scale },
  { category: 'trash' as const, label: 'Trash', bytes: 0.6 * STORAGE_GB * scale }
];

/** The menu-bar widget in its four approved states, from the same fixtures the tests use. */
function ActivityWidgetDemo() {
  const { language } = useI18n();
  const t = widgetTranslator(language);
  const states = [
    { title: 'list', snapshot: WIDGET_LIST, mode: 'list' as const },
    { title: 'finishing', snapshot: WIDGET_FINISHING, mode: 'list' as const },
    { title: 'pill', snapshot: WIDGET_LIST, mode: 'pill' as const },
    { title: 'done', snapshot: WIDGET_DONE, mode: 'list' as const },
    { title: 'previews', snapshot: WIDGET_PREVIEWS, mode: 'list' as const }
  ];
  return (
    <div className="flex flex-wrap items-start gap-6">
      {states.map(state => (
        <figure key={state.title} className="flex flex-col gap-2">
          <figcaption className="text-caption text-ink-muted">{state.title}</figcaption>
          <ActivityWidget snapshot={state.snapshot} mode={state.mode} t={t} onAction={() => {}} />
        </figure>
      ))}
    </div>
  );
}

const SHARE_PEOPLE = [
  { name: 'Olena', taken: 41.2, goal: 65 },
  { name: 'Roma', taken: 12.7, goal: 0 },
  { name: 'Zheka', taken: 56.4, goal: 0 },
  { name: 'Maksym', taken: 0, goal: 0 },
  { name: 'Ira', taken: 8.9, goal: 0 }
];

function ShareSliderDemo() {
  const [shares, setShares] = useState([45, 24, 60, 15, 24]);
  const [live, setLive] = useState<{ place: number; value: number } | null>(null);
  const [limit, setLimit] = useState<ShareLimit | null>(null);
  const free = 192 - shares.reduce((sum, share) => sum + share, 0);
  const moved = live ? live.value - shares[live.place]! : 0;
  return (
    <div className="flex w-full max-w-xl flex-col gap-6">
      <span className={limit === 'max' ? 'text-error' : 'text-ink-muted'}>
        {free - moved} GB left
      </span>
      {SHARE_PEOPLE.map((person, place) => {
        const share = shares[place]!;
        const seen = live?.place === place ? live.value : share;
        return (
          <div key={person.name} className="flex items-center gap-6">
            <span className="w-20 flex-none">{person.name}</span>
            <ShareSlider
              value={share}
              min={Math.ceil(person.taken)}
              max={share + free}
              scale={100}
              taken={person.taken}
              wants={Math.max(0, person.goal - share)}
              place={place}
              label={`Share: ${person.name}`}
              valueText={value => `${value} GB`}
              onDrag={value => setLive(value === null ? null : { place, value })}
              onCommit={value => {
                setLive(null);
                setShares(list => list.map((old, index) => (index === place ? value : old)));
              }}
              onLimit={setLimit}
            />
            <span className="w-24 flex-none text-end tabular-nums">
              {Math.floor(person.taken)} / {seen} GB
            </span>
          </div>
        );
      })}
    </div>
  );
}

function StorageMeterDemo() {
  const [selected, setSelected] = useState<
    'materials' | 'catalogs' | 'process' | 'attachments' | 'versions' | 'trash' | null
  >(null);
  const variants = [
    { title: 'calm', scale: 0.5, reserved: 0, level: 'ok' as const },
    { title: '80 %', scale: 1, reserved: 0.3, level: 'warning' as const, word: 'Almost full' },
    {
      title: '95 %',
      scale: 1.15,
      reserved: 0.4,
      level: 'critical' as const,
      word: 'Space is running out'
    },
    { title: 'full', scale: 1.27, reserved: 0, level: 'full' as const, word: 'No space left' }
  ];
  return (
    <div className="flex w-full flex-col gap-6">
      {variants.map(variant => {
        const segments = storageSegments(variant.scale);
        const used = segments.reduce((sum, segment) => sum + segment.bytes, 0);
        return (
          <StorageMeter
            key={variant.title}
            segments={segments}
            reservedBytes={variant.reserved * STORAGE_GB}
            capacityBytes={15 * STORAGE_GB}
            level={variant.level}
            selected={selected}
            onSelect={setSelected}
            formatBytes={storageBytes}
            formatShare={storageShare}
            labels={{
              name: 'Space storage',
              summary: `Used ${storageBytes(used)} of 15 GB`,
              reserved: 'Being written',
              free: 'Free',
              ...(variant.word ? { level: variant.word } : {})
            }}
          />
        );
      })}
      <div className="flex max-w-sm flex-col gap-2">
        <StorageMeter
          compact
          segments={storageSegments(0.8)}
          reservedBytes={0.5 * STORAGE_GB}
          capacityBytes={15 * STORAGE_GB}
          onSelect={setSelected}
          selected={selected}
          formatBytes={storageBytes}
          formatShare={storageShare}
          labels={{
            name: 'Space storage',
            summary: 'Used 9.4 GB of 15 GB',
            reserved: 'Being written',
            free: 'Free'
          }}
        />
      </div>
      <StorageMeter
        segments={storageSegments(0.3)}
        outside={{
          category: 'trash',
          label: 'Trash',
          bytes: 2 * STORAGE_GB,
          note: 'takes no space'
        }}
        reservedBytes={0}
        capacityBytes={15 * STORAGE_GB}
        formatBytes={storageBytes}
        formatShare={storageShare}
        labels={{
          name: 'Space storage',
          summary: 'Used 3.5 GB of 15 GB (display only)',
          reserved: 'Being written',
          free: 'Free'
        }}
      />
    </div>
  );
}

/** A list and the panel its rows open in: the edge moves, Escape puts the panel away. */
function SidePanelStory() {
  const [open, setOpen] = useState<string | null>('First row');
  const host = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const size = useSidePanelWidth({
    section: 'design',
    owner: 'design',
    hostWidth: useInnerWidth(host),
    reserve: 200
  });
  return (
    <div ref={host} className="ds-side-panel">
      <div ref={list}>
        {['First row', 'Second row'].map(name => (
          <Button key={name} variant="ghost" onClick={() => setOpen(name)}>
            {name}
          </Button>
        ))}
      </div>
      {open && (
        <SidePanel
          label="Details"
          title={open}
          closeLabel="Close"
          widthLabel="Panel width"
          size={size}
          onClose={() => setOpen(null)}
          returnFocus={() => list.current?.querySelector('button')}
          footer={<Button size="sm">Action</Button>}
        >
          <p>{Math.round(size.width)}px</p>
        </SidePanel>
      )}
    </div>
  );
}

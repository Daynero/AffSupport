import { followInApp, TOOL_STATE, BACKGROUND_WORK } from '../model';
import type { MockPerson, MockSpace, ToolId } from '../model';
import { Badge } from '../../../components/ui';

const SIZE_CLASS = { sm: 'np-size-sm', md: 'np-size-md', lg: 'np-size-lg' } as const;

type Size = keyof typeof SIZE_CLASS;

function join(...parts: Array<string | false | undefined>): string {
  return parts.filter(Boolean).join(' ');
}

/** A space is always a square tile with letters; never a circle. */
export function SpaceTile({
  space,
  size = 'md',
  className
}: {
  space: MockSpace;
  size?: Size;
  className?: string;
}) {
  return (
    <span
      className={join('np-tile', SIZE_CLASS[size], `np-tone-${space.tone}`, className)}
      aria-hidden="true"
    >
      {space.mark}
      {space.attention && <span className="np-tile-flag" />}
    </span>
  );
}

/** A person is always a circle with initials. Online is not shown: quiet by default. */
export function PersonAvatar({
  person,
  size = 'md',
  className
}: {
  person: MockPerson;
  size?: Size;
  className?: string;
}) {
  return (
    <span className={join('np-avatar', SIZE_CLASS[size], className)} aria-hidden="true">
      {person.initials}
    </span>
  );
}

export function AvatarStack({
  people,
  max = 3,
  href,
  onPress,
  label
}: {
  people: ReadonlyArray<MockPerson>;
  max?: number;
  href?: string;
  onPress?: () => void;
  label?: string;
}) {
  const shown = people.slice(0, max);
  const rest = people.length - shown.length;
  const body = (
    <>
      {shown.map(person => (
        <PersonAvatar key={person.id} person={person} size="sm" className="np-stack-item" />
      ))}
      {rest > 0 && <span className="np-stack-more">+{rest}</span>}
    </>
  );
  const name = label ?? 'Учасники';
  if (href) {
    return (
      <a
        className="np-stack"
        href={href}
        aria-label={name}
        onClick={event => {
          if (onPress) followInApp(event, onPress);
        }}
      >
        {body}
      </a>
    );
  }
  return (
    <button type="button" className="np-stack" aria-label={name} onClick={onPress}>
      {body}
    </button>
  );
}

/** A ring of progress. `value` runs from 0 to 1. */
export function ProgressRing({
  value,
  size = 16,
  label
}: {
  value: number;
  size?: number;
  label?: string;
}) {
  const stroke = 2;
  const radius = (size - stroke) / 2;
  const circumference = 2 * Math.PI * radius;
  const clamped = Math.min(1, Math.max(0, value));
  const centre = size / 2;
  return (
    <svg
      className="np-ring"
      width={size}
      height={size}
      viewBox={`0 0 ${size} ${size}`}
      role="img"
      aria-label={label ?? `${Math.round(clamped * 100)}%`}
    >
      <circle
        className="np-ring-track"
        cx={centre}
        cy={centre}
        r={radius}
        strokeWidth={stroke}
        fill="none"
      />
      <circle
        className="np-ring-fill"
        cx={centre}
        cy={centre}
        r={radius}
        strokeWidth={stroke}
        fill="none"
        strokeLinecap="round"
        strokeDasharray={`${circumference * clamped} ${circumference}`}
        transform={`rotate(-90 ${centre} ${centre})`}
      />
    </svg>
  );
}

/** What a tool shows beside its name: a count of mine, or a rendering in progress. */
export function ToolMark({ tool, compact = false }: { tool: ToolId; compact?: boolean }) {
  const state = TOOL_STATE[tool];
  if (!state) return null;
  if (state.progress !== undefined) {
    return <ProgressRing value={state.progress} label="Триває" />;
  }
  if (state.count) {
    if (compact)
      return <span className="np-dot np-dot-primary" aria-label={`${state.count}`} role="img" />;
    return (
      <Badge color="secondary" variant="soft" size="xs">
        {state.count}
      </Badge>
    );
  }
  return null;
}

/** The quiet dot of the program's state; a ring around it only while work runs. */
export function StatusDot({
  withWork = false,
  off = false
}: {
  withWork?: boolean;
  /** The local program is not connected. */
  off?: boolean;
}) {
  const working = !off && withWork && BACKGROUND_WORK.length > 0;
  return (
    <span
      className={join('np-status', working && 'is-working', off && 'is-off')}
      role="img"
      aria-label={off ? 'Програму не підключено' : working ? 'Soty працює' : 'Soty підключено'}
    >
      <span className="np-status-dot" />
    </span>
  );
}

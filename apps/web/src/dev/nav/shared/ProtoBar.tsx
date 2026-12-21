import { useState } from 'react';
import { ChevronDown, SlidersHorizontal } from 'lucide-react';
import {
  buildRoute,
  followInApp,
  PROTO_STATES,
  routeHref,
  STANDALONE,
  useProtoNav,
  VARIANTS
} from '../model';
import type { ProtoState, VariantId } from '../model';
import { IconButton, SegmentedControl, Select, Switch } from '../../../components/ui';
import { ICON_SIZE, ICON_STROKE } from '../../../components/icons';

const STORAGE_KEY = 'soty.nav-proto.bar';

function readCollapsed(): boolean {
  try {
    return window.localStorage.getItem(STORAGE_KEY) === 'collapsed';
  } catch {
    return false;
  }
}

function writeCollapsed(value: boolean) {
  try {
    window.localStorage.setItem(STORAGE_KEY, value ? 'collapsed' : 'open');
  } catch {
    /* a private window keeps it for the session only */
  }
}

/** The prototype's own control: not part of the design under test. */
export function ProtoBar() {
  const nav = useProtoNav();
  const [collapsed, setCollapsed] = useState(readCollapsed);

  const toggle = (next: boolean) => {
    setCollapsed(next);
    writeCollapsed(next);
  };

  /** Same place in another variant; the hub exists only in C. */
  const switchTo = (variant: VariantId) => {
    const place = nav.place === 'hub' && variant !== 'c' ? 'explorer' : nav.place;
    const target = buildRoute({
      variant,
      place,
      sub: nav.sub,
      spaceId: nav.spaceId,
      more: nav.more,
      state: nav.state
    });
    window.history.pushState(null, '', routeHref(target));
    window.dispatchEvent(new PopStateEvent('popstate'));
  };

  if (collapsed) {
    return (
      <div className="np-protobar is-collapsed">
        <IconButton
          label="Показати панель прототипу"
          variant="ghost"
          size="sm"
          onClick={() => toggle(false)}
        >
          <SlidersHorizontal size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
        </IconButton>
      </div>
    );
  }
  return (
    <div className="np-protobar" role="toolbar" aria-label="Панель прототипу">
      {!STANDALONE && (
        <>
          <a
            className="np-protobar-link"
            href="/design/nav"
            onClick={event => followInApp(event, () => nav.toVariant(null))}
          >
            Варіанти
          </a>
          <SegmentedControl<VariantId>
            label="Варіант"
            size="xs"
            value={nav.variant ?? 'a'}
            onChange={switchTo}
            options={VARIANTS.map(variant => ({
              value: variant.id,
              label: variant.id.toUpperCase(),
              title: variant.name
            }))}
          />
        </>
      )}
      <Switch size="sm" label="11 інструментів" checked={nav.more} onChange={nav.setMore} />
      {nav.variant === 'c' && (
        <Select
          size="sm"
          className="np-protobar-state"
          aria-label="Стан оболонки"
          value={nav.state}
          onChange={value => nav.setState(value as ProtoState)}
          options={PROTO_STATES.map(item => ({ value: item.id, label: item.label }))}
        />
      )}
      <IconButton
        label="Згорнути панель прототипу"
        variant="ghost"
        size="sm"
        onClick={() => toggle(true)}
      >
        <ChevronDown size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
      </IconButton>
    </div>
  );
}

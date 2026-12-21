import { useState } from 'react';
import { ChevronDown, Moon, SlidersHorizontal, Sun } from 'lucide-react';
import { buildRoute, followInApp, useProtoNav, VARIANTS } from '../model';
import type { VariantId } from '../model';
import { IconButton, SegmentedControl, Switch } from '../../../components/ui';
import { ICON_SIZE, ICON_STROKE } from '../../../components/icons';
import { useTheme } from '../../../lib/theme';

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
  const { theme, toggleTheme } = useTheme();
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
      more: nav.more
    });
    window.history.pushState(null, '', target);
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
      <Switch size="sm" label="+5 інструментів" checked={nav.more} onChange={nav.setMore} />
      <IconButton
        label={theme === 'dark' ? 'Світла тема' : 'Темна тема'}
        variant="ghost"
        size="sm"
        onClick={() => toggleTheme()}
      >
        {theme === 'dark' ? (
          <Sun size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
        ) : (
          <Moon size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
        )}
      </IconButton>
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

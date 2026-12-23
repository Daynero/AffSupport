import { Laptop } from 'lucide-react';
import {
  followInApp,
  MY_SETTINGS_LABEL,
  COMPUTER_LABEL,
  SPACE_SETTINGS_LABEL,
  ME,
  settingsPages,
  useProtoNav
} from '../model';
import type { MockSpace, SettingsOwner, SettingsPageId } from '../model';
import { ICON_SIZE, ICON_STROKE } from '../../../components/icons';
import { PersonAvatar, SpaceTile } from './identity';
import { SettingsPaneBody } from './settings-pages';
import { SETTINGS_TITLES } from './settings-titles';

export function OwnerHeading({
  owner,
  space,
  size = 'md'
}: {
  owner: SettingsOwner;
  space: MockSpace;
  size?: 'sm' | 'md';
}) {
  return (
    <div className={`np-owner np-owner-${size}`}>
      {owner === 'space' && (
        <>
          <SpaceTile space={space} size={size} />
          <span className="np-owner-name">{space.name}</span>
        </>
      )}
      {owner === 'me' && (
        <>
          <PersonAvatar person={ME} size={size} />
          <span className="np-owner-name">{MY_SETTINGS_LABEL}</span>
        </>
      )}
      {owner === 'computer' && (
        <>
          <span className={`np-computer-tile np-size-${size}`} aria-hidden="true">
            <Laptop size={ICON_SIZE} strokeWidth={ICON_STROKE} />
          </span>
          <span className="np-owner-name">{COMPUTER_LABEL}</span>
        </>
      )}
    </div>
  );
}

const OWNER_NAME: Record<SettingsOwner, string> = {
  space: SPACE_SETTINGS_LABEL,
  me: MY_SETTINGS_LABEL,
  computer: COMPUTER_LABEL
};

const ALL_OWNERS: ReadonlyArray<SettingsOwner> = ['space', 'me', 'computer'];

export function SettingsNav({
  current,
  owners = ALL_OWNERS,
  hrefFor,
  onPick
}: {
  current: SettingsPageId;
  owners?: ReadonlyArray<SettingsOwner>;
  hrefFor: (id: SettingsPageId) => string;
  onPick: (id: SettingsPageId) => void;
}) {
  const { space } = useProtoNav();
  return (
    <nav className="np-snav" aria-label="Налаштування">
      {owners.map(owner => (
        <section key={owner} className="np-snav-owner" aria-label={OWNER_NAME[owner]}>
          <OwnerHeading owner={owner} space={space} size="sm" />
          <ul className="np-snav-list">
            {settingsPages(owner).map(page => (
              <li key={page.id}>
                <a
                  className={`np-snav-link${page.id === current ? ' is-current' : ''}`}
                  href={hrefFor(page.id)}
                  aria-current={page.id === current ? 'page' : undefined}
                  onClick={event => followInApp(event, () => onPick(page.id))}
                >
                  {page.label}
                </a>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </nav>
  );
}

/** One page of settings: its name and its form. */
export function SettingsPane({ page }: { page: SettingsPageId }) {
  const { space } = useProtoNav();
  const owner = settingsPages('space').some(item => item.id === page)
    ? 'space'
    : settingsPages('me').some(item => item.id === page)
      ? 'me'
      : 'computer';
  return (
    <section className="np-pane" aria-labelledby="np-pane-title">
      <div className="np-pane-owner">
        <OwnerHeading owner={owner} space={space} size="sm" />
      </div>
      <h2 id="np-pane-title" className="np-pane-title">
        {SETTINGS_TITLES[page]}
      </h2>
      <SettingsPaneBody page={page} />
    </section>
  );
}

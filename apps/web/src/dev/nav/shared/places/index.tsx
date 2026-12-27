import type { PlaceId } from '../../model';
import { ExplorerPlace } from './explorer';
import { AccountsPlace, CatalogsPlace, LaunchesPlace, StudioPlace, TasksPlace } from './work';
import { HistoryPlace, MembersPlace, StoragePlace, TrashPlace } from './team';
import {
  AdminPlace,
  AlmanacPlace,
  GenericToolPlace,
  NotificationsPlace,
  SpacesPlace,
  ToolsPlace
} from './misc';

export { MembersList, StorageSummary, HistoryTimeline } from './team';

/** The stub screen of a place, with its own page bar. `settings` and `hub` are the shell's. */
export function PlaceView({
  place,
  sub,
  folders = true
}: {
  place: PlaceId;
  sub: string | null;
  /** False when the shell lists the folders itself, so the explorer keeps one column. */
  folders?: boolean;
}) {
  switch (place) {
    case 'settings':
    case 'hub':
      return null;
    case 'explorer':
      return <ExplorerPlace sub={sub} folders={folders} />;
    case 'tasks':
      return <TasksPlace />;
    case 'launches':
      return <LaunchesPlace />;
    case 'studio':
      return <StudioPlace />;
    case 'catalogs':
      return <CatalogsPlace />;
    case 'accounts':
      return <AccountsPlace />;
    case 'members':
      return <MembersPlace />;
    case 'storage':
      return <StoragePlace />;
    case 'trash':
      return <TrashPlace />;
    case 'history':
      return <HistoryPlace />;
    case 'ad-library':
    case 'landings':
    case 'offers':
    case 'domains':
    case 'stats':
      return <GenericToolPlace tool={place} />;
    case 'tools':
      return <ToolsPlace />;
    case 'almanac':
      return <AlmanacPlace />;
    case 'spaces':
      return <SpacesPlace />;
    case 'admin':
      return <AdminPlace />;
    case 'notifications':
      return <NotificationsPlace />;
  }
}

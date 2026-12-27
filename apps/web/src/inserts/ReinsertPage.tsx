/**
 * Replace inserts (088), a tool of the Studio: the same page as auto inserts, in the mode where
 * the main video is a finished one and the places are its old inserts.
 */

import type { StudioToolProps } from '../studio/tools';
import InsertsPage from './InsertsPage';
import { REINSERT_TOOL } from './project';

export default function ReinsertPage(props: StudioToolProps) {
  return <InsertsPage {...props} mode={REINSERT_TOOL} />;
}

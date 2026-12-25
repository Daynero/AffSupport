/*
 * A space opened by its address (092, FR-004): the code of every level it needs, asked for side by
 * side. Root imports this one small module when the address is a space; the levels below it would
 * otherwise each wait for the one above to load and run before asking for their own.
 */
const SECTION_CODE: Record<string, () => Promise<unknown>> = {
  '': () => import('./explorer/ExplorerShell'),
  tasks: () => import('./tasks/TaskSpace'),
  launches: () => import('./launches/LaunchSpace'),
  accounts: () => import('./accounts/AccountSpace'),
  studio: () => import('../studio/StudioSection')
};

export function loadSpaceCode(pathname: string): Promise<unknown> {
  const segment = pathname.split('/')[3] ?? '';
  return Promise.all([
    import('../ProtectedSoty'),
    import('./TeamSpace'),
    import('./workspace/WorkspaceShell'),
    segment === 'members' ? null : (SECTION_CODE[segment] ?? SECTION_CODE[''])!()
  ]);
}

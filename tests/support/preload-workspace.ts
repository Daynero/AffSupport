/**
 * TeamSpace loads the workspace and its explorer lazily. A test file that enters
 * a space imports this, so their first transform happens while the file is
 * collected — not inside its first test, where seconds of it count against that
 * test's timeout on a loaded machine.
 */
import '../../apps/web/src/team/workspace/WorkspaceShell';
import '../../apps/web/src/team/explorer/ExplorerShell';

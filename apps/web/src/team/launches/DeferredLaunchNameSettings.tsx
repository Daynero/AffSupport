import { deferredSessionDialog } from './deferredSessionDialog';

// Opened only from a button, so it rides in the launch editor's chunk — warmed 1.5 s after the
// board is read — instead of the board's first file (096: LAUNCH_ROOT_CEILING).
export const DeferredLaunchNameSettings = deferredSessionDialog(
  module => module.LaunchNameSettings,
  'launchNameSettings',
  props => props.onClose()
).Deferred;

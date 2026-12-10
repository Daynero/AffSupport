# Finder media actions

Soty ships a small Finder Sync extension that adds one **Soty** submenu to the
Finder context menu. It shows only the actions every selected file allows:

| Selection   | Actions                                 |
| ----------- | --------------------------------------- |
| Videos      | Compress, Compress and trim, Transcribe |
| Audio       | Transcribe                              |
| Still image | Convert → PNG, JPEG, WebP               |

A mixed selection gets the intersection; when that is empty, or a file is none
of the above, there is no Soty menu. Image output targets are intentionally
limited to PNG, JPEG, and WebP. HEIC/HEIF is accepted as an input when the
media engine can decode it, but is not offered as an output. Dev and beta
builds title the root after their variant (for example "Soty Dev").

## Runtime flow

1. The Finder extension checks only inexpensive file metadata, snapshots the
   selected paths while Finder builds the contextual submenu, and never
   re-queries the transient selection from the click callback. It never encodes
   media inside Finder.
2. The payload `{kind, paths, format?}` (`kind` is `transcription`, `compress`,
   `compress-trim` or `image-conversion`; `format` only for the last) is sent
   through a private macOS Service pasteboard type to the containing Soty app.
3. The launcher forwards it unchanged to `POST /native/actions` on the loopback
   Agent using a random per-process native token. The browser API token cannot
   call these routes. A 400, 409 or 501 is shown as a failure with its own
   words. An Agent older than `/native/actions` (404, mid-update) still takes
   image conversion through `/native/media-actions/images/convert`.
4. `MediaActionQueue` serializes conversions. Each executor writes a hidden
   temporary file beside the source, validates it, and publishes it with
   no-overwrite semantics.
5. The launcher polls `GET /native/activity` for the accepted ids. Successful
   output simply appears next to the original; failures are surfaced from the
   Soty menu-bar item. Only polls in which nothing moved count toward the
   30-minute stall limit, so long transcriptions are not cut short.

The extension must be enabled once in macOS System Settings. Soty exposes the
system management screen from its menu and offers it once after the feature is
installed. The isolated development build also uses its own executable name,
Service name, bundle identifiers, port, and Agent lock so it can run beside the
stable app without taking over the stable Finder bridge.

## Naming and safety

- `photo.heic` converted to JPEG becomes `photo.jpg`.
- Existing targets are preserved: the next names are `photo_2.jpg`,
  `photo_3.jpg`, and so on.
- A conversion to the source's existing format is disabled or skipped.
- Animated inputs are rejected instead of silently losing animation.
- JPEG output composites transparency over white.
- A request is limited to 100 absolute paths and is accepted only on macOS.

## Video extension point

The bridge is namespaced under `/native/media-actions`, and the queue uses a
job `kind` rather than exposing encoder details to Finder. A future video
feature can add a `video-transcode` job and `/videos/transcode` endpoint while
reusing authentication, queuing, lifecycle drain, collision-safe publishing,
status polling, and Finder error handling. Video presets and cancellation stay
inside the video executor instead of growing the Finder extension.

/** A file that cannot be fetched must not hold the others back for longer than this. */
const PATIENCE = 4_000;

export type Clips = {
  /** Fetches the files one after another. Until a file is here, its still picture stands. */
  load(): Promise<void>;
  /** Plays or stops one clip; a stopped clip goes back to its first frame. */
  play(holder: HTMLElement, on: boolean): void;
  stop(): void;
  destroy(): void;
};

/** The live clips inside one scene. Only the clip whose word is said plays. */
export function createClips(root: HTMLElement): Clips {
  const videos = [...root.querySelectorAll('video')];
  const playing = new Set<HTMLVideoElement>();
  let gone = false;
  let loading: Promise<void> | null = null;

  const halt = (video: HTMLVideoElement) => {
    if (!playing.delete(video)) return;
    video.pause();
    video.currentTime = 0;
  };

  const fetchOne = (video: HTMLVideoElement) =>
    new Promise<void>(resolve => {
      const timer = window.setTimeout(resolve, PATIENCE);
      video.oncanplaythrough = video.onerror = () => {
        window.clearTimeout(timer);
        resolve();
      };
      video.preload = 'auto';
      video.src = video.dataset.src ?? '';
      video.load();
    });

  return {
    load() {
      loading ??= (async () => {
        for (const video of videos) {
          if (gone) return;
          await fetchOne(video);
        }
      })();
      return loading;
    },
    play(holder, on) {
      const video = holder.querySelector('video');
      if (!video?.getAttribute('src') || on === playing.has(video)) return;
      if (!on) return halt(video);
      playing.add(video);
      // Refused (a phone saving power, say): the still picture under the clip stays.
      void Promise.resolve(video.play()).catch(() => {});
    },
    stop() {
      [...playing].forEach(halt);
    },
    destroy() {
      gone = true;
      [...playing].forEach(halt);
      for (const video of videos) {
        video.oncanplaythrough = video.onerror = null;
        if (!video.getAttribute('src')) continue;
        video.removeAttribute('src');
        video.load();
      }
    }
  };
}

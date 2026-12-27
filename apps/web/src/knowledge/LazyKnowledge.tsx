import { lazy, type ComponentType } from 'react';

/**
 * 094 — the guide's code, fetched only when asked for: the pins' layer after the state says
 * there is a pin to draw, the popover and the atlas on a press. No idle warm-up: a person
 * who never presses a pin never downloads them.
 *
 * A chunk that fails to arrive draws nothing — the guide is a layer over the product, and a
 * "could not load" where a pin would have been is worse than no pin.
 */
function quietLazy<Props extends object>(load: () => Promise<ComponentType<Props>>) {
  return lazy(() =>
    load().then(
      component => ({ default: component }),
      () => ({ default: (() => null) as ComponentType<Props> })
    )
  );
}

export const LazyKnowledgeLayer = quietLazy(() =>
  import('./KnowledgeLayer').then(module => module.KnowledgeLayer)
);

export const LazyKnowledgePopover = quietLazy(() =>
  import('./KnowledgeSurface').then(module => module.KnowledgePopover)
);

export const LazyAtlas = quietLazy(() =>
  import('./KnowledgeSurface').then(module => module.KnowledgeAtlas)
);

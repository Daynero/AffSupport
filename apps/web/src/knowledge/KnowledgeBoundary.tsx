import { Component, type ReactNode } from 'react';
import { analytics } from '../analytics/service';

/**
 * 094 — the guide's own error boundary, inside its lazy root: a guide that fails draws nothing
 * and says so in the journal (`error_occurred`, `knowledge:render:render_failed`), and the
 * page under it stays as it was. The guide is a layer over the product; it must never be the
 * reason a screen goes blank.
 */
export class KnowledgeBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }

  override componentDidCatch(): void {
    analytics.track('error_occurred', {
      error_category: 'knowledge_guide',
      error_stage: 'render',
      error_code: 'render_failed',
      error_fingerprint: 'knowledge:render:render_failed',
      outcome: 'failure'
    });
  }

  override render(): ReactNode {
    return this.state.failed ? null : this.props.children;
  }
}

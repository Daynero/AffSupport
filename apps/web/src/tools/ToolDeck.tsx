import { Component, createRef, type ReactNode } from 'react';
import { toolTabIndex } from '../lib/motion-registry';
import { toolByPath, type WebTool } from '../lib/tool-registry';
import { poseOf, swipePanes, type Pose } from './pane-motion';
import { ToolActiveContext } from './tool-active';
import { ToolTabs } from './ToolTabs';
import '../styles/tool-deck.lazy.css';

interface Props {
  path: string;
  render: (tool: WebTool) => ReactNode;
}
interface State {
  /** Every tool opened since the strip came on screen, in the order they were opened. */
  opened: readonly string[];
}
interface Before {
  frame: { top: number; left: number; width: number };
  poses: { from: Pose | null; to: Pose | null };
}

/**
 * The free tools behind one strip of tabs.
 *
 * A tool stays mounted once it has been opened, so its files, its progress and
 * its open settings are where they were left; only the one on screen is shown.
 * A class, because the move starts from where the panes stood *before* the new
 * one was committed, and `getSnapshotBeforeUpdate` is the one place React lets
 * that be read.
 */
export class ToolDeck extends Component<Props, State, Before | null> {
  state: State = { opened: [this.props.path] };
  private deck = createRef<HTMLDivElement>();

  static getDerivedStateFromProps({ path }: Props, { opened }: State): State | null {
    return opened.includes(path) ? null : { opened: [...opened, path] };
  }

  private pane(path: string) {
    return this.deck.current?.querySelector<HTMLElement>(`[data-pane="${path}"]`) ?? null;
  }

  /**
   * A pane that comes on screen brings its rows as they were: to the browser each is an element
   * drawn for the first time, and it would fade in as a file just added (tool-bench.css). The mark
   * goes once the pane has been drawn; React holds `data-still` constant and never puts it back.
   */
  private frame = 0;
  private stir(path: string) {
    cancelAnimationFrame(this.frame);
    // The first frame draws the pane, the second begins after that.
    this.frame = requestAnimationFrame(() => {
      this.frame = requestAnimationFrame(() => this.pane(path)?.removeAttribute('data-still'));
    });
  }

  componentDidMount() {
    this.stir(this.props.path);
  }

  componentWillUnmount() {
    cancelAnimationFrame(this.frame);
  }

  getSnapshotBeforeUpdate(previous: Props): Before | null {
    if (previous.path === this.props.path || !this.deck.current) return null;
    this.pane(this.props.path)?.setAttribute('data-still', '');
    const { top, left, width } = this.deck.current.getBoundingClientRect();
    return {
      frame: { top, left, width },
      poses: { from: poseOf(this.pane(previous.path)), to: poseOf(this.pane(this.props.path)) }
    };
  }

  componentDidUpdate(previous: Props, _state: State, before: Before | null) {
    const to = this.pane(this.props.path);
    if (!before || !to) return;
    this.stir(this.props.path);
    swipePanes({
      from: this.pane(previous.path),
      to,
      direction: toolTabIndex(this.props.path) > toolTabIndex(previous.path) ? 1 : -1,
      ...before
    });
  }

  render() {
    const { path, render } = this.props;
    return (
      <>
        <div className="tool-tabs-row">
          <ToolTabs path={path} />
        </div>
        <div ref={this.deck} className="tool-deck">
          {this.state.opened.map(opened => {
            const tool = toolByPath(opened);
            const active = opened === path;
            return tool ? (
              <div
                key={opened}
                className="tool-pane"
                data-pane={opened}
                data-still=""
                hidden={!active}
                inert={!active}
              >
                <ToolActiveContext.Provider value={active}>
                  {render(tool)}
                </ToolActiveContext.Provider>
              </div>
            ) : null;
          })}
        </div>
      </>
    );
  }
}

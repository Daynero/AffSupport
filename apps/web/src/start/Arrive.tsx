import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentType,
  type ReactNode
} from 'react';
import { Button, Skeleton } from '../components/ui/index';
import { useI18n } from '../i18n';

const ARRIVE = 300;
/** How long a lost request waits before it is asked again, in milliseconds. */
const AGAIN = 1_500;

/**
 * What was fetched late fades into the place kept for it. Animated from here and not by a style
 * rule: the stages copy their picture when it leaves, and a copy would play the rule again.
 */
function Arrive({ children }: { children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (typeof box.current?.animate === 'function')
      box.current.animate([{ opacity: 0 }, { opacity: 1 }], ARRIVE);
  }, []);
  return (
    <div ref={box} className="home-arrive">
      {children}
    </div>
  );
}

/**
 * A demo in a chunk of its own. Its shape stands in while it loads; a lost request is asked once
 * more by itself, and after that by the person.
 */
export function livePart<Props extends object>(
  load: () => Promise<{ default: ComponentType<Props> }>
) {
  let loaded: ComponentType<Props> | null = null;
  return function LivePart(props: Props) {
    const { t } = useI18n();
    const [View, setView] = useState(() => loaded);
    const [lost, setLost] = useState(false);
    useEffect(() => {
      if (loaded || lost) return;
      let here = true;
      void load()
        .catch(() => new Promise(resolve => setTimeout(resolve, AGAIN)).then(load))
        .then(
          module => {
            loaded = module.default;
            if (here) setView(() => module.default);
          },
          () => here && setLost(true)
        );
      return () => {
        here = false;
      };
    }, [lost]);
    if (View)
      return (
        <Arrive>
          <View {...props} />
        </Arrive>
      );
    if (!lost) return <Skeleton className="home-wait" shape="block" count={6} />;
    return (
      <div className="home-wait is-lost">
        <Button variant="outline" onClick={() => setLost(false)}>
          {t('uploadsRetry')}
        </Button>
      </div>
    );
  };
}

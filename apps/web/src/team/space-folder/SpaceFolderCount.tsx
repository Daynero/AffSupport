import { Badge } from '../../components/ui/index';
import { useLingering } from './lingering';

/** How many files are stuck: it grows in where it stands, and moves nothing around it. */
export function SpaceFolderCount({ value }: { value: number }) {
  const { shown, leaving } = useLingering(value || null);
  return shown === null ? null : (
    <span className="sf-count" data-leaving={leaving} aria-hidden="true">
      <Badge color="error" variant="solid" size="xs">
        {shown}
      </Badge>
    </span>
  );
}

import { useState } from 'react';

/**
 * A product picture with its size written down, so the page does not move when it arrives.
 * The files are screenshots of the beta (public/landing/); until one exists, the frame keeps
 * its proportions and shows nothing rather than a broken-image mark.
 */
export function ProductShot({
  file,
  width,
  height,
  alt,
  variant,
  priority = false
}: {
  file: string;
  width: number;
  height: number;
  alt: string;
  variant: 'hero' | 'card';
  /** The first screen's picture loads at once; everything below it waits to be near. */
  priority?: boolean;
}) {
  const [missing, setMissing] = useState(false);
  return (
    <figure className={`public-shot public-shot--${variant}${missing ? ' is-missing' : ''}`}>
      <img
        src={`/landing/${file}`}
        width={width}
        height={height}
        alt={alt}
        loading={priority ? 'eager' : 'lazy'}
        decoding="async"
        {...(priority ? { fetchPriority: 'high' as const } : {})}
        onError={() => setMissing(true)}
      />
    </figure>
  );
}

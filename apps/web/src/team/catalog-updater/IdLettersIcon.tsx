import type { SVGProps } from 'react';

/**
 * «ID» drawn in the stroke of the icons beside it (owner, 2026-12-05: «напис ID в стилі букви
 * T»): the products' IDs toggle read as «#», which says nothing about IDs.
 */
export function IdLettersIcon({
  size = 24,
  strokeWidth = 2,
  ...props
}: SVGProps<SVGSVGElement> & { size?: number | string; strokeWidth?: number | string }) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      {...props}
    >
      <path d="M4 5h4M6 5v14M4 19h4" />
      <path d="M12 5h3a7 7 0 0 1 0 14h-3z" />
    </svg>
  );
}

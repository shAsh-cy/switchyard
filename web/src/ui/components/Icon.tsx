/**
 * Inline SVG icons on a 16 by 16 grid, drawn in currentColor so they take the
 * colour of the text around them. Icons are decorative: the control that
 * holds one carries the accessible name.
 */
const S = { fill: "none", stroke: "currentColor", strokeWidth: 1.5, strokeLinecap: "round", strokeLinejoin: "round" } as const;
const F = { fill: "currentColor", stroke: "none" } as const;

const paths = {
  play: <path {...F} d="M4.5 2.75v10.5L13 8z" />,
  pause: (
    <>
      <rect {...F} x="3.5" y="3" width="3" height="10" rx="0.75" />
      <rect {...F} x="9.5" y="3" width="3" height="10" rx="0.75" />
    </>
  ),
  "step-back": (
    <>
      <path {...F} d="M10.5 3v10L4 8z" />
      <rect {...F} x="11.25" y="3" width="1.5" height="10" rx="0.5" />
    </>
  ),
  "step-forward": (
    <>
      <path {...F} d="M5.5 3v10L12 8z" />
      <rect {...F} x="3.25" y="3" width="1.5" height="10" rx="0.5" />
    </>
  ),
  "jump-start": (
    <>
      <rect {...F} x="2" y="3" width="1.5" height="10" rx="0.5" />
      <path {...F} d="M9 3v10L4 8zM14 3v10L9 8z" />
    </>
  ),
  "jump-end": (
    <>
      <rect {...F} x="12.5" y="3" width="1.5" height="10" rx="0.5" />
      <path {...F} d="M7 3v10l5-5zM2 3v10l5-5z" />
    </>
  ),
  "prev-payment": <path {...S} d="M8 3.5 3.5 8 8 12.5M12.5 3.5 8 8l4.5 4.5" />,
  "next-payment": <path {...S} d="M8 3.5 12.5 8 8 12.5M3.5 3.5 8 8l-4.5 4.5" />,
  "zoom-in": <path {...S} d="M7 2.5a4.5 4.5 0 1 0 0 9 4.5 4.5 0 0 0 0-9zM10.25 10.25 13.5 13.5M7 5v4M5 7h4" />,
  "zoom-out": <path {...S} d="M7 2.5a4.5 4.5 0 1 0 0 9 4.5 4.5 0 0 0 0-9zM10.25 10.25 13.5 13.5M5 7h4" />,
  "zoom-fit": <path {...S} d="M2.5 6V2.5H6M10 2.5h3.5V6M13.5 10v3.5H10M6 13.5H2.5V10M6 8h4" />,
  share: <path {...S} d="M8 2.5v8M5 5.5l3-3 3 3M3.5 9v4.5h9V9" />,
  copy: (
    <>
      <rect {...S} x="5.5" y="5.5" width="8" height="8" rx="1.5" />
      <path {...S} d="M10.5 3.5v-.25A.75.75 0 0 0 9.75 2.5h-6.5a.75.75 0 0 0-.75.75v6.5c0 .41.34.75.75.75h.25" />
    </>
  ),
  theme: (
    <>
      <circle {...S} cx="8" cy="8" r="5.5" />
      <path {...F} d="M8 2.5a5.5 5.5 0 0 1 0 11z" />
    </>
  ),
  help: (
    <>
      <circle {...S} cx="8" cy="8" r="6" />
      <path {...S} d="M6.25 6.25a1.75 1.75 0 1 1 2.5 1.6c-.45.2-.75.6-.75 1.1v.3" />
      <circle {...F} cx="8" cy="11.25" r="0.85" />
    </>
  ),
  close: <path {...S} d="M4 4l8 8M12 4l-8 8" />,
  filter: <path {...S} d="M2.5 3.5h11l-4.25 5v4l-2.5 1v-5z" />,
  "chevron-down": <path {...S} d="M4 6l4 4 4-4" />,
  "chevron-up": <path {...S} d="M4 10l4-4 4 4" />,
  "chevron-left": <path {...S} d="M10 4 6 8l4 4" />,
  "chevron-right": <path {...S} d="M6 4l4 4-4 4" />,
  recorder: (
    <>
      <path {...S} d="M2 4.5h12M2 8h12M2 11.5h12" opacity="0.45" />
      <path {...S} d="M4 4.5 9 8l3 3.5" />
      <circle {...F} cx="4" cy="4.5" r="1.5" />
      <circle {...F} cx="12" cy="11.5" r="1.5" />
    </>
  ),
  hunt: (
    <>
      <circle {...S} cx="8" cy="8" r="5" />
      <path {...S} d="M8 1.5v3M8 11.5v3M1.5 8h3M11.5 8h3" />
      <circle {...F} cx="8" cy="8" r="1.25" />
    </>
  ),
  bugs: (
    <>
      <rect {...S} x="4.75" y="4.5" width="6.5" height="9" rx="3.25" />
      <path {...S} d="M6 4.5a2 2 0 0 1 4 0M2.5 7.5h2.25M11.25 7.5h2.25M2.5 11h2.4M11.1 11h2.4M8 7v6.5" />
    </>
  ),
  sandbox: (
    <>
      <rect {...S} x="2" y="3" width="12" height="10" rx="1.5" />
      <path {...S} d="M5 6.5 7 8.25 5 10M8.5 10.5h2.5" />
    </>
  ),
  how: (
    <>
      <path {...S} d="M8 4c-1.5-1-3.5-1.25-5.5-1v9.5c2-.25 4 0 5.5 1 1.5-1 3.5-1.25 5.5-1V3c-2-.25-4 0-5.5 1zM8 4v9.5" />
    </>
  ),
} as const;

export type IconName = keyof typeof paths;

export const ICON_NAMES = Object.keys(paths) as IconName[];

export function Icon({ name, size = 16, className }: { readonly name: IconName; readonly size?: number; readonly className?: string }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      aria-hidden="true"
      focusable="false"
      className={className === undefined ? "shrink-0" : `shrink-0 ${className}`}
      data-icon={name}
    >
      {paths[name]}
    </svg>
  );
}

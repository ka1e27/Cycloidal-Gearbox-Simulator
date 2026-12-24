// Thin line icons, used only where they do a job (theme, menu, disclosure, transport controls).

const PATHS = {
  sun: ['M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8', 'M12 2.5v2', 'M12 19.5v2', 'M4.6 4.6 6 6', 'M18 18l1.4 1.4', 'M2.5 12h2', 'M19.5 12h2', 'M4.6 19.4 6 18', 'M18 6l1.4-1.4'],
  moon: ['M20 14.5A8 8 0 1 1 9.5 4 6.5 6.5 0 0 0 20 14.5Z'],
  more: ['M5 12h.01', 'M12 12h.01', 'M19 12h.01'],
  chevron: ['m6 9 6 6 6-6'],
  play: ['M7 4.5v15l12-7.5z'],
  pause: ['M8 5v14', 'M16 5v14'],
  download: ['M20 15v4a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1v-4', 'm7 10 5 5 5-5', 'M12 15V3'],
  upload: ['M20 15v4a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1v-4', 'm17 8-5-5-5 5', 'M12 3v12'],
  reset: ['M3 12a9 9 0 1 0 3-6.7L3 8', 'M3 3v5h5'],
  undo: ['M9 14 4 9l5-5', 'M4 9h10.5a5.5 5.5 0 0 1 0 11H11'],
  redo: ['m15 14 5-5-5-5', 'M20 9H9.5a5.5 5.5 0 0 0 0 11H13'],
  x: ['M18 6 6 18', 'm6 6 12 12'],
  arrow: ['M4 12h16', 'm14 6 6 6-6 6'],
  back: ['M20 12H4', 'm10 6-6 6 6 6'],
  fit: ['M4 9V5a1 1 0 0 1 1-1h4', 'M15 4h4a1 1 0 0 1 1 1v4', 'M20 15v4a1 1 0 0 1-1 1h-4', 'M9 20H5a1 1 0 0 1-1-1v-4'],
  table: ['M4 5h16v14H4z', 'M4 10h16', 'M10 10v9'],
  gear: ['M12 8.5a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7', 'M12 3v3', 'M12 18v3', 'M3 12h3', 'M18 12h3', 'M5.6 5.6l2.1 2.1', 'M16.3 16.3l2.1 2.1', 'M5.6 18.4l2.1-2.1', 'M16.3 7.7l2.1-2.1'],
  arm: ['M5 20h6', 'M8 20v-7', 'm8 13 7-6', 'm15 7 4 3', 'M8 13a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3', 'M15 7a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3'],
  plus: ['M12 5v14', 'M5 12h14'],
  help: ['M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Z', 'M9.5 9.5a2.5 2.5 0 1 1 3.4 2.3c-.6.3-.9.8-.9 1.4v.5', 'M12 16.8h.01'],
  pencil: ['m4 20 4-1L19 8l-3-3L5 16z', 'm14 7 3 3'],
  lock: ['M5 11h14v10H5z', 'M8 11V7a4 4 0 0 1 8 0v4', 'M12 15v2.5'],
  unlock: ['M5 11h14v10H5z', 'M8 11V7a4 4 0 0 1 7.6-1.8', 'M12 15v2.5'],
} as const;

export type IconName = keyof typeof PATHS;

export function Icon({ name, size = 16, className, title }: { name: IconName; size?: number; className?: string; title?: string }) {
  return (
    <svg
      className={className}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="square"
      strokeLinejoin="miter"
      role={title ? 'img' : undefined}
      aria-hidden={title ? undefined : true}
      aria-label={title}
      focusable="false"
    >
      {PATHS[name].map((d, i) => (
        <path key={i} d={d} />
      ))}
    </svg>
  );
}

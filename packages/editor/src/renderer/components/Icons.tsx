import type { CSSProperties } from 'react';

export type IconName =
  | 'folder'
  | 'plus'
  | 'play'
  | 'pause'
  | 'stop'
  | 'step'
  | 'reload'
  | 'grid'
  | 'book'
  | 'tool'
  | 'cube'
  | 'sphere'
  | 'sun'
  | 'moon'
  | 'camera'
  | 'person'
  | 'light'
  | 'sparkles'
  | 'image'
  | 'music'
  | 'code'
  | 'layers'
  | 'search'
  | 'export'
  | 'settings'
  | 'eye'
  | 'eyeOff'
  | 'close'
  | 'trash'
  | 'copy'
  | 'undo'
  | 'redo'
  | 'save'
  | 'sliders'
  | 'film'
  | 'box'
  | 'terminal'
  | 'alert'
  | 'check'
  | 'external'
  | 'window'
  | 'globe'
  | 'download'
  | 'chevronDown'
  | 'star'
  | 'wand'
  | 'bot'
  | 'table'
  | 'workflow'
  | 'history'
  | 'puzzle'
  | 'home';

const PATHS: Record<IconName, string> = {
  folder: 'M1.5 3.5h5l1.5 2h6.5v7h-13z',
  plus: 'M8 3v10M3 8h10',
  play: 'M5 3l8 5-8 5z',
  pause: 'M5 3.5v9M11 3.5v9',
  stop: 'M4 4h8v8H4z',
  step: 'M4 3.5l6 4.5-6 4.5zM12 3.5v9',
  reload: 'M13 8a5 5 0 1 1-1.5-3.5M13 2.5v2.5h-2.5',
  grid: 'M2 2h5v5H2zM9 2h5v5H9zM2 9h5v5H2zM9 9h5v5H9z',
  book: 'M2 3h5l1 1 1-1h5v10H9l-1 1-1-1H2zM8 4v10',
  tool: 'M10 2a4 4 0 0 0-3 6L2 13l1 1 5-5a4 4 0 0 0 6-4l-3 2-2-2z',
  cube: 'M8 1.5l6 3v7l-6 3-6-3v-7zM2 4.5l6 3 6-3M8 7.5v7',
  sphere: 'M8 2a6 6 0 1 0 0 12 6 6 0 0 0 0-12zM2.5 8h11M8 2c2 1.8 2 10.2 0 12',
  sun: 'M8 5a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM8 1v2M8 13v2M1 8h2M13 8h2M3 3l1.5 1.5M11.5 11.5L13 13M13 3l-1.5 1.5M4.5 11.5L3 13',
  moon: 'M12.5 10.2A5.5 5.5 0 0 1 5.8 3.5a5.5 5.5 0 1 0 6.7 6.7z',
  camera: 'M2 5h8v6H2zM10 7l4-2v6l-4-2',
  person: 'M8 2a2 2 0 1 0 0 4 2 2 0 0 0 0-4zM4 14c0-5.5 8-5.5 8 0',
  light: 'M8 2a4 4 0 0 0-2.5 7.1V11h5V9.1A4 4 0 0 0 8 2zM6 13.5h4',
  sparkles: 'M8 1.5l1.4 3.6L13 6.5l-3.6 1.4L8 11.5 6.6 7.9 3 6.5l3.6-1.4zM12.5 10.5l.7 1.8 1.8.7-1.8.7-.7 1.8-.7-1.8-1.8-.7 1.8-.7z',
  image: 'M2 3h12v10H2zM5.5 6.5a1 1 0 1 0 0 .01M2.5 11.5l3.5-3.5 2.5 2.5 2-2 3 3',
  music: 'M6 12a1.75 1.75 0 1 1-3.5 0 1.75 1.75 0 0 1 3.5 0zM13.5 10.5a1.75 1.75 0 1 1-3.5 0 1.75 1.75 0 0 1 3.5 0zM6 12V4l7.5-1.5v8',
  code: 'M5.5 4.5L2 8l3.5 3.5M10.5 4.5L14 8l-3.5 3.5M9 3.5l-2 9',
  layers: 'M8 2l6 3-6 3-6-3zM2 8l6 3 6-3M2 11l6 3 6-3',
  search: 'M7 2.5a4.5 4.5 0 1 0 0 9 4.5 4.5 0 0 0 0-9zM10.5 10.5L14 14',
  export: 'M8 2.5v7.5M5 5.5L8 2.5l3 3M3 10.5v2.5h10v-2.5',
  settings: 'M8 5.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5zM8 1.5v1.8M8 12.7v1.8M1.5 8h1.8M12.7 8h1.8M3.4 3.4l1.3 1.3M11.3 11.3l1.3 1.3M12.6 3.4l-1.3 1.3M4.7 11.3l-1.3 1.3',
  eye: 'M1.5 8s2.5-4.2 6.5-4.2S14.5 8 14.5 8s-2.5 4.2-6.5 4.2S1.5 8 1.5 8zM8 6.2a1.8 1.8 0 1 0 0 3.6 1.8 1.8 0 0 0 0-3.6z',
  eyeOff: 'M2 2l12 12M6.5 4a6.4 6.4 0 0 1 8 4 8 8 0 0 1-2.1 2.4M9.5 12a6.4 6.4 0 0 1-8-4 8 8 0 0 1 2.2-2.5',
  close: 'M4 4l8 8M12 4l-8 8',
  trash: 'M3 4.5h10M6 4.5V3h4v1.5M4.5 4.5l.7 8.5h5.6l.7-8.5',
  copy: 'M5.5 5.5h8v8h-8zM3 10.5H2.5v-8h8V3',
  undo: 'M5.5 4.5L2.5 7.5l3 3M2.5 7.5h7a3.5 3.5 0 1 1 0 7h-2',
  redo: 'M10.5 4.5l3 3-3 3M13.5 7.5h-7a3.5 3.5 0 1 0 0 7h2',
  save: 'M3 2.5h8l2.5 2.5v8.5h-10.5zM5.5 2.5v3.5h4.5V2.5M5 13.5v-4h6v4',
  sliders: 'M2.5 4h11M2.5 8h11M2.5 12h11M5.5 2.5v3M10.5 6.5v3M6.5 10.5v3',
  film: 'M2 3h12v10H2zM5 3v10M11 3v10M2 6.5h3M2 9.5h3M11 6.5h3M11 9.5h3',
  box: 'M2.5 5l5.5-2.5L13.5 5v6L8 13.5 2.5 11zM2.5 5L8 7.5 13.5 5M8 7.5v6',
  terminal: 'M2.5 3.5h11v9h-11zM5 6.5L7 8 5 9.5M8.5 9.5H11',
  alert: 'M8 2.2L14 13H2zM8 6.5v3M8 11.2v.2',
  check: 'M3 8.5l3.2 3.2L13 4.8',
  external: 'M9 2.5h4.5V7M13.5 2.5L7.5 8.5M11.5 9v4h-8v-8h4',
  window: 'M2 3h12v10H2zM2 6h12',
  globe: 'M8 2a6 6 0 1 0 0 12 6 6 0 0 0 0-12zM2 8h12M8 2c2 2.2 2 9.8 0 12M8 2c-2 2.2-2 9.8 0 12',
  download: 'M8 2.5v7.5M5 7l3 3 3-3M3 12.5h10',
  chevronDown: 'M4 6l4 4 4-4',
  star: 'M8 2l1.8 3.7 4 .6-2.9 2.8.7 4-3.6-1.9-3.6 1.9.7-4-2.9-2.8 4-.6z',
  wand: 'M3 13l7.5-7.5M11 2l.7 1.6 1.6.7-1.6.7-.7 1.6-.7-1.6-1.6-.7 1.6-.7z',
  bot: 'M3 6h10v7H3zM8 3v3M6 9.5v.2M10 9.5v.2M1.5 8.5v2M14.5 8.5v2',
  table: 'M2 3h12v10H2zM2 6.5h12M2 10h12M6.5 6.5v6.5',
  workflow: 'M2 3h4v3H2zM10 3h4v3h-4zM6 10h4v3H6zM6 4.5h4M8 4.5V10',
  history: 'M3 8a5 5 0 1 0 1.4-3.5M3 2.5v3h3M8 5v3.2l2 1.2',
  puzzle: 'M3 3h4v1.5a1.2 1.2 0 1 1 2 0V3h4v4h-1.5a1.2 1.2 0 1 0 0 2H13v4H3V3z',
  home: 'M2 7.5L8 2.5l6 5M4 6.5V13.5h8V6.5',
};

export function Icon({ name, size = 15, className, style }: { name: IconName; size?: number; className?: string; style?: CSSProperties }) {
  return (
    <svg
      className={className ? `tw-icon ${className}` : 'tw-icon'}
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.35}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      style={style}
    >
      <path d={PATHS[name]} />
    </svg>
  );
}

export function LogoMark({ size = 15 }: { size?: number }) {
  return <span className="tw-logo" aria-hidden="true" style={{ width: size, height: size }} />;
}

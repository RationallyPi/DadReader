// Line icons for the buttons that have no words.
interface Shape {
  d: string;
  height?: number;
}

function Icon({ d, height = 16 }: Shape) {
  return (
    <svg
      width="18"
      height={height}
      viewBox={`0 0 18 ${height}`}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={d} />
    </svg>
  );
}

const box = (x: number, y: number, w: number, h: number, r: number) =>
  `M${x + r} ${y}h${w - 2 * r}a${r} ${r} 0 0 1 ${r} ${r}v${h - 2 * r}a${r} ${r} 0 0 1-${r} ${r}h-${w - 2 * r}a${r} ${r} 0 0 1-${r}-${r}v-${h - 2 * r}a${r} ${r} 0 0 1 ${r}-${r}z`;

export const PanelIcon = () => (
  <Icon height={14} d={`${box(0.75, 0.75, 16.5, 12.5, 2.5)}M6.500 1v12`} />
);
export const SplitIcon = () => (
  <Icon height={14} d={box(0.75, 0.75, 6.5, 12.5, 1.5) + box(10.75, 0.75, 6.5, 12.5, 1.5)} />
);
export const SettingsIcon = () => (
  <Icon d="M1.500 4h8M13.500 4h3M1.500 12h3M8.500 12h8M11.500 2a2 2 0 1 0 0 4a2 2 0 1 0 0-4zM6.500 10a2 2 0 1 0 0 4a2 2 0 1 0 0-4z" />
);
export const UpdateIcon = () => (
  <Icon d="M9 1.500V10M5.500 6.700 9 10.200l3.500-3.500M2.500 11v3h13v-3" />
);
export const LibraryIcon = () => (
  <Icon
    d={`${box(2, 1.5, 4, 13, 0.8)}${box(6, 1.5, 4, 13, 0.8)}M11.700 3.300l2.800-.7 2.300 11-2.800.7z`}
  />
);
export const NotesIcon = () => (
  <Icon d="M14.500 7v6a1.500 1.500 0 0 1-1.500 1.500H4A1.500 1.500 0 0 1 2.500 13V4A1.500 1.500 0 0 1 4 2.500h5M7 10l.5-2.200 6.300-6.300 1.700 1.700-6.300 6.300z" />
);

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
export const UpdateIcon = () => <Icon d="M4.500 8 9 3.500 13.500 8M4.500 13 9 8.500l4.500 4.500" />;
export const NotesIcon = () => (
  <Icon d="M14.500 7v6a1.500 1.500 0 0 1-1.500 1.500H4A1.500 1.500 0 0 1 2.500 13V4A1.500 1.500 0 0 1 4 2.500h5M7 10l.5-2.200 6.300-6.300 1.700 1.700-6.300 6.300z" />
);
export const MarkIcon = () => <Icon d="M3 15h12M4.500 9.500l7-7 3 3-7 7-3.700.700z" />;
export const PointerIcon = () => (
  <Icon d="M4.500 1.500v11.500l3-2.800 2 4.300 1.900-.900-2-4.200h4.100z" />
);
export const HighlightIcon = () => (
  <Icon d="M2 15h7M6 9.500l6-7.500 3.500 2.800-6 7.500H6zM6 12.300 4.500 13.500" />
);
export const UnderlineIcon = () => <Icon d="M5 2v5.500a4 4 0 0 0 8 0V2M4 14.500h10" />;
export const StrikeIcon = () => (
  <Icon d="M13 4.300C12.500 2.800 11 2 9 2 6.800 2 5.200 3 5.200 4.800c0 1.200.7 2 2 2.500M5 11.500C5.400 13.200 7 14 9 14c2.300 0 4-1 4-3 0-.800-.300-1.500-.800-2M2.500 8.200h13" />
);
export const PenIcon = () => (
  <Icon d="M2 12.500c2-4 4-6.500 5-5.500s-2 5 0 5 2.500-3.500 4-3.500.500 3 2 3 1.700-.800 3-2" />
);
export const TextIcon = () => <Icon d="M3.500 4.500V2.500h11v2M9 2.500v11M7 13.500h4" />;
export const EraserIcon = () => (
  <Icon d="M7 14h8.500M6.500 14 2.500 10a1 1 0 0 1 0-1.400l6.100-6.100a1 1 0 0 1 1.400 0l4 4a1 1 0 0 1 0 1.400L8 14zM5.500 5.700l5.300 5.300" />
);
export const TurnIcon = () => (
  <Icon d="M14.500 9.500A5.500 5.500 0 1 1 9 4h4.500M11 1.500 13.500 4 11 6.500" />
);
export const CloseIcon = () => <Icon d="M4.500 3.500l9 9M13.500 3.500l-9 9" />;
export const SearchIcon = () => (
  <Icon d="M7.500 1.500a5.500 5.500 0 1 0 0 11a5.500 5.500 0 1 0 0-11zM11.600 11.100l4 4" />
);
export const UndoIcon = () => <Icon d="M6.500 2.500 3 6l3.500 3.500M3 6h7.500a4 4 0 0 1 0 8H7" />;
export const RedoIcon = () => (
  <Icon d="M11.500 2.500 15 6l-3.500 3.500M15 6H7.500a4 4 0 0 0 0 8H11" />
);
export function FolderIcon() {
  return (
    <svg width="17" height="14" viewBox="0 0 17 14" aria-hidden="true">
      <path
        d="M1 2.5A1.5 1.5 0 0 1 2.5 1h3.2c.4 0 .8.2 1.1.5L8 3h6.5A1.5 1.5 0 0 1 16 4.500v7A1.500 1.500 0 0 1 14.500 13h-12A1.500 1.500 0 0 1 1 11.500z"
        fill="currentColor"
      />
    </svg>
  );
}

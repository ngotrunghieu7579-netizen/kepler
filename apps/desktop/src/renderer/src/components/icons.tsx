// The app's one icon set: Lucide (ISC licence, credited in Settings → About), copied in so there is
// no dependency. One glyph per idea, the same wherever that idea appears: the rail, the palette,
// the reading panel, the sheets and Settings. Stroke icons in currentColor, so they follow the
// tokens. Lucide draws on a 24px grid; the stroke is scaled so it is 1.4px on screen at any size.
import type { ReactNode } from "react";

const STROKE_PX = 1.4;

export function Icon({ size = 16, children }: { size?: number; children: ReactNode }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={(STROKE_PX * 24) / size}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {children}
    </svg>
  );
}

// ---- Things in Kepler ----

/** The space, the main screen. */
export const SpaceIcon = () => (
  <Icon>
    <path d="M20.341 6.484A10 10 0 0 1 10.266 21.85" />
    <path d="M3.659 17.516A10 10 0 0 1 13.74 2.152" />
    <circle cx="12" cy="12" r="3" />
    <circle cx="19" cy="5" r="2" />
    <circle cx="5" cy="19" r="2" />
  </Icon>
);
/** One memory. */
export const MemoryIcon = () => (
  <Icon>
    <path d="M21 9a2.4 2.4 0 0 0-.706-1.706l-3.588-3.588A2.4 2.4 0 0 0 15 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2z" />
    <path d="M15 3v5a1 1 0 0 0 1 1h5" />
  </Icon>
);
export const HomeIcon = () => (
  <Icon>
    <path d="M3 10.5 12 3l9 7.5V19a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2zM9.5 21v-7h5v7" />
  </Icon>
);
export const ProjectsIcon = () => (
  <Icon>
    <path d="m10.9 2.3-7 3.9A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.8l7 3.9a2.1 2.1 0 0 0 2 0l7-3.9a2 2 0 0 0 1-1.8V8a2 2 0 0 0-1-1.8l-7-3.9a2.1 2.1 0 0 0-2.1 0Z" />
    <path d="m3.5 7 8.5 4.9 8.5-4.9M12 12v9.5" />
  </Icon>
);
export const TrashIcon = () => (
  <Icon>
    <path d="M3 6h18M9 6V3h6v3M6 6l1 14a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1l1-14M10 10v7m4-7v7" />
  </Icon>
);
export const RestoreIcon = () => (
  <Icon>
    <path d="M4 4v6h6M5 9a8.5 8.5 0 1 1 .4 7M12 8v5l3 2" />
  </Icon>
);
export const MergeIcon = () => (
  <Icon>
    <path d="M5 20v-4c0-5 7-3 7-9V3m7 17v-4c0-5-7-3-7-9m-4 0 4-4 4 4" />
  </Icon>
);
export const ExternalIcon = () => (
  <Icon>
    <path d="M13 3h8v8M21 3 11 13m-1-9H6a3 3 0 0 0-3 3v11a3 3 0 0 0 3 3h11a3 3 0 0 0 3-3v-4" />
  </Icon>
);
export const CodeIcon = () => (
  <Icon>
    <path d="m7 7-5 5 5 5m10-10 5 5-5 5M14 4l-4 16" />
  </Icon>
);
export const CopyTitleIcon = () => (
  <Icon>
    <rect x="8" y="8" width="13" height="13" rx="3" />
    <path d="M15 5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2" />
  </Icon>
);
export const ExpandIcon = () => (
  <Icon>
    <path d="M4 10V4h6m4 0h6v6m0 4v6h-6M4 14v6h6" />
  </Icon>
);
export const ViewsIcon = () => (
  <Icon>
    <path d="m2 7 10-5 10 5-10 5zM2 12l10 5 10-5M2 17l10 5 10-5" />
  </Icon>
);
export const ComposeIcon = () => (
  <Icon>
    <path d="M12 4H6a3 3 0 0 0-3 3v11a3 3 0 0 0 3 3h11a3 3 0 0 0 3-3v-6M10 14l1-4 8-8a2.12 2.12 0 0 1 3 3l-8 8z" />
  </Icon>
);
export const FilterIcon = () => (
  <Icon>
    <path d="M3 6h18M6 12h12M10 18h4" />
  </Icon>
);
export const PaneIcon = () => (
  <Icon>
    <rect x="3" y="4" width="18" height="16" rx="3" />
    <path d="M15 4v16" />
  </Icon>
);
export const CommitIcon = () => (
  <Icon>
    <path d="M2 12h5m10 0h5" />
    <circle cx="12" cy="12" r="5" />
  </Icon>
);
export const DisplayIcon = () => (
  <Icon>
    <path d="M2 7h4m5 0h11M2 17h11m5 0h4" />
    <circle cx="8.5" cy="7" r="2.5" />
    <circle cx="15.5" cy="17" r="2.5" />
  </Icon>
);
export const FolderIcon = () => (
  <Icon>
    <path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z" />
  </Icon>
);
/** A session: a Claude Code session or a Desktop chat. */
export const SessionsIcon = () => (
  <Icon>
    <path d="M16 10a2 2 0 0 1-2 2H6.828a2 2 0 0 0-1.414.586l-2.202 2.202A.71.71 0 0 1 2 14.286V4a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z" />
    <path d="M20 9a2 2 0 0 1 2 2v10.286a.71.71 0 0 1-1.212.502l-2.202-2.202A2 2 0 0 0 17.172 19H10a2 2 0 0 1-2-2v-1" />
  </Icon>
);
/** A project document. */
export const DocIcon = () => (
  <Icon>
    <path d="M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.704.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2z" />
    <path d="M14 2v5a1 1 0 0 0 1 1h5" />
    <path d="M10 9H8M16 13H8M16 17H8" />
  </Icon>
);

/** The List sheet. */
export const ListIcon = () => (
  <Icon>
    <path d="M3 5h.01M3 12h.01M3 19h.01M8 5h13M8 12h13M8 19h13" />
  </Icon>
);
export const SettingsIcon = () => (
  <Icon>
    <path d="M9.671 4.136a2.34 2.34 0 0 1 4.659 0 2.34 2.34 0 0 0 3.319 1.915 2.34 2.34 0 0 1 2.33 4.033 2.34 2.34 0 0 0 0 3.831 2.34 2.34 0 0 1-2.33 4.033 2.34 2.34 0 0 0-3.319 1.915 2.34 2.34 0 0 1-4.659 0 2.34 2.34 0 0 0-3.32-1.915 2.34 2.34 0 0 1-2.33-4.033 2.34 2.34 0 0 0 0-3.831A2.34 2.34 0 0 1 6.35 6.051a2.34 2.34 0 0 0 3.319-1.915" />
    <circle cx="12" cy="12" r="3" />
  </Icon>
);

// ---- Actions ----

export const SearchIcon = () => (
  <Icon>
    <path d="m21 21-4.34-4.34" />
    <circle cx="11" cy="11" r="8" />
  </Icon>
);
export const ClearIcon = () => (
  <Icon size={14}>
    <path d="M18 6 6 18M6 6l12 12" />
  </Icon>
);
export const PlusIcon = () => (
  <Icon>
    <path d="M5 12h14M12 5v14" />
  </Icon>
);
export const MoreIcon = () => (
  <Icon>
    <circle cx="12" cy="12" r="1" />
    <circle cx="19" cy="12" r="1" />
    <circle cx="5" cy="12" r="1" />
  </Icon>
);
export const LinkIcon = () => (
  <Icon>
    <path d="m9 15 6-6M9 8l3-3a5 5 0 0 1 7 7l-3 3M15 16l-3 3a5 5 0 0 1-7-7l3-3" />
  </Icon>
);
export const EditIcon = () => (
  <Icon>
    <path d="M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z" />
    <path d="m15 5 4 4" />
  </Icon>
);
export const HistoryIcon = () => (
  <Icon>
    <path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" />
    <path d="M3 3v5h5M12 7v5l4 2" />
  </Icon>
);
export const BackIcon = () => (
  <Icon>
    <path d="m15 18-6-6 6-6" />
  </Icon>
);
/** Pinned: goes into every briefing. */
export const PinIcon = () => (
  <Icon size={13}>
    <path d="M12 17v5" />
    <path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z" />
  </Icon>
);
/** Points right; the tree turns it down for an open folder. */
export const ChevronIcon = () => (
  <Icon size={12}>
    <path d="m9 18 6-6-6-6" />
  </Icon>
);
export const ArchiveIcon = () => (
  <Icon>
    <rect width="20" height="5" x="2" y="3" rx="1" />
    <path d="M4 8v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8M10 12h4" />
  </Icon>
);
/** Connecting Kepler to Claude. */
export const ConnectIcon = () => (
  <Icon>
    <path d="M12 22v-5M15 8V2M9 8V2" />
    <path d="M17 8a1 1 0 0 1 1 1v4a4 4 0 0 1-4 4h-4a4 4 0 0 1-4-4V9a1 1 0 0 1 1-1z" />
  </Icon>
);
/** Enter: what the highlighted row does. */
export const EnterIcon = () => (
  <Icon size={14}>
    <path d="M20 4v7a4 4 0 0 1-4 4H4" />
    <path d="m9 10-5 5 5 5" />
  </Icon>
);

// ---- Settings sections ----

export const GraphicsIcon = () => (
  <Icon>
    <rect width="20" height="14" x="2" y="3" rx="2" />
    <path d="M8 21h8M12 17v4" />
  </Icon>
);
export const SummariesIcon = () => (
  <Icon>
    <path d="M21 5H3M15 12H3M17 19H3" />
  </Icon>
);
export const InstructionsIcon = () => (
  <Icon>
    <path d="M15 12h-5M15 8h-5M19 17V5a2 2 0 0 0-2-2H4" />
    <path d="M8 21h12a2 2 0 0 0 2-2v-1a1 1 0 0 0-1-1H11a1 1 0 0 0-1 1v1a2 2 0 1 1-4 0V5a2 2 0 1 0-4 0v2a1 1 0 0 0 1 1h3" />
  </Icon>
);
export const IgnoredFolderIcon = () => (
  <Icon>
    <path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z" />
    <path d="m9.5 10.5 5 5M14.5 10.5l-5 5" />
  </Icon>
);
export const ActivityIcon = () => (
  <Icon>
    <path d="M22 12h-2.48a2 2 0 0 0-1.93 1.46l-2.35 8.36a.25.25 0 0 1-.48 0L9.24 2.18a.25.25 0 0 0-.48 0l-2.35 8.36A2 2 0 0 1 4.49 12H2" />
  </Icon>
);
export const ImportIcon = () => (
  <Icon>
    <path d="M12 15V3M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
    <path d="m7 10 5 5 5-5" />
  </Icon>
);
export const DataFolderIcon = () => (
  <Icon>
    <path d="M10 16h.01M6 16h.01M21.946 12.013H2.054" />
    <path d="M2.212 11.577a2 2 0 0 0-.212.896V18a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-5.527a2 2 0 0 0-.212-.896L18.55 5.11A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z" />
  </Icon>
);
export const BackupIcon = () => (
  <Icon>
    <ellipse cx="12" cy="5" rx="9" ry="3" />
    <path d="M3 12a9 3 0 0 0 5 2.69M21 9.3V5M3 5v14a9 3 0 0 0 6.47 2.88M12 12v4h4" />
    <path d="M13 20a5 5 0 0 0 9-3 4.5 4.5 0 0 0-4.5-4.5c-1.33 0-2.54.54-3.41 1.41L12 16" />
  </Icon>
);
export const PrivacyIcon = () => (
  <Icon>
    <path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z" />
    <path d="m9 12 2 2 4-4" />
  </Icon>
);
/** Show me around: the tour. Lucide's compass. */
export const TourIcon = () => (
  <Icon>
    <circle cx="12" cy="12" r="10" />
    <path d="m16.24 7.76-1.804 5.411a2 2 0 0 1-1.265 1.265L7.76 16.24l1.804-5.411a2 2 0 0 1 1.265-1.265z" />
  </Icon>
);
export const InfoIcon = () => (
  <Icon>
    <circle cx="12" cy="12" r="10" />
    <path d="M12 16v-4M12 8h.01" />
  </Icon>
);

/** A new version is ready: restart to update. Lucide's rotate-cw. */
export const UpdateIcon = () => (
  <Icon>
    <path d="M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8" />
    <path d="M21 3v5h-5" />
  </Icon>
);

// ---- Settings rows: one glyph per row's idea, never the same tile twice on a page ----

/** The app's version. Lucide's tag. */
export const VersionIcon = () => (
  <Icon>
    <path d="M12.586 2.586A2 2 0 0 0 11.172 2H4a2 2 0 0 0-2 2v7.172a2 2 0 0 0 .586 1.414l8.704 8.704a2.426 2.426 0 0 0 3.42 0l6.58-6.58a2.426 2.426 0 0 0 0-3.42z" />
    <circle cx="7.5" cy="7.5" r=".5" fill="currentColor" />
  </Icon>
);
/** The log files. Lucide's file-text. */
export const LogsIcon = () => (
  <Icon>
    <path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z" />
    <path d="M14 2v4a2 2 0 0 0 2 2h4M10 9H8M16 13H8M16 17H8" />
  </Icon>
);
/** Diagnostics, copied to the clipboard. Lucide's clipboard. */
export const DiagnosticsIcon = () => (
  <Icon>
    <rect width="8" height="4" x="8" y="2" rx="1" ry="1" />
    <path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2" />
  </Icon>
);
/** The Get started card. Lucide's list-checks. */
export const ChecklistIcon = () => (
  <Icon>
    <path d="m3 17 2 2 4-4M3 7l2 2 4-4M13 6h8M13 12h8M13 18h8" />
  </Icon>
);
/** Sessions that have their summary. Lucide's check-check. */
export const SummarizedIcon = () => (
  <Icon>
    <path d="M18 6 7 17l-5-5M22 10l-7.5 7.5L13 16" />
  </Icon>
);
/** How many copies are kept. Lucide's copy. */
export const CopiesIcon = () => (
  <Icon>
    <rect width="14" height="14" x="8" y="8" rx="2" ry="2" />
    <path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2" />
  </Icon>
);
/** When something last happened. Lucide's clock. */
export const ClockIcon = () => (
  <Icon>
    <circle cx="12" cy="12" r="10" />
    <path d="M12 6v6l4 2" />
  </Icon>
);
/** Export: out of Kepler. Lucide's upload. */
export const ExportIcon = () => (
  <Icon>
    <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M17 8l-5-5-5 5M12 3v12" />
  </Icon>
);
/** Jobs lined up, not started. Lucide's hourglass. */
export const WaitingIcon = () => (
  <Icon>
    <path d="M5 22h14M5 2h14M17 22v-4.172a2 2 0 0 0-.586-1.414L12 12l-4.414 4.414A2 2 0 0 0 7 17.828V22M7 2v4.172a2 2 0 0 0 .586 1.414L12 12l4.414-4.414A2 2 0 0 0 17 6.172V2" />
  </Icon>
);
/** Something stopped with a problem. Lucide's circle-alert. */
export const FailedIcon = () => (
  <Icon>
    <circle cx="12" cy="12" r="10" />
    <path d="M12 8v4M12 16h.01" />
  </Icon>
);

// ---- Memory kinds (the List's index) ----

/** A fact: something true (Lucide badge-check). */
export const FactIcon = () => (
  <Icon>
    <path d="M3.85 8.62a4 4 0 0 1 4.78-4.77 4 4 0 0 1 6.74 0 4 4 0 0 1 4.78 4.78 4 4 0 0 1 0 6.74 4 4 0 0 1-4.77 4.78 4 4 0 0 1-6.75 0 4 4 0 0 1-4.78-4.77 4 4 0 0 1 0-6.76Z" />
    <path d="m9 12 2 2 4-4" />
  </Icon>
);
/** A preference: how you like things (Lucide sliders-horizontal). */
export const PreferenceIcon = () => (
  <Icon>
    <path d="M21 4h-7" />
    <path d="M10 4H3" />
    <path d="M21 12h-9" />
    <path d="M8 12H3" />
    <path d="M21 20h-5" />
    <path d="M12 20H3" />
    <path d="M14 2v4" />
    <path d="M8 10v4" />
    <path d="M16 18v4" />
  </Icon>
);
/** A decision: a choice made (Lucide git-fork). */
export const DecisionIcon = () => (
  <Icon>
    <circle cx="12" cy="18" r="3" />
    <circle cx="6" cy="6" r="3" />
    <circle cx="18" cy="6" r="3" />
    <path d="M18 9v2c0 .6-.4 1-1 1H7c-.6 0-1-.4-1-1V9" />
    <path d="M12 12v3" />
  </Icon>
);
/** An event: something that happened (Lucide calendar). */
export const EventIcon = () => (
  <Icon>
    <path d="M8 2v4" />
    <path d="M16 2v4" />
    <rect width="18" height="18" x="3" y="4" rx="2" />
    <path d="M3 10h18" />
  </Icon>
);
/** A note: anything else (Lucide sticky-note). */
export const NoteIcon = () => (
  <Icon>
    <path d="M16 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V8Z" />
    <path d="M15 3v4a2 2 0 0 0 2 2h4" />
  </Icon>
);

/** The same classification glyph follows a memory through the editor and both browsers. */
export const memoryGlyphs = {
  preference: PreferenceIcon,
  decision: DecisionIcon,
  fact: FactIcon,
  event: EventIcon,
  note: NoteIcon,
  session_summary: SummariesIcon,
};
export function MemoryKindIcon({ kind }: { kind: keyof typeof memoryGlyphs }) {
  const Glyph = memoryGlyphs[kind];
  return <Glyph />;
}
// ---- Skills ----

type Sized = { size?: number };

/** Skills: the written instructions an agent follows. Lucide's scroll-text (a page is a document). */
export const SkillsIcon = ({ size }: Sized = {}) => (
  <Icon size={size}>
    <path d="M15 12h-5M15 8h-5" />
    <path d="M19 17V5a2 2 0 0 0-2-2H4" />
    <path d="M8 21h12a2 2 0 0 0 2-2v-1a1 1 0 0 0-1-1H11a1 1 0 0 0-1 1v1a2 2 0 1 1-4 0V5a2 2 0 1 0-4 0v2a1 1 0 0 0 1 1h3" />
  </Icon>
);
/** Every skill. Lucide's layers. */
export const AllSkillsIcon = ({ size }: Sized = {}) => (
  <Icon size={size}>
    <path d="M12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83Z" />
    <path d="m2 12 9.17 4.17a2 2 0 0 0 1.66 0L22 12" />
    <path d="m2 17 9.17 4.17a2 2 0 0 0 1.66 0L22 17" />
  </Icon>
);
/** A plugin a skill came with. Lucide's plug. */
export const PluginIcon = ({ size }: Sized = {}) => (
  <Icon size={size}>
    <path d="M12 22v-5M9 8V2M15 8V2M18 8v5a4 4 0 0 1-4 4h-4a4 4 0 0 1-4-4V8Z" />
  </Icon>
);
/** Sorted by Kepler (the local model or Claude Haiku). Lucide's wand. */
export const SortedIcon = ({ size }: Sized = {}) => (
  <Icon size={size}>
    <path d="m21.64 3.64-1.28-1.28a1.21 1.21 0 0 0-1.72 0L2.36 18.64a1.21 1.21 0 0 0 0 1.72l1.28 1.28a1.2 1.2 0 0 0 1.72 0L21.64 5.36a1.2 1.2 0 0 0 0-1.72M14 7l3 3" />
  </Icon>
);
/** Chosen by you. Lucide's check. */
export const ChosenIcon = ({ size }: Sized = {}) => (
  <Icon size={size}>
    <path d="M20 6 9 17l-5-5" />
  </Icon>
);
/** Rescan. Lucide's refresh-cw. */
export const RescanIcon = ({ size }: Sized = {}) => (
  <Icon size={size}>
    <path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8" />
    <path d="M21 3v5h-5" />
    <path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16" />
    <path d="M8 16H3v5" />
  </Icon>
);
/** No longer installed: a hollow ring (state is never colour alone). */
export const GoneIcon = ({ size }: Sized = {}) => (
  <Icon size={size}>
    <circle cx="12" cy="12" r="8" />
  </Icon>
);
/** Not sorted yet: a dashed ring. */
export const UnsortedIcon = ({ size }: Sized = {}) => (
  <Icon size={size}>
    <circle cx="12" cy="12" r="9" strokeDasharray="3 3" />
  </Icon>
);
/** A folder of your own skills. Lucide's folder-open. */
export const OwnSkillsIcon = ({ size }: Sized = {}) => (
  <Icon size={size}>
    <path d="m6 14 1.5-2.9A2 2 0 0 1 9.24 10H20a2 2 0 0 1 1.94 2.5l-1.54 6a2 2 0 0 1-1.95 1.5H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.69.9l.81 1.2a2 2 0 0 0 1.67.9H18a2 2 0 0 1 2 2v2" />
  </Icon>
);

/** The skill categories' glyphs (Lucide), by category id. */
export const SkillCategoryIcon = ({ id, size }: { id: string; size?: number }) => {
  switch (id) {
    case "ui-design":
      return (
        <Icon size={size}>
          <path d="M12 22a1 1 0 0 1 0-20 10 9 0 0 1 10 9 5 5 0 0 1-5 5h-2.25a1.75 1.75 0 0 0-1.4 2.8l.3.4a1.75 1.75 0 0 1-1.4 2.8z" />
          <circle cx="13.5" cy="6.5" r=".5" />
          <circle cx="17.5" cy="10.5" r=".5" />
          <circle cx="6.5" cy="12.5" r=".5" />
          <circle cx="8.5" cy="7.5" r=".5" />
        </Icon>
      );
    case "coding":
      return (
        <Icon size={size}>
          <path d="m16 18 6-6-6-6M8 6l-6 6 6 6" />
        </Icon>
      );
    case "testing-review":
      return (
        <Icon size={size}>
          <path d="M13 5h8M13 12h8M13 19h8M3 17l2 2 4-4M3 7l2 2 4-4" />
        </Icon>
      );
    case "git-shipping":
      return (
        <Icon size={size}>
          <path d="M6 3v12" />
          <circle cx="18" cy="6" r="3" />
          <circle cx="6" cy="18" r="3" />
          <path d="M18 9a9 9 0 0 1-9 9" />
        </Icon>
      );
    case "writing-docs":
      return (
        <Icon size={size}>
          <path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z" />
          <path d="M14 2v4a2 2 0 0 0 2 2h4M10 9H8M16 13H8M16 17H8" />
        </Icon>
      );
    case "files-data":
      return (
        <Icon size={size}>
          <path d="M12 3v18" />
          <rect width="18" height="18" x="3" y="3" rx="2" />
          <path d="M3 9h18M3 15h18" />
        </Icon>
      );
    case "agents-automation":
      return (
        <Icon size={size}>
          <path d="M12 8V4H8" />
          <rect width="16" height="12" x="4" y="8" rx="2" />
          <path d="M2 14h2M20 14h2M15 13v2M9 13v2" />
        </Icon>
      );
    case "planning-workflow":
      return (
        <Icon size={size}>
          <rect x="3" y="5" width="6" height="6" rx="1" />
          <path d="m3 17 2 2 4-4M13 6h8M13 12h8M13 18h8" />
        </Icon>
      );
    case "media-motion":
      return (
        <Icon size={size}>
          <path d="M20.2 6 3 11l-.9-2.4c-.3-1.1.3-2.2 1.3-2.5l13.5-4c1.1-.3 2.2.3 2.5 1.3Z" />
          <path d="m6.2 5.3 3.1 3.9M12.4 3.4l3.1 4M3 11h18v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z" />
        </Icon>
      );
    case "unsorted":
      return <UnsortedIcon size={size} />;
    default:
      return (
        <Icon size={size}>
          <rect width="7" height="7" x="3" y="3" rx="1" />
          <rect width="7" height="7" x="14" y="3" rx="1" />
          <rect width="7" height="7" x="14" y="14" rx="1" />
          <rect width="7" height="7" x="3" y="14" rx="1" />
        </Icon>
      );
  }
};

export const HandoffIcon = () => (
  <Icon>
    <path d="M3 7h17m-5-5 5 5-5 5M21 17H4m5 5-5-5 5-5" />
  </Icon>
);

export function FavoriteIcon({ filled = false }: { filled?: boolean }) {
  return (
    <Icon size={15}>
      <path
        fill={filled ? "currentColor" : "none"}
        d="M12 2.7 15 9l6.8.9-4.9 4.8 1.2 6.7-6.1-3.2-6.1 3.2 1.2-6.7-4.9-4.8L9 9Z"
      />
    </Icon>
  );
}

// Which icon stands for each Settings section and each palette command. The Settings index and
// the palette both read these, so a section looks the same wherever it is offered.
import type { ReactNode } from "react";
import {
  ActivityIcon,
  ArchiveIcon,
  BackupIcon,
  ComposeIcon,
  ConnectIcon,
  DataFolderIcon,
  GraphicsIcon,
  HandoffIcon,
  IgnoredFolderIcon,
  ImportIcon,
  InfoIcon,
  InstructionsIcon,
  LinkIcon,
  PrivacyIcon,
  ProjectsIcon,
  SearchIcon,
  SessionsIcon,
  SettingsIcon,
  SummariesIcon,
  TourIcon,
  UpdateIcon,
  ViewsIcon,
} from "./icons";

const SECTION_ICONS: Record<string, () => ReactNode> = {
  appearance: GraphicsIcon,
  graphics: GraphicsIcon,
  summaries: SummariesIcon,
  agents: ConnectIcon,
  "handoff-access": HandoffIcon,
  "desktop-instructions": InstructionsIcon,
  "ignored-folders": IgnoredFolderIcon,
  "background-work": ActivityIcon,
  "search-model": SearchIcon,
  conflicts: LinkIcon,
  import: ImportIcon,
  "data-folder": DataFolderIcon,
  backup: BackupIcon,
  outbound: PrivacyIcon,
  updates: UpdateIcon,
  about: InfoIcon,
};

const COMMAND_ICONS: Record<string, () => ReactNode> = {
  "new-memory": ComposeIcon,
  "manage-projects": ProjectsIcon,
  "browse-memories": ViewsIcon,
  "browse-sessions": SessionsIcon,
  "show-archived": ArchiveIcon,
  "open-settings": SettingsIcon,
  "connect-agents": ConnectIcon,
  tour: TourIcon,
};

export function SectionIcon({ section }: { section: string }) {
  const Glyph = SECTION_ICONS[section] ?? SettingsIcon;
  return <Glyph />;
}

export function CommandIcon({ command }: { command: string }) {
  const Glyph = COMMAND_ICONS[command] ?? SettingsIcon;
  return <Glyph />;
}

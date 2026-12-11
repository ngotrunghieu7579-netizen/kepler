// Which icon stands for each Settings section and each palette command. The Settings index and
// the palette both read these, so a section looks the same wherever it is offered.
import type { ReactNode } from "react";
import {
  ActivityIcon,
  ArchiveIcon,
  BackupIcon,
  ConnectIcon,
  DataFolderIcon,
  GraphicsIcon,
  IgnoredFolderIcon,
  ImportIcon,
  InfoIcon,
  InstructionsIcon,
  PlusIcon,
  PrivacyIcon,
  SearchIcon,
  SettingsIcon,
  SummariesIcon,
  UpdateIcon,
} from "./icons";

const SECTION_ICONS: Record<string, () => ReactNode> = {
  graphics: GraphicsIcon,
  summaries: SummariesIcon,
  claude: ConnectIcon,
  "desktop-instructions": InstructionsIcon,
  "ignored-folders": IgnoredFolderIcon,
  "background-work": ActivityIcon,
  "search-model": SearchIcon,
  import: ImportIcon,
  "data-folder": DataFolderIcon,
  backup: BackupIcon,
  outbound: PrivacyIcon,
  updates: UpdateIcon,
  about: InfoIcon,
};

const COMMAND_ICONS: Record<string, () => ReactNode> = {
  "new-memory": PlusIcon,
  "show-archived": ArchiveIcon,
  "open-settings": SettingsIcon,
  "connect-claude": ConnectIcon,
};

export function SectionIcon({ section }: { section: string }) {
  const Glyph = SECTION_ICONS[section] ?? SettingsIcon;
  return <Glyph />;
}

export function CommandIcon({ command }: { command: string }) {
  const Glyph = COMMAND_ICONS[command] ?? SettingsIcon;
  return <Glyph />;
}

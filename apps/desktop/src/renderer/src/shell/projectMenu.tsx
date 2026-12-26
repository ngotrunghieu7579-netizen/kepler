import type { ProjectSummary } from "@kepler/backend/protocol";
import type { MenuEntry } from "../components/ActionMenu";
import {
  ActivityIcon,
  CodeIcon,
  DocIcon,
  FavoriteIcon,
  HandoffIcon,
  SessionsIcon,
  SettingsIcon,
  SkillsIcon,
  ViewsIcon,
} from "../components/icons";
import { ProjectIcon } from "../components/ProjectIcon";
import type { ProjectTab } from "../state/app-state";

/** A project's views, in the order the sidebar and its menu list them. */
export const PROJECT_VIEWS = [
  ["overview", "Overview", ActivityIcon],
  ["sessions", "Sessions", SessionsIcon],
  ["knowledge", "Knowledge", ViewsIcon],
  ["handoffs", "Handoffs", HandoffIcon],
  ["code", "Code", CodeIcon],
  ["skills", "Skills", SkillsIcon],
  ["docs", "Documents", DocIcon],
] as const;

/** A project's menu, the same wherever its row is: the sidebar and All projects. */
export function projectMenu(
  project: ProjectSummary,
  actions: {
    favorite: boolean;
    open: (tab?: ProjectTab) => void;
    onFavorite: () => void;
    onIcon: () => void;
  },
): MenuEntry[] {
  return [
    ...PROJECT_VIEWS.map(([tab, label, Glyph]) => ({
      label,
      icon: <Glyph />,
      run: () => actions.open(tab),
    })),
    {
      label: actions.favorite ? "Remove from favorites" : "Add to favorites",
      icon: <FavoriteIcon filled={actions.favorite} />,
      run: actions.onFavorite,
      separator: true,
    },
    {
      label: "Change icon and colour",
      icon: <ProjectIcon project={project} />,
      run: actions.onIcon,
    },
    { label: "Project settings", icon: <SettingsIcon />, run: () => actions.open("settings") },
  ];
}

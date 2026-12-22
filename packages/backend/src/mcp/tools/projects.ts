import {
  ignoreInput,
  ignorePath,
  linkInput,
  linkPath,
  listIgnoredInput,
  listIgnoredPaths,
  unignorePath,
  unlinkPath,
} from "../../ops/folders.js";
import {
  archiveProject,
  createProject,
  createProjectInput,
  getProject,
  listProjects,
  listProjectsInput,
  refInput,
  restoreProject,
  updateProject,
  updateProjectInput,
} from "../../ops/projects.js";
import { defineTool, type ToolDef } from "../tools.js";

export const projectTools: ToolDef[] = [
  defineTool({
    name: "project_list",
    title: "List projects",
    description:
      "List the user's projects with their linked folders and memory counts. Use it to find the right project name before saving, searching or writing documents.",
    input: listProjectsInput,
    op: listProjects,
    writes: false,
  }),
  defineTool({
    name: "project_get",
    title: "Read a project",
    description:
      "Read one project: the project itself (description, color ramp, icon as surface, briefed-with projects), its linked folders, its pinned memories and its documents. Use it when starting work on a project.",
    input: refInput,
    op: getProject,
    writes: false,
  }),
  defineTool({
    name: "project_create",
    title: "Create a project",
    description:
      "Check project_list before creating a project for related memories, sessions and documents. The color is a ramp name (slate-blue, sage, mauve, steel-teal, dusty-rose, iris, deep-ocean, plum, moss, glacier); leave it out to get the next unused one. Pass a blueprint of starting sections as [{ name, children? }] if the user allows agents to name topics. Otherwise propose a tree the user can paste into New project, From your agent. Use knowledge_get to read the workspace.",
    input: createProjectInput,
    op: createProject,
    writes: true,
  }),
  defineTool({
    name: "project_update",
    title: "Update a project",
    description:
      "Rename a project or change its description, color ramp name, icon (surface) or briefed-with projects when the user asks. Pass only what should change.",
    input: updateProjectInput,
    op: updateProject,
    writes: true,
  }),
  defineTool({
    name: "project_archive",
    title: "Archive a project",
    description:
      "Archive a project the user has finished with or no longer wants listed. Its content stays and it can be restored; permanent deletion is only possible in the app.",
    input: refInput,
    op: archiveProject,
    writes: true,
  }),
  defineTool({
    name: "project_restore",
    title: "Restore a project",
    description:
      "Bring an archived project back into the list, for example when the user returns to it or it was archived by mistake.",
    input: refInput,
    op: restoreProject,
    writes: true,
  }),
  defineTool({
    name: "project_link_path",
    title: "Link a folder to a project",
    description:
      "Link a folder on disk to a project, so Claude Code sessions started there are filed under it and get its briefing. Confirm with the user first, then pass the absolute folder path.",
    input: linkInput,
    op: linkPath,
    writes: true,
  }),
  defineTool({
    name: "project_unlink_path",
    title: "Unlink a folder from a project",
    description:
      "Remove a folder's link to a project when the user says it no longer belongs there. Sessions already filed keep their project.",
    input: linkInput,
    op: unlinkPath,
    writes: true,
  }),
  defineTool({
    name: "project_ignore_path",
    title: "Ignore a folder",
    description:
      "Use this when the user says a folder isn't a project: sessions started there stay general and Memento stops suggesting a project for it.",
    input: ignoreInput,
    op: ignorePath,
    writes: true,
  }),
  defineTool({
    name: "project_unignore_path",
    title: "Stop ignoring a folder",
    description:
      "Stop ignoring a folder, for example when the user decides it is a project after all. It can then be linked to a project again.",
    input: ignoreInput,
    op: unignorePath,
    writes: true,
  }),
  defineTool({
    name: "project_list_ignored_paths",
    title: "List ignored folders",
    description:
      "List the folders the user said are not projects, oldest first, with when each was ignored. Check it before suggesting a project for a folder, or when the user asks which folders Memento leaves alone.",
    input: listIgnoredInput,
    op: listIgnoredPaths,
    writes: false,
  }),
];

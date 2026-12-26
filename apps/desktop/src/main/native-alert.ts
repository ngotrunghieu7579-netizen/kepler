// The Mac's own alert for a question that must be answered before going on (ConfirmDialog.tsx).
import type { MessageBoxOptions } from "electron";
import type { AlertRequest } from "../shared/native";

const isText = (v: unknown, most: number): v is string =>
  typeof v === "string" && v.length > 0 && v.length <= most;

/** Throws for anything that isn't a question with two to four answers. */
export function parseAlert(value: unknown): AlertRequest {
  const v = (typeof value === "object" && value !== null ? value : {}) as Record<string, unknown>;
  if (
    !isText(v.message, 1000) ||
    (v.detail !== undefined && !isText(v.detail, 8000)) ||
    (v.panel !== undefined && typeof v.panel !== "string") ||
    !Array.isArray(v.buttons) ||
    v.buttons.length < 2 ||
    v.buttons.length > 4 ||
    !v.buttons.every((b) => isText(b, 200))
  )
    throw new Error("Unknown alert");
  return {
    message: v.message,
    detail: v.detail as string | undefined,
    buttons: v.buttons as string[],
    warning: v.warning === true,
    panel: v.panel as string | undefined,
  };
}

export function alertOptions(request: AlertRequest): MessageBoxOptions {
  const safe = request.buttons.length - 1;
  return {
    type: request.warning ? "warning" : "question",
    message: request.message,
    detail: request.detail,
    buttons: request.buttons,
    defaultId: safe,
    cancelId: safe,
  };
}

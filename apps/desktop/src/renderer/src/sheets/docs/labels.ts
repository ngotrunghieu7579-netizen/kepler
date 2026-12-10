// How the Documents screen names who changed a document. An outside editor is any program
// that saved the file without Kepler.
import type { DocAuthor } from "@kepler/backend/protocol";
import { BY, WHO } from "../../panel/labels";

/** At the start of a line: "An outside editor, Dec 2". */
export const DOC_WHO: Record<DocAuthor, string> = { ...WHO, "outside-editor": "An outside editor" };

/** Inside a sentence: "Last edited by an outside editor". */
export const DOC_BY: Record<DocAuthor, string> = { ...BY, "outside-editor": "an outside editor" };

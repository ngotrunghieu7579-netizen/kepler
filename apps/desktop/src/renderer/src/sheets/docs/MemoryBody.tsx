import { Markdown } from "./Markdown";
import styles from "./MemoryBody.module.css";

const noDocument = () => null;
const noOpen = () => {};

/**
 * A memory's body, rendered: the one component the List's reader and the reading panel share, so
 * the same memory reads the same in both and with the same safety rules as a document (no raw
 * HTML parsed, no pictures loaded, web links shown with their address and not opened). A memory is not
 * a document of a project, so no link leads anywhere inside the app.
 */
export function MemoryBody({ body, className }: { body: string; className?: string }) {
  // A memory is plain notes more often than a document: its line breaks stay, and a `<Tag>` it
  // mentions stays on the page as text.
  return (
    <Markdown
      className={className ? `${styles.lines} ${className}` : styles.lines}
      content={body}
      resolve={noDocument}
      onOpen={noOpen}
      showHtmlAsText
    />
  );
}

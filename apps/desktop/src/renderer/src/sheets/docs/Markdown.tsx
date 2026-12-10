import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import styles from "./Markdown.module.css";

/**
 * A document, rendered. Raw HTML in the text is dropped and pictures are never fetched: a
 * document can come from anywhere Claude read, so nothing in it may load or run. A link to
 * another document of the project opens it here (`resolve` says which); any other link is shown
 * with its address and does nothing, because the app opens no URLs.
 */
export function Markdown({
  content,
  resolve,
  onOpen,
  className,
}: {
  className?: string;
  content: string;
  /** The document a link leads to, as a path in the project, or null. */
  resolve(href: string): string | null;
  onOpen(path: string): void;
}) {
  return (
    <div className={className ? `${styles.markdown} ${className}` : styles.markdown}>
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        skipHtml
        components={{
          a: ({ href, children }) => {
            const path = href ? resolve(href) : null;
            if (path !== null) {
              return (
                <button type="button" className={styles.docLink} onClick={() => onOpen(path)}>
                  {children}
                </button>
              );
            }
            return (
              <span className={styles.webLink} title={href}>
                {children}
              </span>
            );
          },
          img: ({ alt }) => (
            <span className={styles.image}>{alt ? `Picture: ${alt}` : "Picture"}</span>
          ),
          input: ({ checked }) => (
            <input type="checkbox" checked={Boolean(checked)} readOnly disabled />
          ),
        }}
      >
        {content}
      </ReactMarkdown>
    </div>
  );
}

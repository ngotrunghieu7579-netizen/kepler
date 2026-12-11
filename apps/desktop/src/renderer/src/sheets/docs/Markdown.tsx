import { createElement } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import styles from "./Markdown.module.css";

/**
 * A document's own headings start one level below the sheet's heading: a Markdown `#` is an
 * h2 (and a `######` stays h6), so a screen has one h1. The look follows the level written in the
 * document, which `data-level` carries to the stylesheet.
 */
function Heading({ level, children }: { level: number; children?: React.ReactNode }) {
  return createElement(`h${Math.min(level + 1, 6)}`, { "data-level": level }, children);
}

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
  showHtmlAsText = false,
}: {
  className?: string;
  /**
   * Show raw HTML in the text as the plain text it was written as (`<Tag>` stays `<Tag>`), where
   * a document drops it. Nothing is parsed, loaded or run either way: without a raw-HTML plugin
   * react-markdown prints it escaped.
   */
  showHtmlAsText?: boolean;
  content: string;
  /** The document a link leads to, as a path in the project, or null. */
  resolve(href: string): string | null;
  onOpen(path: string): void;
}) {
  return (
    <div className={className ? `${styles.markdown} ${className}` : styles.markdown}>
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        skipHtml={!showHtmlAsText}
        components={{
          h1: ({ children }) => <Heading level={1}>{children}</Heading>,
          h2: ({ children }) => <Heading level={2}>{children}</Heading>,
          h3: ({ children }) => <Heading level={3}>{children}</Heading>,
          h4: ({ children }) => <Heading level={4}>{children}</Heading>,
          h5: ({ children }) => <Heading level={5}>{children}</Heading>,
          h6: ({ children }) => <Heading level={6}>{children}</Heading>,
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

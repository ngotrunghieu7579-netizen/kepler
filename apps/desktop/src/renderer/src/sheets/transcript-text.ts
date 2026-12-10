/**
 * Claude's "Insight" notes arrive as plain text framed by two rule lines, each wrapped in
 * backticks (`✶ Insight ─────` … `─────`). Rendered as Markdown the rules would become inline
 * code, so they are lifted out here and shown as a callout instead.
 */
export type TextSegment = { kind: "text" | "insight"; text: string };

const HEADER = /^\s*`?\s*[✶★*]\s*Insight\s*[─—-]*\s*`?\s*$/;
const RULE = /^\s*`?\s*[─—-]{8,}\s*`?\s*$/;

export function splitInsights(text: string): TextSegment[] {
  const segments: TextSegment[] = [];
  let plain: string[] = [];
  let insight: string[] | null = null;

  const flush = () => {
    const joined = plain.join("\n").trim();
    if (joined) segments.push({ kind: "text", text: joined });
    plain = [];
  };

  for (const line of text.split("\n")) {
    if (insight === null) {
      if (HEADER.test(line)) {
        flush();
        insight = [];
      } else plain.push(line);
    } else if (RULE.test(line)) {
      const body = insight.join("\n").trim();
      if (body) segments.push({ kind: "insight", text: body });
      insight = null;
    } else insight.push(line);
  }
  // An insight never closed (the page ended mid-way): show what there is.
  if (insight !== null) {
    const body = insight.join("\n").trim();
    if (body) segments.push({ kind: "insight", text: body });
  }
  flush();
  return segments;
}

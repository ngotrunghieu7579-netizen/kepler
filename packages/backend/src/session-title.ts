// Match the generated envelope, never a filename mentioned in ordinary prose.
export function attachmentTitle(text: string): boolean {
  return /^# Files mentioned by the user:\s+##\s+/i.test(text.trim());
}

export function requestText(text: string): string {
  let request = text;
  if (attachmentTitle(text)) {
    const marker = /^## My request(?: for Codex)?:[ \t]*/im.exec(text);
    if (!marker) return "";
    request = text.slice(marker.index + marker[0].length);
  }
  // Codex can include skill mentions and empty image tags inside the request itself.
  return request
    .replace(/\[\$[\w:.-]+\]\([^\r\n)]*[/\\]SKILL\.md\)/gi, " ")
    .replace(/<image name=\[Image #\d+\] path="[^"\r\n]*">\s*<\/image>/gi, " ");
}

export function usableTitle(text: string): boolean {
  return (
    !!text.trim() &&
    !attachmentTitle(text) &&
    !/^(?:##\s+)?codex-clipboard-[\da-f]{8}-[\da-f-]{4,}/i.test(text.trim())
  );
}

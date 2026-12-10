// A small line diff, so the preview of `kepler connect` needs no dependency.

type Op = { kind: " " | "+" | "-"; text: string };

/** Line operations that turn `a` into `b`: the common head and tail are trimmed, then an LCS runs on the middle. */
function diffLines(a: string[], b: string[]): Op[] {
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head++;
  let tail = 0;
  while (
    tail < a.length - head &&
    tail < b.length - head &&
    a[a.length - 1 - tail] === b[b.length - 1 - tail]
  ) {
    tail++;
  }
  const midA = a.slice(head, a.length - tail);
  const midB = b.slice(head, b.length - tail);

  // lcs[i * w + j]: longest common subsequence of midA[i..] and midB[j..].
  const w = midB.length + 1;
  const lcs = new Uint32Array((midA.length + 1) * w);
  const at = (i: number, j: number) => lcs[i * w + j] as number;
  for (let i = midA.length - 1; i >= 0; i--) {
    for (let j = midB.length - 1; j >= 0; j--) {
      lcs[i * w + j] =
        midA[i] === midB[j] ? at(i + 1, j + 1) + 1 : Math.max(at(i + 1, j), at(i, j + 1));
    }
  }

  const ops: Op[] = a.slice(0, head).map((text) => ({ kind: " ", text }));
  let i = 0;
  let j = 0;
  while (i < midA.length || j < midB.length) {
    if (i < midA.length && j < midB.length && midA[i] === midB[j]) {
      ops.push({ kind: " ", text: midA[i] as string });
      i++;
      j++;
    } else if (i < midA.length && (j === midB.length || at(i + 1, j) >= at(i, j + 1))) {
      ops.push({ kind: "-", text: midA[i] as string });
      i++;
    } else {
      ops.push({ kind: "+", text: midB[j] as string });
      j++;
    }
  }
  for (const text of a.slice(a.length - tail)) ops.push({ kind: " ", text });
  return ops;
}

/**
 * A line diff of two pretty-printed JSON texts: `- ` for removed lines, `+ ` for added ones,
 * `  ` for the lines around a change, and `  …` where unchanged lines were left out.
 * Empty when the texts are equal.
 */
export function renderDiff(before: string, after: string, context = 2): string {
  if (before === after) return "";
  const ops = diffLines(before.split("\n"), after.split("\n"));
  const show = new Array<boolean>(ops.length).fill(false);
  ops.forEach((op, index) => {
    if (op.kind === " ") return;
    for (
      let k = Math.max(0, index - context);
      k <= Math.min(ops.length - 1, index + context);
      k++
    ) {
      show[k] = true;
    }
  });
  const lines: string[] = [];
  let skipped = false;
  ops.forEach((op, index) => {
    if (!show[index]) {
      skipped = true;
      return;
    }
    if (skipped && lines.length > 0) lines.push("  …");
    skipped = false;
    lines.push(`${op.kind} ${op.text}`);
  });
  return lines.join("\n");
}

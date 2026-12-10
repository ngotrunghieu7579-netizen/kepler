// Word diff for History's Compare and for a save that met someone else's change. Text is cut
// with Intl.Segmenter at word boundaries, which never fall inside a grapheme: a Vietnamese
// syllable with its marks ("phê"), an emoji, a ZWJ family emoji stay whole.

export type DiffOp = { op: "same" | "add" | "del"; text: string };

const words = new Intl.Segmenter(undefined, { granularity: "word" });

function tokenize(text: string): string[] {
  return Array.from(words.segment(text), (s) => s.segment);
}

/**
 * Beyond this many changed tokens the middle is shown as one removal and one addition: the
 * edit graph's trace grows with the square of the changes.
 */
const MAX_CHANGES = 2000;

type Step = "same" | "add" | "del";

/**
 * Myers' O(ND) diff of the keys `a` and `b`: the steps that turn a into b, in order. Null when
 * more than `maxChanges` tokens differ.
 */
function myers(a: string[], b: string[], maxChanges: number): Step[] | null {
  const n = a.length;
  const m = b.length;
  const max = Math.min(n + m, maxChanges);
  const offset = max + 1;
  const v = new Int32Array(2 * max + 3);
  // trace[d] holds v for k in [-d-1, d+1] as it was before round d.
  const trace: Int32Array[] = [];
  for (let d = 0; d <= max; d++) {
    trace.push(v.slice(offset - d - 1, offset + d + 2));
    for (let k = -d; k <= d; k += 2) {
      const down = k === -d || (k !== d && (v[offset + k - 1] ?? 0) < (v[offset + k + 1] ?? 0));
      let x = down ? (v[offset + k + 1] ?? 0) : (v[offset + k - 1] ?? 0) + 1;
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) {
        x++;
        y++;
      }
      v[offset + k] = x;
      if (x >= n && y >= m) return backtrack(trace, n, m);
    }
  }
  return null;
}

function backtrack(trace: Int32Array[], n: number, m: number): Step[] {
  const steps: Step[] = [];
  let x = n;
  let y = m;
  for (let d = trace.length - 1; d >= 0; d--) {
    const row = trace[d] as Int32Array;
    const at = (k: number) => row[k + d + 1] ?? 0;
    const k = x - y;
    const down = k === -d || (k !== d && at(k - 1) < at(k + 1));
    const prevK = down ? k + 1 : k - 1;
    const prevX = at(prevK);
    const prevY = prevX - prevK;
    while (x > prevX && y > prevY) {
      steps.push("same");
      x--;
      y--;
    }
    if (d > 0) steps.push(x === prevX ? "add" : "del");
    x = prevX;
    y = prevY;
  }
  return steps.reverse();
}

/**
 * What changed from `a` to `b`, word by word. Words are compared in NFC, so text typed with
 * combining marks equals the same text typed composed; unchanged runs show `b`'s text. Within
 * one change, the removed words come before the added ones.
 */
export function diffWords(a: string, b: string): DiffOp[] {
  const ta = tokenize(a);
  const tb = tokenize(b);
  const ka = ta.map((t) => t.normalize("NFC"));
  const kb = tb.map((t) => t.normalize("NFC"));

  let start = 0;
  while (start < ka.length && start < kb.length && ka[start] === kb[start]) start++;
  let endA = ka.length;
  let endB = kb.length;
  while (endA > start && endB > start && ka[endA - 1] === kb[endB - 1]) {
    endA--;
    endB--;
  }

  const steps: Step[] = Array(start).fill("same");
  const middle = myers(ka.slice(start, endA), kb.slice(start, endB), MAX_CHANGES);
  if (middle) steps.push(...middle);
  else steps.push(...Array(endA - start).fill("del"), ...Array(endB - start).fill("add"));
  steps.push(...Array(ka.length - endA).fill("same"));

  const ops: DiffOp[] = [];
  let dels = "";
  let adds = "";
  let same = "";
  const flushChange = () => {
    if (dels) ops.push({ op: "del", text: dels });
    if (adds) ops.push({ op: "add", text: adds });
    dels = "";
    adds = "";
  };
  const flushSame = () => {
    if (same) ops.push({ op: "same", text: same });
    same = "";
  };
  let i = 0;
  let j = 0;
  for (const step of steps) {
    if (step === "same") {
      flushChange();
      same += tb[j] ?? "";
      i++;
      j++;
    } else {
      flushSame();
      if (step === "del") dels += ta[i++] ?? "";
      else adds += tb[j++] ?? "";
    }
  }
  flushChange();
  flushSame();
  return ops;
}

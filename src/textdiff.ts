export type DiffOp = { op: "eq" | "del" | "add"; line: string };

/** Above this many cells the LCS table is skipped and a whole-replace diff is returned. */
const MAX_CELLS = 4_000_000;

/** Line-level diff using a longest-common-subsequence table. */
export function diffLines(a: string, b: string): DiffOp[] {
  const A = a.split("\n");
  const B = b.split("\n");
  let pre = 0;
  while (pre < A.length && pre < B.length && A[pre] === B[pre]) pre++;
  let suf = 0;
  while (suf < A.length - pre && suf < B.length - pre && A[A.length - 1 - suf] === B[B.length - 1 - suf]) suf++;
  const a2 = A.slice(pre, A.length - suf);
  const b2 = B.slice(pre, B.length - suf);
  const head: DiffOp[] = A.slice(0, pre).map((line) => ({ op: "eq", line }));
  const tail: DiffOp[] = A.slice(A.length - suf).map((line) => ({ op: "eq", line }));
  const n = a2.length;
  const m = b2.length;
  let mid: DiffOp[];
  if ((n + 1) * (m + 1) > MAX_CELLS) {
    mid = [...a2.map((line) => ({ op: "del" as const, line })), ...b2.map((line) => ({ op: "add" as const, line }))];
  } else {
    const w = m + 1;
    const t = new Uint32Array((n + 1) * w);
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        t[i * w + j] = a2[i] === b2[j] ? (t[(i + 1) * w + j + 1] ?? 0) + 1 : Math.max(t[(i + 1) * w + j] ?? 0, t[i * w + j + 1] ?? 0);
      }
    }
    mid = [];
    let i = 0;
    let j = 0;
    while (i < n && j < m) {
      if (a2[i] === b2[j]) {
        mid.push({ op: "eq", line: a2[i] as string });
        i++;
        j++;
      } else if ((t[(i + 1) * w + j] ?? 0) >= (t[i * w + j + 1] ?? 0)) mid.push({ op: "del", line: a2[i++] as string });
      else mid.push({ op: "add", line: b2[j++] as string });
    }
    while (i < n) mid.push({ op: "del", line: a2[i++] as string });
    while (j < m) mid.push({ op: "add", line: b2[j++] as string });
  }
  return [...head, ...mid, ...tail];
}

/** Render a unified-style diff body (no file headers) with `context` lines around changes. */
export function unifiedDiff(a: string, b: string, context = 2): string {
  const ops = diffLines(a, b);
  if (ops.every((o) => o.op === "eq")) return "";
  const keep = new Array<boolean>(ops.length).fill(false);
  ops.forEach((o, i) => {
    if (o.op !== "eq") for (let k = Math.max(0, i - context); k <= Math.min(ops.length - 1, i + context); k++) keep[k] = true;
  });
  const out: string[] = [];
  let aLine = 1;
  let bLine = 1;
  let i = 0;
  while (i < ops.length) {
    if (!keep[i]) {
      const o = ops[i] as DiffOp;
      if (o.op !== "add") aLine++;
      if (o.op !== "del") bLine++;
      i++;
      continue;
    }
    const startA = aLine;
    const startB = bLine;
    const body: string[] = [];
    let lenA = 0;
    let lenB = 0;
    while (i < ops.length && keep[i]) {
      const o = ops[i] as DiffOp;
      const sign = o.op === "eq" ? " " : o.op === "del" ? "-" : "+";
      body.push(`${sign}${o.line}`);
      if (o.op !== "add") {
        aLine++;
        lenA++;
      }
      if (o.op !== "del") {
        bLine++;
        lenB++;
      }
      i++;
    }
    out.push(`@@ -${startA},${lenA} +${startB},${lenB} @@`, ...body);
  }
  return out.join("\n");
}

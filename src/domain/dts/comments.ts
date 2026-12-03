/** Strip DTS block and line comments; keep comment-like text inside string literals. */
export function stripDtsComments(source: string, strict = false): string {
  if (!source.includes("/*") && !source.includes("//")) return source;
  const out: string[] = [];
  let i = 0, start = 0;
  let inString = false;

  while (i < source.length) {
    const ch = source[i];

    if (inString) {
      if (ch === "\\" && i + 1 < source.length) {
        i += 2;
        continue;
      }
      if (ch === '"') {
        inString = false;
      }
      i += 1;
      continue;
    }

    if (ch === '"') {
      inString = true;
      i += 1;
      continue;
    }

    const block = ch === "/" && source[i + 1] === "*";
    if (block || (ch === "/" && source[i + 1] === "/")) {
      const close = source.indexOf(block ? "*/" : "\n", i + 2);
      if (strict && block && close === -1) throw new SyntaxError("Unterminated DTS block comment");
      const end = close === -1 ? source.length : block ? close + 2 : close;
      out.push(source.slice(start, i), source.slice(i, end).replace(/[^\n]+/g, run => " ".repeat(run.length)));
      start = end;
      i = end;
      continue;
    }

    i += 1;
  }

  return out.length ? out.join("") + source.slice(start) : source;
}

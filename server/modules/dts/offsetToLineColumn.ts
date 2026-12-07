export type LineColumn = {
  line: number;
  column: number;
};

/** Index UTF-16 line starts once when a source needs repeated diagnostic lookups. */
export function indexSourceLines(source: string) {
  const starts = [0];
  for (let newline = source.indexOf("\n"); newline !== -1; newline = source.indexOf("\n", newline + 1)) {
    starts.push(newline + 1);
  }

  return {
    lineAt(offset: number): number {
      let first = 1;
      let last = starts.length;
      while (first < last) {
        const middle = Math.ceil((first + last) / 2);
        if (starts[middle - 1]! <= offset) first = middle;
        else last = middle - 1;
      }
      return first;
    },
    startOf(line: number): number | undefined {
      return starts[line - 1];
    },
  };
}

/** Convert a 0-based source offset to 1-based line/column. */
export function offsetToLineColumn(source: string, offset: number): LineColumn {
  let line = 1;
  let column = 1;
  const end = Math.min(Math.max(offset, 0), source.length);
  for (let i = 0; i < end; i += 1) {
    if (source[i] === "\n") {
      line += 1;
      column = 1;
    } else {
      column += 1;
    }
  }
  return { line, column };
}

import { describe, expect, it } from "vitest";
import { indexSourceLines, offsetToLineColumn } from "./offsetToLineColumn";

describe("source line index", () => {
  it("maps arbitrary UTF-16 offsets, including CRLF and empty lines", () => {
    const source = "😀a\r\n\n末\r尾\n";
    const index = indexSourceLines(source);
    expect([1, 2, 3, 4].map(line => index.startOf(line))).toEqual([0, 5, 6, 10]);
    for (const offset of [10, 1, 5, 0, 8, 3, 2, 4, 7, 6, 9, -1, 11]) {
      expect(index.lineAt(offset)).toBe(offsetToLineColumn(source, offset).line);
    }
    expect(index.startOf(0)).toBeUndefined();
    expect(index.startOf(5)).toBeUndefined();
  });

  it("keeps one line for an empty or single-line source", () => {
    for (const source of ["", "single line"]) {
      const index = indexSourceLines(source);
      expect(index.lineAt(source.length + 1)).toBe(1);
      expect(index.startOf(1)).toBe(0);
      expect(index.startOf(2)).toBeUndefined();
    }
  });
});

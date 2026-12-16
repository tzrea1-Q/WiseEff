import { describe, expect, it } from "vitest";
import type { LogEvidence, LogRecord } from "@/domain/prototype/types";
import { initialState } from "@/infrastructure/mock/prototypeState";
import { createHistoryFilter, filterRawRows, indexLogEvidence, parseRawRows } from "./logViewerModel";

describe("log viewer model", () => {
  it("keeps stable newest-first order when filtering history without reordering the source", () => {
    const logs: LogRecord[] = [
      { ...initialState.logs[0], id: "1", fileName: "A.log", capturedAt: "2026-01-01", status: "Failed" },
      { ...initialState.logs[0], id: "2", fileName: "a.LOG", capturedAt: "2026-02-01", status: "Complete" },
      { ...initialState.logs[0], id: "3", fileName: "B.log", capturedAt: "2026-02-01", status: "Failed" }
    ];
    const filter = createHistoryFilter(logs);
    expect(filter("", "all").map((log) => log.id)).toEqual(["2", "3", "1"]);
    expect(filter(" A. ", "all").map((log) => log.id)).toEqual(["2", "1"]);
    expect(filter("a.", "Failed").map((log) => log.id)).toEqual(["1"]);
    expect(logs.map((log) => log.id)).toEqual(["1", "2", "3"]);
  });

  it("keeps the first linked evidence and excludes identically numbered lines from other files", () => {
    const first: LogEvidence = {
      id: "first", stageId: "parse", lineNumbers: [2, 4], inference: "", suggestedAction: ""
    };
    const second = { ...first, id: "second", filePath: "A.log", lineNumbers: [2] };
    const other = { ...first, id: "other", filePath: "B.log" };
    const byLine = indexLogEvidence([other, first, second], "A.log");
    expect(byLine.get(2)).toEqual([first, second]);
    expect(byLine.get(4)).toEqual([first]);
  });

  it("combines raw column filters while keeping file line numbers and hiding empty columns", () => {
    const rows = parseRawRows(["plain", "10 INFO [cpu] ready", "11 WARN [cpu] ready", "12 INFO [cpu] busy"]);
    expect(filterRawRows(rows, { time: [] }).visibleRawLogRows).toBe(rows);
    const result = filterRawRows(rows, { time: ["10", "11", "12"], module: ["INFO [cpu]"], content: ["busy"] });
    expect(result).toEqual({ visibleRawLogRows: [rows[3]], showTime: true, showModule: true });
    expect(result.visibleRawLogRows[0].lineNumber).toBe(4);
    expect(filterRawRows(rows, { content: ["plain"] })).toEqual({
      visibleRawLogRows: [rows[0]], showTime: false, showModule: false
    });
  });
});

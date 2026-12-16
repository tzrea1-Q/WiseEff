import type { HeaderFilterState } from "@/components/tableFilterUtils";
import type { LogEvidence, LogRecord } from "@/domain/prototype/types";

// Parse each timestamp once per history snapshot, independently of sorting
// comparisons and subsequent changes to the search text or status.
export function createHistoryFilter(logs: readonly LogRecord[]) {
  const sorted = logs.map((log) => ({
    log, time: Date.parse(log.capturedAt), name: log.fileName.toLocaleLowerCase()
  })).sort((a, b) => b.time - a.time);

  return (search: string, status: string) => {
    const query = search.trim().toLocaleLowerCase();
    const matches: LogRecord[] = [];
    for (const { log, name } of sorted) {
      if ((status === "all" || log.status === status) && (!query || name.includes(query))) matches.push(log);
    }
    return matches;
  };
}

export function indexLogEvidence(items: readonly LogEvidence[], rawFilePath: string) {
  const map = new Map<number, LogEvidence[]>();
  for (const evidence of items) {
    if (evidence.filePath && evidence.filePath !== rawFilePath) continue;
    for (const lineNumber of evidence.lineNumbers) {
      const group = map.get(lineNumber);
      if (group) group.push(evidence);
      else map.set(lineNumber, [evidence]);
    }
  }
  return map;
}

const LOG_LINE_RE = /^(\S+)\s+(\w+)\s+\[([^\]]+)\]\s*(.*)/;

function parseLogLine(line: string) {
  const m = LOG_LINE_RE.exec(line);
  if (m) {
    return { time: m[1], module: `${m[2]} [${m[3]}]`, content: m[4] };
  }
  return { time: "", module: "", content: line };
}

export type ParsedLogLine = ReturnType<typeof parseLogLine>;

export function parseRawRows(rawLines: readonly string[]) {
  return rawLines.map((line, index) => ({ lineNumber: index + 1, parsed: parseLogLine(line) }));
}

const rawColumns = ["time", "module", "content"] as const;

export function filterRawRows(rows: ReturnType<typeof parseRawRows>, filters: HeaderFilterState) {
  const active = rawColumns
    .filter((key) => filters[key]?.length)
    .map((key) => ({ key, values: new Set(filters[key]) }));
  const visibleRawLogRows = active.length
    ? rows.filter(({ parsed }) => active.every(({ key, values }) => values.has(parsed[key])))
    : rows;

  return {
    visibleRawLogRows,
    showTime: visibleRawLogRows.some((row) => row.parsed.time),
    showModule: visibleRawLogRows.some((row) => row.parsed.module)
  };
}

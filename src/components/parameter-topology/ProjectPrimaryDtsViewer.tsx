import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";

export type DtsViewerFocusSpan = {
  startLine: number;
  endLine: number;
  startColumn?: number;
  endColumn?: number;
};

export type DtsViewerSessionChangeMarker = {
  propertyIdentity: string;
  startLine: number;
};

export type ProjectPrimaryDtsViewerProps = {
  fileName: string;
  versionNumber?: number;
  hideHeader?: boolean;
  text: string;
  /** 1-based line to scroll into view and highlight; null clears highlight */
  focusLine?: number | null;
  /** Multi-line source locator highlight; wins over focusLine when both are set */
  focusSpan?: DtsViewerFocusSpan | null;
  /** Controlled find query from workbench search box (optional) */
  findQuery?: string;
  /** Bumps to advance to next find match */
  findNextToken?: number;
  onFindStatusChange?: (status: { matchCount: number; activeIndex: number }) => void;
  /** Fires with the nearest 1-based line when the source pane scrolls (does not steal focus) */
  onVisibleLineChange?: (line: number) => void;
  /** Session-change gutter markers keyed by the same property identity as the task dock */
  sessionChangeMarkers?: readonly DtsViewerSessionChangeMarker[];
  className?: string;
  bodyAriaLabel?: string;
};

type FindMatch = {
  index: number;
  lineNumber: number;
  start: number;
  end: number;
};

function collectFindMatches(lines: string[], query: string): FindMatch[] {
  const trimmed = query.trim();
  if (!trimmed) {
    return [];
  }

  const matches: FindMatch[] = [];
  lines.forEach((line, index) => {
    let offset = 0;
    while (offset <= line.length) {
      const foundAt = line.indexOf(trimmed, offset);
      if (foundAt === -1) {
        break;
      }
      matches.push({
        index: matches.length,
        lineNumber: index + 1,
        start: foundAt,
        end: foundAt + trimmed.length
      });
      offset = foundAt + 1;
    }
  });
  return matches;
}

function renderLineText(
  line: string,
  lineNumber: number,
  lineMatches: FindMatch[],
  activeMatchIndex: number
) {
  if (lineMatches.length === 0) {
    return line;
  }

  const segments: ReactNode[] = [];
  let cursor = 0;
  lineMatches.forEach((match) => {
    if (cursor < match.start) {
      segments.push(line.slice(cursor, match.start));
    }
    segments.push(
      <mark
        key={`${lineNumber}-${match.start}`}
        className={
          match.index === activeMatchIndex
            ? "project-primary-dts-viewer__find-match is-active"
            : "project-primary-dts-viewer__find-match"
        }
      >
        {line.slice(match.start, match.end)}
      </mark>
    );
    cursor = match.end;
  });
  if (cursor < line.length) {
    segments.push(line.slice(cursor));
  }
  return segments;
}

export function ProjectPrimaryDtsViewer({
  fileName,
  versionNumber,
  hideHeader = false,
  text,
  focusLine = null,
  focusSpan = null,
  findQuery = "",
  findNextToken = 0,
  onFindStatusChange,
  onVisibleLineChange,
  sessionChangeMarkers = [],
  className,
  bodyAriaLabel
}: ProjectPrimaryDtsViewerProps) {
  const lines = useMemo(() => text.split("\n"), [text]);
  const lineRefs = useRef(new Map<number, HTMLDivElement>());
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const findMatches = useMemo(
    () => collectFindMatches(lines, findQuery),
    [findQuery, lines]
  );
  const markersByLine = useMemo(() => {
    const map = new Map<number, string>();
    for (const marker of sessionChangeMarkers) {
      if (marker.startLine >= 1 && !map.has(marker.startLine)) {
        map.set(marker.startLine, marker.propertyIdentity);
      }
    }
    return map;
  }, [sessionChangeMarkers]);
  const matchesByLine = useMemo(() => {
    const byLine = new Map<number, FindMatch[]>();
    for (const match of findMatches) {
      const group = byLine.get(match.lineNumber);
      if (group) group.push(match);
      else byLine.set(match.lineNumber, [match]);
    }
    return byLine;
  }, [findMatches]);
  const [cursor, setCursor] = useState({ fileName, versionNumber, text, findQuery, findNextToken, index: 0 });
  const changed = cursor.fileName !== fileName || cursor.versionNumber !== versionNumber
    || cursor.text !== text || cursor.findQuery !== findQuery;
  if (changed || cursor.findNextToken !== findNextToken) {
    const index = changed || !findMatches.length || findNextToken <= 0 ? 0 : (cursor.index + 1) % findMatches.length;
    setCursor({ fileName, versionNumber, text, findQuery, findNextToken, index });
  }
  const activeMatchIndex = cursor.index;

  useEffect(() => {
    onFindStatusChange?.({
      matchCount: findMatches.length,
      activeIndex: findMatches.length === 0 ? 0 : activeMatchIndex + 1
    });
  }, [activeMatchIndex, findMatches.length, onFindStatusChange]);

  const effectiveFocusStart =
    focusSpan && focusSpan.startLine >= 1
      ? focusSpan.startLine
      : focusLine != null && focusLine >= 1
        ? focusLine
        : null;
  const effectiveFocusEnd =
    focusSpan && focusSpan.endLine >= 1
      ? Math.max(focusSpan.endLine, focusSpan.startLine)
      : effectiveFocusStart;

  useEffect(() => {
    if (effectiveFocusStart == null) {
      return;
    }
    lineRefs.current.get(effectiveFocusStart)?.scrollIntoView({ block: "center" });
  }, [effectiveFocusStart, effectiveFocusEnd, text]);

  useEffect(() => {
    const body = bodyRef.current;
    if (!body || !onVisibleLineChange) {
      return;
    }
    const handleScroll = () => {
      const bodyTop = body.getBoundingClientRect().top;
      let nearest: number | null = null;
      let nearestDistance = Number.POSITIVE_INFINITY;
      for (const [lineNumber, element] of lineRefs.current.entries()) {
        const distance = Math.abs(element.getBoundingClientRect().top - bodyTop);
        if (distance < nearestDistance) {
          nearestDistance = distance;
          nearest = lineNumber;
        }
      }
      if (nearest != null) {
        onVisibleLineChange(nearest);
      }
    };
    body.addEventListener("scroll", handleScroll, { passive: true });
    return () => body.removeEventListener("scroll", handleScroll);
  }, [onVisibleLineChange, text]);

  useEffect(() => {
    if (findMatches.length === 0) {
      return;
    }
    const activeMatch = findMatches[activeMatchIndex];
    if (!activeMatch) {
      return;
    }
    lineRefs.current.get(activeMatch.lineNumber)?.scrollIntoView({ block: "center" });
  }, [activeMatchIndex, findMatches]);

  const rootClassName = ["project-primary-dts-viewer", className].filter(Boolean).join(" ");

  return (
    <section className={rootClassName} aria-label={versionNumber == null ? fileName : `${fileName} · v${versionNumber}`}>
      {!hideHeader ? <header className="project-primary-dts-viewer__meta"><strong>{fileName}</strong>{versionNumber != null ? <span>版本 {versionNumber}</span> : null}<span>只读来源</span></header> : null}
      <div ref={bodyRef} className="project-primary-dts-viewer__body" role="region" aria-label={bodyAriaLabel ?? "DTS 源码"} tabIndex={0 /* eslint-disable-line jsx-a11y/no-noninteractive-tabindex -- This overflowing source scrollport must support keyboard scrolling. */}>
        {lines.map((line, index) => {
          const lineNumber = index + 1;
          const isFocused =
            effectiveFocusStart != null &&
            effectiveFocusEnd != null &&
            lineNumber >= effectiveFocusStart &&
            lineNumber <= effectiveFocusEnd;
          const sessionIdentity = markersByLine.get(lineNumber);
          const lineClassName = [
            "project-primary-dts-viewer__line",
            isFocused ? "is-focused" : "",
            sessionIdentity ? "has-session-change" : ""
          ]
            .filter(Boolean)
            .join(" ");
          const renderedLine = renderLineText(
            line,
            lineNumber,
            matchesByLine.get(lineNumber) ?? [],
            activeMatchIndex
          );

          return (
            <div
              key={lineNumber}
              ref={(element) => {
                if (element) {
                  lineRefs.current.set(lineNumber, element);
                } else {
                  lineRefs.current.delete(lineNumber);
                }
              }}
              className={lineClassName}
              data-line={lineNumber}
              data-focused={isFocused ? "true" : undefined}
            >
              <span
                className="project-primary-dts-viewer__line-number"
                aria-hidden="true"
                data-line={String(lineNumber)}
                {...(sessionIdentity
                  ? {
                      "data-session-gutter": sessionIdentity
                    }
                  : {})}
              >
                {lineNumber}
              </span>
              <code className="project-primary-dts-viewer__line-text">{renderedLine}</code>
            </div>
          );
        })}
      </div>
    </section>
  );
}

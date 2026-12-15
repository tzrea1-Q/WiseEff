import { memo, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent } from "react";
import { Button, Input } from "antd";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { ConfirmDialog } from "@/components/common/ConfirmDialog";
import { FileDropZone } from "@/components/common/FileDropZone";
import { SectionEmpty, SectionError, SectionSkeleton } from "@/components/common/SectionState";
import { DesignProvider } from "@/components/design-system/DesignProvider";
import { actionStyle } from "@/components/design-system/actionStyle";
import { mockSkillSample } from "@/infrastructure/mock/logSkills";
import { formatBytes } from "@/domain/format/formatBytes";
import type { SkillAuthoringRepository, SkillSample, SkillSpec, ParsePreview } from "./types";
import "./skill-sample-pane.css";

function extractorColor(index: number): CSSProperties {
  // The schema caps extractors at 200; mix adjacent categorical tokens without repeating a color.
  return { "--extractor-color": `color-mix(in srgb, var(--chart-${index % 5 + 1}) ${50 + Math.floor(index / 5)}%, var(--chart-${(index + 1) % 5 + 1}))` } as CSSProperties;
}

type LineProps = {
  highlightedLine?: number | null;
  highlightRequest?: number;
  selectedLine?: number | null; onLineSelect?: (line: number) => void;
  extractors?: NonNullable<SkillSpec["parsing"]>["extractors"]; highlightPreview?: ParsePreview;
};

const PAGE_LINES = 100;

// Keep the full text for parsing. Only the displayed slice needs DOM nodes,
// line decorations and keyboard targets, even for a 5,000-line sample.
const SampleLines = memo(function SampleLines({
  content, highlightedLine, highlightRequest, selectedLine, onLineSelect, extractors, highlightPreview
}: LineProps & { content: string }) {
  const lines = useMemo(() => content ? content.replace(/(?:\r\n|\n|\r)$/, "").split(/\r\n|\n|\r/) : [], [content]);
  const viewport = useRef<HTMLDivElement>(null);
  const shortcutsId = useId();
  const [position, setPosition] = useState<{ line: number; highlightedLine?: number | null; highlightRequest?: number }>();
  const manual = position && position.highlightedLine === highlightedLine && position.highlightRequest === highlightRequest;
  const cursor = Math.max(1, Math.min(manual ? position.line : highlightedLine ?? selectedLine ?? 1, lines.length));
  const start = Math.floor((cursor - 1) / PAGE_LINES) * PAGE_LINES;
  const end = Math.min(start + PAGE_LINES, lines.length);
  const move = (line: number) => setPosition({ line, highlightedLine, highlightRequest });
  useLayoutEffect(() => {
    const target = viewport.current?.children[cursor - start - 1] as HTMLElement | undefined;
    if (!target || (!manual && !highlightedLine)) return;
    if (manual) target.focus({ preventScroll: true });
    target.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [cursor, start, manual, highlightedLine, highlightRequest, position]);

  const rules = useMemo(() => new Map(extractors?.map((item, i) => [item.id, i])), [extractors]);
  const matches = useMemo(() => {
    const map = new Map<number, Set<string>>();
    for (const event of highlightPreview?.events ?? []) {
      if (!rules.has(event.extractor)) continue;
      const last = Math.min(event.endLine ?? event.line, end);
      for (let n = Math.max(event.line, start + 1); n <= last; n++) {
        const ids = map.get(n) ?? new Set<string>();
        ids.add(event.extractor);
        map.set(n, ids);
      }
    }
    return map;
  }, [highlightPreview, rules, start, end]);

  function navigate(event: KeyboardEvent<HTMLButtonElement>, line: number) {
    if (event.nativeEvent.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const keys: Record<string, number> = { ArrowUp: line - 1, ArrowDown: line + 1, PageUp: line - PAGE_LINES,
      PageDown: line + PAGE_LINES, Home: 1, End: lines.length };
    if (!Object.hasOwn(keys, event.key)) return;
    event.preventDefault();
    move(keys[event.key]);
  }

  return <>
    {lines.length > PAGE_LINES && <div className="skill-sample-nav" role="group" aria-label="样例行导航">
      <Button {...actionStyle("outline", "sm")} htmlType="button" aria-label="上一页样例" disabled={!start}
        icon={<ChevronLeft size={14} />} onClick={() => move(start - PAGE_LINES + 1)} />
      <span aria-live="polite">{start + 1}–{end} / {lines.length}</span>
      <Button {...actionStyle("outline", "sm")} htmlType="button" aria-label="下一页样例" disabled={end === lines.length}
        icon={<ChevronRight size={14} />} onClick={() => move(end + 1)} />
      <Input size="small" type="number" aria-label="跳转到样例行" placeholder="行号 ↵" min={1} max={lines.length}
        onPressEnter={event => {
          if (event.nativeEvent.isComposing) return;
          event.preventDefault();
          const input = event.currentTarget;
          if (input.value && input.reportValidity()) move(input.valueAsNumber);
        }} />
    </div>}
    {onLineSelect && <span className="sr-only" id={shortcutsId}>
      用上下方向键移动，Home 和 End 定位首尾，Page Up 和 Page Down 翻页，回车或空格选行。
    </span>}
    <div className="skill-sample-content" data-sample-scroll role="region" aria-label="样例内容"
      aria-describedby={onLineSelect ? shortcutsId : undefined}
      tabIndex={onLineSelect ? undefined : 0} ref={viewport}>
      {lines.slice(start, end).map((line, index) => {
        const number = start + index + 1;
        const ids = Array.from(matches.get(number) ?? []);
        const color = rules.get(ids[0]);
        const text = <><span aria-hidden="true">{number}</span><code>{line || "\u00a0"}</code>
          {!!ids.length && <span className="skill-extractor-matches">{ids.map(id => {
            const rule = rules.get(id)!;
            return <span key={id} style={extractorColor(rule)}>抽取规则 {rule + 1}</span>;
          })}</span>}</>;
        return onLineSelect ? <button type="button" className="skill-sample-line skill-sample-line--selectable"
          key={number} tabIndex={number === cursor ? 0 : -1} data-highlighted={highlightedLine === number || undefined}
          onKeyDown={event => navigate(event, number)}
          data-extractor-match={ids.length ? "true" : undefined} style={color !== undefined ? extractorColor(color) : undefined}
          aria-label={`选择样例第 ${number} 行：${line}${ids.length ? `；匹配抽取器 ${ids.join("、")}` : ""}`}
          aria-pressed={selectedLine === number} onClick={() => { move(number); onLineSelect(number); }}>{text}</button>
          : <div key={number} className="skill-sample-line" tabIndex={-1} data-highlighted={highlightedLine === number || undefined}
            data-extractor-match={ids.length ? "true" : undefined} style={color !== undefined ? extractorColor(color) : undefined}>{text}</div>;
      })}
    </div>
  </>;
});

type SampleProps = LineProps & {
  skillId: string; repository?: Partial<SkillAuthoringRepository>; apiMode: boolean; canEdit: boolean;
  onSampleChange?: (sample: SkillSample | null) => void;
  highlightError?: string;
};

export function SkillSamplePane(props: SampleProps) {
  return <DesignProvider><SamplePane key={props.skillId} {...props} /></DesignProvider>;
}

function SamplePane({ skillId, repository, apiMode, canEdit, onSampleChange, highlightedLine, highlightRequest, selectedLine, onLineSelect, extractors, highlightPreview, highlightError }: SampleProps) {
  const [request, setRequest] = useState({ apiMode, repository, afterUpload: false });
  const [result, setResult] = useState<{ request: typeof request; sample: SkillSample | null; failed?: boolean }>();
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [selectedFiles, setSelectedFiles] = useState<File[]>([]);
  const active = useRef<typeof request | null>(null);
  const loading = result?.request !== request;
  const sample = loading ? null : result.sample;
  const loadError = !loading && result.failed;
  const writable = apiMode && canEdit;
  const disabled = !writable || pending || loading || loadError;
  if (request.repository !== repository || request.apiMode !== apiMode) {
    setRequest({ apiMode, repository, afterUpload: false });
    setPending(false); setConfirm(false); setError(""); setSelectedFiles([]);
  } else if (!writable && (confirm || selectedFiles.length || error)) {
    setConfirm(false); setError(""); setSelectedFiles([]);
  }
  useLayoutEffect(() => {
    active.current = request;
    let cancelled = false;
    async function load() {
      try {
        const item = request.apiMode ? await request.repository?.getSkillSample?.(skillId)
          : skillId === mockSkillSample.skillId ? mockSkillSample : null;
        if (cancelled) return;
        if (item === undefined || (item && item.skillId !== skillId)) {
          setResult({ request, sample: null, failed: true });
        } else {
          setResult({ request, sample: item });
        }
      } catch {
        if (!cancelled) setResult({ request, sample: null, failed: true });
      }
    }
    void load();
    return () => { cancelled = true; active.current = null; };
  }, [skillId, request]);
  useEffect(() => { onSampleChange?.(sample); }, [sample, onSampleChange]);

  const upload = async (file: File) => {
    if (disabled || confirm) return;
    setSelectedFiles([file]);
    if (file.size > 2 * 1024 * 1024) { setError("样例日志不能超过 2 MiB。"); return; }
    if (!repository?.replaceSkillSample) { setError("当前无法上传样例日志。"); return; }
    setPending(true); setError("");
    try {
      await repository.replaceSkillSample(skillId, file);
      if (active.current !== request) return;
      // The old sample is no longer valid even if fetching its replacement fails.
      setSelectedFiles([]); setRequest({ apiMode, repository, afterUpload: true });
    } catch {
      if (active.current === request) setError("上传失败，请选择不超过 2 MiB 的文本文件或日志包后重试。");
    } finally {
      if (active.current === request) setPending(false);
    }
  };
  const remove = async () => {
    if (disabled || !confirm || !sample || !repository?.deleteSkillSample) return;
    setPending(true); setError("");
    try {
      await repository.deleteSkillSample(skillId);
      if (active.current !== request) return;
      setResult({ request, sample: null }); setSelectedFiles([]); setConfirm(false);
    } catch {
      if (active.current === request) setError("删除失败，请重试。");
    } finally {
      if (active.current === request) setPending(false);
    }
  };
  return <div className="skill-sample-pane" aria-busy={pending || loading}>
    <h2>样例日志</h2>
    <FileDropZone label="选择样例日志" browseLabel={sample ? "替换样例" : "上传样例日志"} disabled={disabled} files={selectedFiles}
      hint="选择文本文件或日志包，最大 2 MiB；选择后立即上传。" onSelect={files => void upload(files[0])} onRemove={() => { setSelectedFiles([]); setError(""); }} />
    {!apiMode ? <p>演示样例仅供查看。</p> : !canEdit ? <p>上传和删除需要技能管理权限。</p> : null}
    {error && !confirm ? <p role="alert">{error}</p> : null}
    {loading ? <SectionSkeleton label="正在加载样例日志" /> : loadError ? <SectionError
      message={request.afterUpload ? "样例已上传，但无法读取新内容。" : "无法加载样例日志"} onRetry={() => setRequest({ ...request })} />
      : sample ? <>
        <header><div className="skill-sample-file"><strong>{sample.fileName}</strong><p>{formatBytes(sample.sizeBytes)} · {sample.lineCount.toLocaleString("zh-CN")} 行</p></div>
          <div className="dialog-actions">
            <Button {...actionStyle("outline", "sm")} htmlType="button" danger disabled={disabled || !repository?.deleteSkillSample}
              onClick={() => { setError(""); setConfirm(true); }}>删除样例</Button></div></header>
        {sample.truncated ? <p>仅显示前 5000 行</p> : null}
        {sample.contentFilePath && sample.contentFilePath !== sample.fileName ? <p>当前内容：{sample.contentFilePath}</p> : null}
        {extractors?.length ? <>
          <ul className="skill-extractor-legend" aria-label="抽取器高亮图例">{extractors.map((extractor, index) => <li key={extractor.id} style={extractorColor(index)}>
            <span className="skill-extractor-swatch" aria-hidden="true" /><span>抽取规则 {index + 1} · {highlightPreview ? `${highlightPreview.counts.byExtractor[extractor.id] ?? 0} 次命中` : "等待预览"}</span>
          </li>)}</ul>
          <p>匹配行标注抽取规则；重叠匹配显示全部规则。{highlightPreview?.truncated ? "预览已达上限，仅高亮返回的匹配行（最多 500 个事件）。" : ""}</p>
          {highlightError ? <p role="alert">{highlightError}</p> : null}
        </> : null}
        <SampleLines content={sample.content} highlightedLine={highlightedLine} highlightRequest={highlightRequest}
          selectedLine={selectedLine} onLineSelect={onLineSelect} extractors={extractors} highlightPreview={highlightPreview} />
      </> : <SectionEmpty message="上传样例日志，后续解析与信号规则会用它实时预览。" />}
    <ConfirmDialog open={confirm && writable && !!sample} title="删除样例日志？"
      description={`删除「${sample?.fileName}」后，后续预览需要重新上传样例。技能版本不受影响。`}
      confirmLabel="删除样例" pending={pending} tone="danger" error={error}
      onCancel={() => { setConfirm(false); setError(""); }} onConfirm={() => void remove()} />
  </div>;
}

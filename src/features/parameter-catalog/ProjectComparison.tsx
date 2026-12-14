import { Button } from "antd";
import { DesignProvider } from "@/components/design-system/DesignProvider";
import { actionStyle } from "@/components/design-system/actionStyle";
import { useEffect, useMemo, useRef, useState } from "react";
import { Copy, ExternalLink } from "lucide-react";
import { SelectControl } from "@/components/common/SelectControl";
import { ProjectSelectControl } from "@/components/common/ProjectTree";
import { SectionEmpty, SectionError, SectionSkeleton } from "@/components/common/SectionState";
import type { ParameterCatalogRepository } from "@/application/ports/ParameterCatalogRepository";
import type { CatalogProjectConfigurationsResponse } from "@/infrastructure/http/parameterCatalogDtos";
import { WiseEffApiError } from "@/infrastructure/http/apiClient";
import { diffLines } from "@/application/project-configuration/sourceTextMerge";
import { formatAbsolute } from "@/domain/format/formatDateTime";
import { dtsValuesEquivalent } from "@/domain/parameter-topology/dtsValueEquality";
import { configurationPlatforms } from "./projectConfigurationPlatforms";

type Instance = NonNullable<CatalogProjectConfigurationsResponse["baseline"]>;
type SideLine = { text: string; number: number; changed: boolean };
type PairLine = { left?: SideLine; right?: SideLine };

/** Align insertions and removals with the workbench's bounded Myers diff. */
export function comparisonLines(left: string, right: string) {
  const split = (text: string) => text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
  const difference = diffLines(split(left), split(right));
  const rows: PairLine[] = [];
  let leftNumber = 0;
  let rightNumber = 0;
  let removed: SideLine[] = [];
  let added: SideLine[] = [];
  const flush = () => {
    for (let i = 0; i < Math.max(removed.length, added.length); i++) rows.push({ left: removed[i], right: added[i] });
    removed = []; added = [];
  };
  for (const line of difference.lines) {
    if (line.marker === "-") removed.push({ text: line.text, number: ++leftNumber, changed: true });
    else if (line.marker === "+") added.push({ text: line.text, number: ++rightNumber, changed: true });
    else {
      flush();
      rows.push({ left: { text: line.text, number: ++leftNumber, changed: false }, right: { text: line.text, number: ++rightNumber, changed: false } });
    }
  }
  flush();
  return { rows, bounded: difference.bounded };
}

const comparisonStatus = (status: NonNullable<Instance["comparison"]>["status"]) => ({
  same: "类型化值相同", different: "类型化值不同", "different-semantics": "定义语义不同，不计算差值",
  unsupported: "复杂表达式或引用，仅供原文查看", unavailable: "缺少比较所需证据"
})[status];

export function ProjectComparison({ repository, organizationId, definitionId, baselineId, targetId, onChange, onOpenProject }: {
  repository: ParameterCatalogRepository; organizationId?: string; definitionId: string;
  baselineId?: string | null; targetId?: string | null;
  onChange: (update: { baseline: string | null; target: string | null }, mode?: "push" | "replace") => void;
  onOpenProject?: (row: Instance) => void;
}) {
  const context = JSON.stringify([organizationId, definitionId]);
  const [retry, setRetry] = useState(0);
  const [inventory, setInventory] = useState<{ context: string; repository: ParameterCatalogRepository; items: Instance[]; platforms: ReadonlyMap<string, readonly string[]>; cursor: string | null; seen: string[]; loading: boolean; finding?: boolean; findError?: boolean; error?: unknown } | null>(null);
  const [inventoryError, setInventoryError] = useState<unknown>(null);
  const generation = useRef({ active: false });
  const linkedPair = useRef(false);
  useEffect(() => { linkedPair.current = !!baselineId && !!targetId; }, [baselineId, targetId]);
  const [loaded, setLoaded] = useState<{ context: string; repository: ParameterCatalogRepository; result?: CatalogProjectConfigurationsResponse; error?: unknown } | null>(null);
  const [copyStatus, setCopyStatus] = useState<{ context: string; message: string; error: boolean } | null>(null);
  useEffect(() => {
    let active = true;
    const token = { active: true };
    generation.current = token;
    setInventory(null); setInventoryError(null);
    void (async () => {
      if (!repository.getProjectConfigurations) throw new Error("Configuration read unavailable");
      const page = await repository.getProjectConfigurations(definitionId, { valueState: "present" });
      if (!active) return;
      const items = page.items.filter((item): item is Instance => item.kind === "instance" && item.valueState === "present");
      const projects = new Set(items.map(item => item.projectId));
      const finding = !linkedPair.current && projects.size < 2 && page.summary.configuredProjectCount > projects.size;
      setInventory({ context, repository, items, platforms: configurationPlatforms(page.projects),
        cursor: page.nextCursor, seen: page.nextCursor ? [page.nextCursor] : [], loading: false, finding });
      if (!finding) return;
      try {
        const found = await repository.getProjectConfigurations(definitionId, { valueState: "present", limit: 1, ...(items[0] ? { excludeProjectId: items[0].projectId } : {}) });
        if (!active) return;
        const item = found.items.find((candidate): candidate is Instance => candidate.kind === "instance" && candidate.valueState === "present");
        if (item) setInventory(current => current?.context === context && current.repository === repository ? { ...current,
          platforms: configurationPlatforms(found.projects, current.platforms),
          items: [...new Map([...current.items, item].map(value => [value.bindingId, value])).values()] } : current);
        if (active) setInventory(current => current?.context === context && current.repository === repository ? { ...current, finding: false } : current);
      } catch {
        if (active) setInventory(current => current?.context === context && current.repository === repository ? { ...current, finding: false, findError: true } : current);
      }
    })().catch((error: unknown) => { if (active) setInventoryError(error); });
    return () => { active = false; token.active = false; };
  }, [repository, definitionId, organizationId, context, retry]);

  const currentInventory = inventory?.context === context && inventory.repository === repository ? inventory : null;
  const items = currentInventory?.items;
  const inventoryReady = !!items;
  const leftId = baselineId ?? items?.[0]?.bindingId ?? null;
  const leftProject = items?.find(item => item.bindingId === leftId)?.projectId
    ?? (loaded?.repository === repository && loaded.context === JSON.stringify([context, leftId, null]) ? loaded.result?.baseline?.projectId : undefined);
  const rightId = targetId ?? (leftProject ? items?.find(item => item.projectId !== leftProject)?.bindingId : null) ?? null;
  useEffect(() => {
    if (items?.length && (leftId !== (baselineId ?? null) || rightId !== (targetId ?? null))) onChange({ baseline: leftId, target: rightId }, "replace");
  }, [items, leftId, rightId, baselineId, targetId, onChange]);

  const pairContext = JSON.stringify([context, leftId, rightId]);
  useEffect(() => {
    let active = true;
    setLoaded(null);
    if (!inventoryReady || !leftId || !repository.getProjectConfigurations) return;
    repository.getProjectConfigurations(definitionId, { baselineBindingId: leftId, ...(rightId ? { targetBindingId: rightId } : {}) })
      .then(result => { if (active) setLoaded({ context: pairContext, repository, result }); })
      .catch((error: unknown) => { if (active) setLoaded({ context: pairContext, repository, error }); });
    return () => { active = false; };
  }, [repository, definitionId, inventoryReady, leftId, rightId, pairContext, retry]);

  const loadMore = () => {
    if (!currentInventory?.cursor || currentInventory.loading || !repository.getProjectConfigurations) return;
    const { cursor, seen } = currentInventory;
    const restarting = !!currentInventory.error;
    const token = generation.current;
    setInventory({ ...currentInventory, loading: true, error: undefined });
    repository.getProjectConfigurations(definitionId, { valueState: "present", ...(restarting ? {} : { cursor }) }).then(page => {
      if (!token.active) return;
      if (!restarting && page.nextCursor && seen.includes(page.nextCursor)) throw new Error("Repeated configuration cursor");
      setInventory(current => current?.context === context && current.repository === repository ? { ...current,
        platforms: configurationPlatforms(page.projects, current.platforms),
        items: [...new Map([...current.items, ...page.items.filter((item): item is Instance => item.kind === "instance" && item.valueState === "present")].map(item => [item.bindingId, item])).values()],
        cursor: page.nextCursor, seen: page.nextCursor ? [...(restarting ? [] : seen), page.nextCursor] : [], loading: false, findError: false } : current);
    }).catch((error: unknown) => {
      if (token.active) setInventory(current => current?.context === context && current.repository === repository ? { ...current, loading: false, error } : current);
    });
  };

  const current = loaded?.context === pairContext && loaded.repository === repository ? loaded : null;
  const result = current?.result;
  const left = result?.baseline;
  const right = result?.target;
  const complete = left?.rawValue !== undefined && right?.rawValue !== undefined;
  const difference = useMemo(() => {
    // ponytail: above 2,000 lines or 200 KB, use two full-text panes instead of
    // thousands of aligned DOM rows; a virtualized diff can extend this ceiling.
    const large = [left?.rawValue ?? "", right?.rawValue ?? ""].some(value => value.length > 200_000 || value.split("\n").length > 2_000);
    return { large, ...(large ? { rows: [] as PairLine[], bounded: false } : comparisonLines(left?.rawValue ?? "", right?.rawValue ?? "")) };
  }, [left?.rawValue, right?.rawValue]);
  const failure = inventoryError || current?.error;
  const reason = failure instanceof WiseEffApiError ? failure.details.reason : undefined;
  const unavailable = reason === "baseline-unavailable" || reason === "target-unavailable";
  const choices = [...new Map([...(items ?? []), ...[left, right].filter(item => item != null)].map(item => [item.bindingId, item])).values()];
  const platforms = configurationPlatforms(result?.projects, currentInventory?.platforms);
  const projects = [...new Map([...choices, ...[left, right].filter(item => item != null)].map(item => [item.projectId, {
    value: item.projectId, label: item.projectName, platformNames: platforms.get(item.projectId)
  }])).values()];
  const copy = async (item: Instance, label: string) => {
    if (item.rawValue === undefined) return;
    try {
      await navigator.clipboard.writeText(item.rawValue);
      setCopyStatus({ context: pairContext, message: `已复制${label}完整原值。`, error: false });
    } catch { setCopyStatus({ context: pairContext, message: "复制失败，请检查剪贴板权限后重试；选择仍保留。", error: true }); }
  };

  return <DesignProvider><section className="parameter-library-compare" aria-label="实例对比">
    {inventoryError ? <SectionError message={failure instanceof WiseEffApiError && failure.code === "FORBIDDEN" ? "没有权限读取当前项目配置。" : "项目配置列表读取失败，请重试。"} onRetry={() => setRetry(value => value + 1)} />
      : !items ? <SectionSkeleton label="正在读取可对比项目" /> : <>
      <div className="parameter-library-compare__selectors">
        {(["left", "right"] as const).map(side => {
          const isLeft = side === "left";
          const id = isLeft ? leftId : rightId;
          const detail = isLeft ? left : right;
          const item = detail ?? items.find(candidate => candidate.bindingId === id);
          const label = isLeft ? "基准实例" : "目标实例";
          const sideLabel = isLeft ? "左侧" : "右侧";
          const options = choices.filter(candidate => candidate.projectId === item?.projectId);
          const select = (bindingId: string) => onChange({ baseline: isLeft ? bindingId : leftId, target: isLeft ? rightId : bindingId });
          return <div className="parameter-library-compare__selection" key={side}>
            <div className="parameter-library-compare__side-heading"><h3>{label}</h3>
              {detail ? <div className="parameter-library-compare__actions"><Button {...actionStyle("outline", "sm")} htmlType="button" disabled={detail.rawValue === undefined} onClick={() => void copy(detail, label)} aria-label={`复制配置：${label}完整原值`}><Copy size={14} aria-hidden="true" />复制配置</Button>
                {onOpenProject ? <Button {...actionStyle("outline", "sm")} htmlType="button" onClick={() => onOpenProject(detail)} aria-label={`在项目中打开 ${label}`}><ExternalLink size={14} aria-hidden="true" />打开项目</Button> : null}</div> : null}
            </div>
            <ProjectSelectControl ariaLabel={`${sideLabel}项目`} placeholder={projects.length ? "选择项目" : "暂无已配置项目"} disabled={!projects.length}
              value={item?.projectId ?? ""} options={projects} onValueChange={value => select(choices.find(candidate => candidate.projectId === value)!.bindingId)} />
            {options.length > 1 ? <SelectControl ariaLabel={`${sideLabel}配置实例`} value={id ?? ""} options={options.map(option => ({ value: option.bindingId,
              label: `${option.configSetName} · ${option.fileName} · ${option.sourceLocation}` }))} onValueChange={select} /> : null}
            {!item ? <p className="parameter-library-compare__selection-hint">{projects.length === 1 ? currentInventory?.cursor ? "可继续加载更多项目，或选择当前项目中的其他实例。" : "只有一个已配置项目，可选择同一项目中的其他实例。" : "选择项目后显示配置原值。"}</p> : null}
          </div>;
        })}
      </div>
      {currentInventory?.finding ? <p role="status">正在查找其他已配置项目…</p> : currentInventory?.findError ? <p role="alert">自动查找项目失败，可继续加载更多项目或实例。</p> : null}
      {currentInventory?.cursor ? <div className="parameter-library-compare__message">
        {currentInventory.error ? <p role="alert">加载更多项目或实例失败，请重试；已显示的对比保留。</p> : null}
        <Button {...actionStyle("outline", "sm")} htmlType="button" disabled={currentInventory.loading} onClick={loadMore}>{currentInventory.loading ? "正在加载更多项目或实例…" : currentInventory.error ? "重新加载项目列表" : "加载更多项目或实例"}</Button>
      </div> : null}
      {unavailable ? <div className="parameter-library-compare__message" role="alert"><p>{reason === "baseline-unavailable" ? "基准实例已不可用，请明确重新选择。" : "目标实例已不可用，请重新选择目标。"}</p>
        <Button {...actionStyle("outline", "sm")} htmlType="button" onClick={() => { setInventory(null); onChange({ baseline: reason === "baseline-unavailable" ? null : leftId, target: null }); setRetry(value => value + 1); }}>重新选择</Button></div>
        : current?.error ? <SectionError message={failure instanceof WiseEffApiError && failure.code === "FORBIDDEN" ? "没有权限读取当前项目配置。" : "对比读取失败，请重试。"} onRetry={() => setRetry(value => value + 1)} />
          : !items.length && !leftId ? currentInventory?.loading ? <SectionSkeleton label="正在查找可对比项目" /> : <SectionEmpty message={currentInventory?.cursor ? "尚未加载到可对比项目。" : "当前没有可用于对比的项目配置。"} />
            : !result ? <SectionSkeleton label="正在读取两侧完整原值" /> : <>
      <div className="parameter-library-compare__status" role="status">
        <strong>{complete ? left.rawValue === right.rawValue ? "原文相同" : left.sourceFormat === "dts" && right.sourceFormat === "dts" && left.rawValue !== undefined && right.rawValue !== undefined && dtsValuesEquivalent(left.rawValue, right.rawValue) ? "取值相同 · 仅书写格式不同" : "配置值存在差异" : "请选择两侧项目进行对比"}</strong>
        {right?.comparison ? <span>{comparisonStatus(right.comparison.status)}{right.comparison.revisionChanged ? " · 固定修订不同" : ""}
          {right.comparison.delta !== undefined ? ` · 目标 − 基准：${right.comparison.delta} ${right.unit ?? ""}` : ""}</span> : null}
        {complete && !difference.large && left.rawValue !== right.rawValue ? <span className="parameter-library-compare__legend"><span>− {difference.rows.filter(row => row.left?.changed).length}</span><span>+ {difference.rows.filter(row => row.right?.changed).length}</span></span> : null}
      </div>
      {difference.bounded ? <p className="parameter-library-compare__message">差异较大，按整块替换显示；完整原值仍可复制。</p> : null}
      {difference.large ? <p className="parameter-library-compare__message">内容较长，以下并排显示完整原文，不逐行标色；可滚动阅读或复制完整原值。</p> : null}
      <div className="parameter-library-compare__code" role="region" aria-label="配置代码差异">
        {(["left", "right"] as const).map(side => {
          const detail = side === "left" ? left : right;
          const label = side === "left" ? "基准实例" : "目标实例";
          return <div key={side} className="parameter-library-compare__code-side" data-large={difference.large || undefined} role="textbox" aria-label={`${label}原值`} aria-readonly="true" aria-multiline="true" tabIndex={0}
            style={{ gridRow: `1 / span ${Math.max(1, difference.rows.length)}` }}>
            {detail?.rawValue === undefined || detail.rawValue === "" ? <div className="parameter-library-compare__code-empty">{!detail ? "选择项目以查看原值" : detail.rawValue === undefined ? "完整原值不可用" : detail.sourceFormat === "dts" && detail.valueKind === "boolean" ? "布尔属性存在，无值文本" : "空值"}</div>
              : difference.large ? <pre className="parameter-library-compare__full-source">{detail.rawValue}</pre> : difference.rows.map((row, index) => <div key={index} className="parameter-library-compare__line" data-kind={!row[side] ? "gap" : complete && row[side].changed ? side === "left" ? "remove" : "add" : "equal"}>
                <span className="parameter-library-compare__line-number" aria-hidden="true">{row[side]?.number ?? ""}</span>
                <span className="parameter-library-compare__marker" aria-hidden="true">{complete && row[side]?.changed ? side === "left" ? "−" : "+" : ""}</span>
                <code>{row[side]?.text ?? ""}</code>
              </div>)}
          </div>;
        })}
      </div>
      <p className="parameter-library-compare__footnote">读取于 {formatAbsolute(result.readAt)} · 对比当前平台配置原文，非设备运行状态。</p>
      {copyStatus?.context === pairContext ? <p role={copyStatus.error ? "alert" : "status"}>{copyStatus.message}</p> : null}
      </>}
    </>}
  </section></DesignProvider>;
}

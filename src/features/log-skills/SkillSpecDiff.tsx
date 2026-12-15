import { memo, useId, type ReactNode } from "react";
import { diffSkillSpecs, specJson } from "./diffSkillSpecs";
import type { SkillSpec } from "./types";
import "./skill-spec-diff.css";

type Diff = ReturnType<typeof diffSkillSpecs>;
type Group = { title: string; summary: string; content: ReactNode };

const labels: Record<string, string> = {
  name: "名称", lines: "样例行", fileName: "文件名", expectFields: "期望字段", expectSignals: "期望信号", exactSignals: "信号匹配方式",
  files: "文件匹配规则", description: "描述", procedure: "诊断流程", knowledgeEntryIds: "知识条目", modelOverride: "模型覆盖",
  protocolOverride: "协议覆盖", mode: "规则来源", stepBudget: "步骤预算", tokenBudget: "令牌预算",
  noHit: "未命中规则时", hitDefaults: "命中默认值", anyOf: "触发条件", stageId: "阶段", inference: "推断",
  severity: "严重程度", suggestedAction: "建议操作", analysis: "分析", id: "规则标识", rulesOrder: "规则顺序",
  defaultSourceSnapshotId: "默认源码快照", statementPatterns: "自定义日志语句模式", extractorOrder: "提取器顺序",
  pattern: "匹配表达式", multiline: "多行匹配", fields: "字段定义", endian: "字节序", width: "位宽",
  selectBy: "选择字段", cases: "映射分支", default: "默认寄存器"
};
const changeLabels = { added: "新增", changed: "修改", removed: "移除" };
const decodingLabels = { frames: "数据帧", registers: "寄存器", registerMaps: "寄存器映射" };

function display(field: string, value: unknown) {
  if (value === undefined) return "未配置";
  if (field === "mode") {
    if (value === "default") return "平台默认充电规则";
    if (value === "custom") return "自定义规则";
  }
  return typeof value === "string" && value.trim() ? value : specJson(value);
}

type Comparison = { title: string } & ({ fields: Diff["overview"]; settings?: boolean } | { lines: Diff["format"] });

function ComparisonTable(props: Comparison) {
  const fieldColumn = "fields" in props && (props.settings ? "设置" : "字段");
  return <div data-slot="table-container">
    <table data-slot="table" aria-label={`${props.title}变更对照`}>
      <thead><tr data-slot="table-row">
        {fieldColumn && <th data-slot="table-head" scope="col" className="skill-diff__field">{fieldColumn}</th>}
        <th data-slot="table-head" scope="col">变更前</th>
        <th data-slot="table-head" scope="col">变更后</th>
      </tr></thead>
      <tbody>
        {"fields" in props ? props.fields.map(({ field, before, after }) =>
          <tr data-slot="table-row" key={field}>
            <th data-slot="table-head" scope="row">{labels[field] ?? field}</th>
            <td data-slot="table-cell" data-change={before === undefined ? "missing" : "remove"}><pre>{display(field, before)}</pre></td>
            <td data-slot="table-cell" data-change={after === undefined ? "missing" : "add"}><pre>{display(field, after)}</pre></td>
          </tr>
        ) : props.lines.map(({ kind, value }, index) =>
          <tr data-slot="table-row" key={index}>
            <td data-slot="table-cell" data-change={kind === "remove" ? kind : undefined}><pre>{kind === "add" ? "" : `${kind === "remove" ? "−" : " "} ${value}`}</pre></td>
            <td data-slot="table-cell" data-change={kind === "add" ? kind : undefined}><pre>{kind === "remove" ? "" : `${kind === "add" ? "+" : " "} ${value}`}</pre></td>
          </tr>
        )}
      </tbody>
    </table>
  </div>;
}

function DefinitionChanges({ title, changes }: { title: string; changes: Diff["rules"] | Diff["decoding"] }) {
  return changes.map((change) => {
    const name = "type" in change ? `${decodingLabels[change.type]} ${change.id}` : change.id;
    return <section key={name}>
      <h4>{name} · <span data-kind={change.kind}>{changeLabels[change.kind]}</span></h4>
      <ComparisonTable title={`${title} ${name}`} fields={change.fields} />
    </section>;
  });
}

function fieldGroup(title: string, fields: Diff["overview"]): Group {
  return { title, summary: fields.length ? `${title} ${fields.length} 项` : "", content: <ComparisonTable title={title} fields={fields} /> };
}

function changeGroups(diff: Diff): Group[] {
  const testChanges = ([["added", "新增"], ["changed", "修改"], ["removed", "删除"]] as const)
    .map(([kind, label]) => {
      const count = diff.tests.filter((test) => test.kind === kind).length;
      return count ? `${label}解析测试 ${count}` : null;
    }).filter(Boolean).join(" · ");
  const ruleChanges = (["added", "changed", "removed"] as const)
    .map((kind) => diff.counts[kind] ? `${changeLabels[kind]} ${diff.counts[kind]}` : null).filter(Boolean).join(" / ");
  const signalSummary = [ruleChanges && `信号规则：${ruleChanges}`,
    diff.counts.signalSettings && `规则设置 ${diff.counts.signalSettings} 项`].filter(Boolean).join(" · ");

  return [
    fieldGroup("概览", diff.overview),
    fieldGroup("集成", diff.integration),
    fieldGroup("诊断流程", diff.procedure),
    fieldGroup("适用文件", diff.applicability),
    fieldGroup("知识", diff.knowledge),
    { title: "解析测试", summary: testChanges, content: <ul className="skill-test-changes">
      {diff.tests.map((test) => <li key={test.id} data-kind={test.kind}>
        {test.kind === "removed" ? "删除" : changeLabels[test.kind]} {test.name}
        {test.kind === "changed" ? `：${test.facets.map((facet) => labels[facet] ?? facet).join("、")}` : ""}
      </li>)}
    </ul> },
    { title: "基础格式", summary: diff.counts.format ? `基础格式 ${diff.counts.format} 行` : "",
      content: <ComparisonTable title="基础格式" lines={diff.format} /> },
    { title: "解析规则", summary: diff.counts.parsing ? `解析规则 ${diff.counts.parsing} 项` : "", content: <>
      {diff.parsingOrder.length > 0 && <ComparisonTable title="提取器顺序" fields={diff.parsingOrder} />}
      <DefinitionChanges title="解析规则" changes={diff.parsing} />
    </> },
    { title: "解码配置", summary: diff.counts.decoding ? `解码配置 ${diff.counts.decoding} 项` : "",
      content: <DefinitionChanges title="解码配置" changes={diff.decoding} /> },
    fieldGroup("源码", diff.source),
    { title: "信号规则", summary: signalSummary, content: <>
      <DefinitionChanges title="信号规则" changes={diff.rules} />
      {diff.signalSettings.length > 0 && <ComparisonTable title="规则设置" fields={diff.signalSettings} settings />}
    </> }
  ].filter((group) => group.summary);
}

export const SkillSpecDiff = memo(function SkillSpecDiff({ before, after }: { before: SkillSpec; after: SkillSpec }) {
  const prefix = useId();
  const groups = changeGroups(diffSkillSpecs(before, after));
  return <div className="skill-diff" aria-label="变更摘要">
    <p>{groups.map((group) => group.summary).join(" · ") || "两个版本内容相同"}</p>
    {groups.length > 1 && <nav className="skill-diff__nav" aria-label="跳转到变更分组">
      {groups.map(({ title }) => <a key={title} href={`#${prefix}-${title}`} onClick={(event) => {
        event.preventDefault();
        const heading = document.getElementById(`${prefix}-${title}`);
        heading?.focus({ preventScroll: true });
        heading?.scrollIntoView?.({ block: "start" });
      }}>{title}</a>)}
    </nav>}
    {groups.map(({ title, content }) => <section key={title} aria-label={`${title}差异`}>
      <h3 id={`${prefix}-${title}`} tabIndex={-1}>{title}</h3>
      {content}
    </section>)}
  </div>;
});

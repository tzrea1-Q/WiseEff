import { useState } from "react";
import { Button, Radio } from "antd";
import { DesignProvider } from "@/components/design-system/DesignProvider";
import { actionStyle } from "@/components/design-system/actionStyle";
import { stableJson } from "@/domain/parameter-topology/specLifecycleGuard";
import type { CatalogDefinitionResponse } from "@/infrastructure/http/parameterCatalogDtos";
import { definitionSchemaDraftOf, definitionSchemaOf } from "./definitionSchema";
import type { PublicationDraft, PublicationValueSchema } from "./publicationState";

export type ReviewDefinition = Pick<CatalogDefinitionResponse["item"], "id" | "subject" | "propertyKey" | "lifecycle" | "currentRevision">;
export type ContentDraft = Pick<PublicationDraft,
  "displayName" | "documentation" | "description" | "unit" | "examples" | "dtsExamples" | "supportsDtsHotReload"
> & { schema: ReturnType<typeof definitionSchemaDraftOf> };

export function contentDraftOf(definition: ReviewDefinition): ContentDraft {
  const revision = definition.currentRevision;
  return {
    displayName: revision.displayName,
    documentation: revision.documentation ?? "",
    description: revision.description ?? "",
    unit: revision.unit?.symbol ?? "",
    examples: revision.examples?.length ? JSON.stringify(revision.examples) : "",
    dtsExamples: revision.dtsExamples,
    supportsDtsHotReload: revision.supportsDtsHotReload === true,
    schema: definitionSchemaDraftOf(revision.valueShape.schema as PublicationValueSchema),
  };
}

const labels = {
  displayName: "显示名", description: "简述", unit: "单位", documentation: "说明", schema: "取值类型与约束",
  examples: "示例", dtsExamples: "DTS 示例", subjectId: "主体", propertyKey: "属性键", lifecycle: "弃用状态与后继定义",
  supportsDtsHotReload: "支持 DTS 热重载",
};
type Field = keyof typeof labels;
export type ReviewDraft = ContentDraft & {
  subjectId: string; propertyKey: string; lifecycle: { deprecated: boolean; successor: string };
};
const fields = Object.keys(labels) as Field[];
export const reviewDraftOf = (item: ReviewDefinition): ReviewDraft => ({
  ...contentDraftOf(item), subjectId: item.subject.id, propertyKey: item.propertyKey,
  lifecycle: { deprecated: item.lifecycle === "deprecated", successor: item.currentRevision.successorDefinitionId ?? "" },
});

function display(value: unknown): string {
  if (value == null || value === "" || (Array.isArray(value) && !value.length)) return "（未设置）";
  if (typeof value === "string") return value;
  if (typeof value === "boolean") return value ? "是" : "否";
  if (Array.isArray(value) && value.every(item => typeof item === "string")) return value.join("\n");
  if (typeof value === "object" && "deprecated" in value && "successor" in value) {
    return value.deprecated ? `已弃用，后继定义 ${value.successor || "（未设置）"}` : "现行";
  }
  return JSON.stringify(value, null, 2);
}

/** Merge only explicit local changes onto the revision the user has just read. */
export function DefinitionRevisionReview({ original, latest, draft, writable, onConfirm, onReload }: {
  original: ReviewDefinition; latest: ReviewDefinition; draft: ReviewDraft; writable: boolean;
  onConfirm: (merged: ReviewDraft) => void;
  onReload: () => void;
}) {
  const [choices, setChoices] = useState<Partial<Record<Field, "local" | "latest">>>({});
  const base = reviewDraftOf(original);
  const incoming = reviewDraftOf(latest);
  const merged = { ...draft };
  function adopt<K extends Field>(key: K) { merged[key] = incoming[key]; }
  const changes = fields.flatMap(key => {
    const from = key === "schema" ? original.currentRevision.valueShape.schema : base[key];
    const to = key === "schema" ? latest.currentRevision.valueShape.schema : incoming[key];
    if (stableJson(from) === stableJson(to)) return [];
    const modified = stableJson(draft[key]) !== stableJson(base[key]);
    let local: unknown = draft[key];
    if (key === "schema" && modified) {
      try { local = definitionSchemaOf(draft.schema); } catch { /* Keep an unfinished schema draft readable. */ }
    }
    // Equal form values keep any additional constraints carried by the published schema.
    const conflict = modified && stableJson(draft[key]) !== stableJson(incoming[key]) && stableJson(local) !== stableJson(to);
    if (!conflict || choices[key] === "latest") adopt(key);
    return [{ key, local, latest: to, conflict }];
  });
  const unresolved = changes.some(({ key, conflict }) => conflict && !choices[key]);
  return <DesignProvider><section className="definition-editor__phase-panel" aria-label="核对最新修订">
    <h3 className="definition-editor__card-title">核对最新修订 #{latest.currentRevision.revisionNumber}</h3>
    <p role="status">{original.currentRevision.id === latest.currentRevision.id
      ? "这条参数的修订没有变化，当前输入已保留。"
      : "未编辑的字段将采用最新值。双方修改了同一字段时，请选择要保存的值。"}</p>
    {changes.map(({ key, local, latest: value, conflict }) => <fieldset className="definition-editor__projects" key={key}>
      <legend>{labels[key]}</legend>
      <dl className="parameter-catalog__dl">
        {conflict && <><dt>我的输入</dt><dd className="definition-editor__review-value">{display(local)}</dd></>}
        <dt>最新值</dt><dd className="definition-editor__review-value">{display(value)}</dd>
      </dl>
      {conflict && <Radio.Group name={`revision-review-${key}`} aria-label={labels[key]}
        value={choices[key]} onChange={event => setChoices({ ...choices, [key]: event.target.value })}>
        <Radio value="local">使用我的输入</Radio>
        <Radio value="latest">使用最新值</Radio>
      </Radio.Group>}
    </fieldset>)}
    {writable ? <Button {...actionStyle("primary")} htmlType="button" disabled={unresolved}
      onClick={() => onConfirm(merged)}>确认并继续编辑</Button>
      : <><p role="status">当前修订暂不可编辑，草稿已保留。</p>
        <Button {...actionStyle("outline")} htmlType="button" onClick={onReload}>重新加载最新修订</Button></>}
  </section></DesignProvider>;
}

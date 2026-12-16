import { memo, type ReactNode } from "react";
import { CATALOG_READ_PAGE_PATH } from "@/application/parameter-catalog/urlAnchor";
import { DefinitionExamples } from "@/components/parameter-topology/DefinitionExamples";
import { DefinitionDocumentation } from "@/components/parameters/DefinitionDocumentation";
import { withOrganizationScope } from "@/infrastructure/http/organizationScope";
import type { CatalogDefinitionResponse, CatalogSubjectResponse } from "@/infrastructure/http/parameterCatalogDtos";
import { catalogLifecycleLabel, catalogRegistrationLabel, catalogValueShapeLabel } from "./catalogPresentation";
import { catalogSelectDefinitionHint } from "./copy";

type DefinitionItem = CatalogDefinitionResponse["item"];

const constraintLabels: Record<string, string> = {
  minimum: "最小值",
  maximum: "最大值",
  exclusiveMinimum: "大于",
  exclusiveMaximum: "小于",
  multipleOf: "倍数",
  enum: "可选值",
  minLength: "最短长度",
  maxLength: "最长长度",
  pattern: "格式",
  minItems: "最少项目",
  maxItems: "最多项目"
};

export const CatalogLibraryDefinition = memo(function CatalogLibraryDefinition({
  reading,
  organizationId
}: {
  reading: DefinitionItem;
  organizationId?: string;
}) {
  const revision = reading.currentRevision;
  const constraints = Object.entries(revision.valueShape.schema ?? {}).filter(([key]) => Object.hasOwn(constraintLabels, key));

  return (
    <>
      <div className="parameter-library-detail__definition">
        <div className="parameter-library-detail__reading">
          <section className="parameter-library-detail__section">
            <h2>定义说明</h2>
            {reading.recommendedDefinition ? (
              <p>此定义已弃用。推荐使用 <a
                href={withOrganizationScope(`${CATALOG_READ_PAGE_PATH}?${new URLSearchParams({ definitionId: reading.recommendedDefinition.id })}`, organizationId)}>
                {reading.recommendedDefinition.displayName}</a>。</p>
            ) : null}
            <DefinitionDocumentation
              documentation={revision.documentation}
              empty={<p className="parameter-catalog__muted">该定义暂未提供说明。</p>}
            />
          </section>
          <section className="parameter-library-detail__section">
            <h2>{revision.dtsExamples?.length ? "DTS 示例" : "示例"}</h2>
            <p className="parameter-catalog__muted">仅用于理解定义，并非默认配置或推荐值。</p>
            {revision.dtsExamples?.length || revision.examples?.length
              ? <DefinitionExamples {...revision} showLabel={false} />
              : <p className="parameter-library-detail__empty">该定义暂未提供示例。</p>}
          </section>
        </div>
        <section className="parameter-library-detail__facts">
          <h2>类型与约束</h2>
          <dl className="parameter-catalog__dl">
            <dt>类型</dt><dd>{catalogValueShapeLabel(revision.valueShape.schema as { type?: unknown })}</dd>
            <dt>单位</dt><dd>{revision.unit?.symbol ?? "未说明"}</dd>
            <dt>支持 DTS 热重载</dt><dd>{revision.supportsDtsHotReload ? "是" : "否"}</dd>
            <dt>约束</dt>
            <dd>{constraints.length ? (
              <ul>{constraints.map(([key, value]) => <li key={key}>{constraintLabels[key]}：{JSON.stringify(value)}</li>)}</ul>
            ) : "未说明"}</dd>
          </dl>
        </section>
      </div>
      <details className="parameter-library-detail__technical">
        <summary>技术身份与完整 schema</summary>
        <dl className="parameter-catalog__dl">
          <dt>定义编号</dt><dd>{reading.id}</dd>
          <dt>主体编号</dt><dd>{reading.subject.id}</dd>
          <dt>当前修订</dt><dd>#{revision.revisionNumber} · {revision.id}</dd>
          <dt>发布</dt><dd>{revision.publishedInCatalogReleaseId}</dd>
          <dt>Schema</dt><dd><pre className="parameter-library-code">{JSON.stringify(revision.valueShape, null, 2)}</pre></dd>
        </dl>
      </details>
    </>
  );
});

export function CatalogDetailBody({
  definition,
  subject,
  children
}: {
  definition: DefinitionItem | null;
  subject: CatalogSubjectResponse["item"] | null;
  children: ReactNode;
}) {
  if (!definition) {
    return <p className="parameter-catalog__muted">{catalogSelectDefinitionHint}</p>;
  }

  const registration = definition.registration;
  const placement = registration.status === "unregistered" ? null : registration.placement;
  const revision = definition.currentRevision;
  const schema = revision.valueShape.schema as { type?: unknown } | undefined;

  return (
    <div className="parameter-catalog__identity">
      <p className="parameter-catalog__subject-name">{definition.propertyKey}</p>
      <span
        className="parameter-catalog__badge"
        data-tone={definition.lifecycle === "active" ? undefined : "retired"}
      >
        {catalogLifecycleLabel(definition.lifecycle)}
      </span>
      <dl className="parameter-catalog__dl">
        <dt>主体</dt>
        <dd>{definition.subject.canonicalName}</dd>
        <dt>主体编号</dt>
        <dd>{definition.subject.id}</dd>
        <dt>定义编号</dt>
        <dd>{definition.id}</dd>
        <dt>显示名</dt>
        <dd>{revision.displayName || "未设置"}</dd>
        <dt>当前修订</dt>
        <dd>{`修订 #${revision.revisionNumber}`}</dd>
        <dt>纳入发布</dt>
        <dd>{revision.publishedInCatalogReleaseId}</dd>
        <dt>取值形状</dt>
        <dd>{catalogValueShapeLabel(schema)}</dd>
        <dt>单位</dt>
        <dd>{revision.unit?.symbol ?? "未设置"}</dd>
        <dt>支持 DTS 热重载</dt><dd>{revision.supportsDtsHotReload ? "是" : "否"}</dd>
        <dt>说明</dt>
        <dd><DefinitionDocumentation documentation={revision.documentation} empty="无" /></dd>
        {revision.dtsExamples?.length || revision.examples?.length ? <>
          <dt>{revision.dtsExamples?.length ? "DTS 示例" : "示例"}</dt>
          <dd><DefinitionExamples {...revision} showLabel={false} /></dd>
        </> : null}
        <dt>使用</dt>
        <dd>
          {definition.usageSummary.policyCount === null
            ? "策略使用量暂不可用"
            : `策略 ${definition.usageSummary.policyCount}`} · 项目 {definition.usageSummary.projectCount} · 当前值{" "}
          {definition.usageSummary.currentValueCount}
        </dd>
        <dt>登记</dt>
        <dd>
          {catalogRegistrationLabel(registration.status)}
          {registration.status !== "unregistered" && registration.id ? ` · ${registration.id}` : ""}
        </dd>
        <dt>放置</dt>
        <dd>{registration.status === "unregistered" ? "未建立" : placement && !placement.moduleId ? "unset（未分配）" : placement?.displayName ?? "未建立"}</dd>
        {subject?.aliases?.length ? (
          <>
            <dt>别名</dt>
            <dd>{subject.aliases.join("、")}</dd>
          </>
        ) : null}
      </dl>
      {children}
    </div>
  );
}

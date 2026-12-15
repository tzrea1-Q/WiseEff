import { useState } from "react";
import { Button } from "antd";
import { catalogSupportedDefinitionContentSchema } from "@wiseeff/dto-schemas";
import type { ParameterCatalogGovernanceRepository } from "@/application/ports/ParameterCatalogGovernanceRepository";
import { SelectControl } from "@/components/common/SelectControl";
import { DesignProvider } from "@/components/design-system/DesignProvider";
import { actionStyle } from "@/components/design-system/actionStyle";
import { definitionSchemaDraftOf } from "./definitionSchema";
import { emptyPublicationDraft, exampleValueType, type PublicationDraft } from "./publicationState";

type Saved = { id: string; draft: PublicationDraft };

export function DefinitionDraftPicker({ governance, organizationId, currentPersonId, initialSubjectId,
  catalogReleaseId, onRestore }: {
  governance: ParameterCatalogGovernanceRepository;
  organizationId: string;
  currentPersonId: string;
  initialSubjectId: string;
  catalogReleaseId: string;
  onRestore: (saved: Saved) => void;
}) {
  const [items, setItems] = useState<Saved[]>();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const load = async () => {
    setBusy(true);
    setFailed(false);
    try {
      const page = await governance.listProposals({ limit: 50 });
      const saved: Saved[] = [];
      for (const item of page.items) {
        const { kind, subjectId, propertyKey, content, reason } = item.requestedChange;
        if (item.organizationId !== organizationId || item.submittedByPersonId !== currentPersonId ||
            item.base.catalogReleaseId !== catalogReleaseId || item.status !== "draft" || kind !== "create-definition" ||
            typeof subjectId !== "string" || !subjectId || (initialSubjectId && initialSubjectId !== subjectId) ||
            typeof propertyKey !== "string" || !propertyKey) continue;
        const parsed = catalogSupportedDefinitionContentSchema.safeParse(content);
        if (!parsed.success) continue;
        const data = parsed.data;
        const schema = definitionSchemaDraftOf(data.valueSchema);
        saved.push({ id: item.id, draft: {
          ...emptyPublicationDraft(), subjectId, propertyKey, schema, valueType: exampleValueType(schema),
          displayName: data.displayName, documentation: data.documentation, description: data.description ?? "",
          unit: data.unit ?? "", examples: data.examples?.length ? JSON.stringify(data.examples) : "",
          dtsExamples: data.dtsExamples ?? undefined, supportsDtsHotReload: data.supportsDtsHotReload,
          reason: typeof reason === "string" ? reason : "",
        } });
      }
      setItems(saved);
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };
  return <DesignProvider><div>
    {items?.length ? <SelectControl ariaLabel="恢复新增定义草稿" searchInPopup value="" placeholder="选择要恢复的草稿"
      options={items.map(({ id, draft }, index) => ({ value: id,
        label: `${index + 1}. ${draft.displayName} · ${draft.propertyKey} · ${draft.subjectId}` }))}
      onValueChange={id => { const saved = items.find(item => item.id === id); if (saved) onRestore(saved); }} />
      : <Button {...actionStyle("ghost", "sm")} htmlType="button" loading={busy} onClick={() => void load()}>恢复草稿</Button>}
    {failed ? <p role="alert">草稿读取失败，请重试。</p> :
      items && !items.length && <p role="status">最近 50 条组织修订中没有符合当前主体和目录版本的个人新增草稿。</p>}
  </div></DesignProvider>;
}

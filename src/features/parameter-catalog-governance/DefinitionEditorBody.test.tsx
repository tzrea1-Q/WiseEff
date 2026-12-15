import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { selectControlOption } from "@/test/selectControlOption";
import type { PropsWithChildren } from "react";
import { ModalDialog } from "@/components/common/ModalDialog";

import { createMockCatalogPorts } from "@/application/parameter-catalog/mockAdapter";
import {
  CATALOG_RELEASE_ID,
  activeDefinition,
  catalogPublicationJob,
  readyCatalogDocument,
  registeredSubject,
  retiredSubject,
  unregisteredSubject
} from "@/application/parameter-catalog/fixtures";
import { catalogStateFromFailure, deriveCatalogDomainState } from "@/application/parameter-catalog/states";
import { WiseEffApiError } from "@/infrastructure/http/apiClient";

import { DefinitionEditorBody } from "./DefinitionEditorBody";
import { listDefinitionPublications, storeDefinitionPublication, updateDefinitionPublicationJob } from "./definitionPublicationRecovery";
import { reviewDraftOf } from "./DefinitionRevisionReview";
import { publicationCopy } from "./publicationState";
import { createMockKnowledgeRepository } from "@/infrastructure/mock/mockKnowledgeRepository";

const ready = deriveCatalogDomainState({ document: readyCatalogDocument });

function submitStoredRevision(user: string, org: string, job = catalogPublicationJob) {
  storeDefinitionPublication(user, org, {
    definitionId: activeDefinition.id, catalogReleaseId: CATALOG_RELEASE_ID, job, original: activeDefinition,
    draft: { ...reviewDraftOf(activeDefinition), displayName: "我的名称", unit: "" }, reason: "调整名称并清空单位",
  });
}

function EditorDialog({ children }: PropsWithChildren) {
  return <ModalDialog open className="confirm-dialog" onDismiss={() => undefined}>
    {({ titleId }) => <><h2 id={titleId}>编辑定义</h2>{children}</>}
  </ModalDialog>;
}

/**
 * Issue #847 decisions 12-17: identity correction publishes a replacement
 * identity and migrates an explicitly selected, authorized project manifest
 * through preview -> confirm -> execute -> continue.
 */
describe("DefinitionEditorBody", () => {
  it("keeps the controlled editor labelled and supports keyboard toggling without losing typed values", async () => {
    const user = userEvent.setup();
    renderDialog();
    expect(screen.getByRole("textbox", { name: "属性键" })).toBeRequired();
    const reason = screen.getByRole("textbox", { name: "修改原因" });
    expect(reason).toBeRequired();
    await user.type(reason, "核对热重载");
    const toggle = screen.getByRole("checkbox", { name: "支持 DTS 热重载" });
    const checked = (toggle as HTMLInputElement).checked;
    toggle.focus();
    await user.keyboard("[Space]");
    expect((toggle as HTMLInputElement).checked).toBe(!checked);
    expect(reason).toHaveValue("核对热重载");
    expect(screen.getByRole("button", { name: "保存内容修订" })).toHaveAttribute("type", "button");
  });

  it("links an existing governable draft without adding it to published related knowledge", async () => {
    const repository = createMockKnowledgeRepository({ userId: "k1333-owner", canManage: false });
    const entry = await repository.createMarkdown({ title: "待关联知识", tags: [], contentMarkdown: "说明" });
    const add = vi.spyOn(repository, "addDefinitionReference").mockRejectedValueOnce(new Error("network"));
    renderDialog({
      load: async (id) => (await repository.relatedToDefinition(id)).items,
      onOpenEntry: vi.fn(),
      link: {
        search: async (q) => (await repository.list({ governable: true, q })).items.map((e) => ({ entryId: e.id, title: e.title })),
        add: async (entryId, definitionId) => { await repository.addDefinitionReference(entryId, definitionId); }
      }
    });
    const user = userEvent.setup();
    await user.click(screen.getByText("相关知识", { selector: "summary" }));
    await user.click(screen.getByRole("button", { name: "关联已有知识" }));
    const picker = await screen.findByRole("dialog", { name: "关联已有知识" });
    await user.click(await within(picker).findByRole("button", { name: "待关联知识" }));
    expect(await within(picker).findByRole("alert")).toHaveTextContent("关联失败");
    await user.click(within(picker).getByRole("button", { name: "待关联知识" }));
    await waitFor(() => expect(add).toHaveBeenCalledWith(entry.id, activeDefinition.id));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "关联已有知识" })).not.toBeInTheDocument());
    expect(screen.getByText("暂无引用该定义的已发布知识条目。")).toBeVisible();
    await repository.publish(entry.id);
    await user.click(screen.getByRole("button", { name: "关联已有知识" }));
    const reopened = await screen.findByRole("dialog", { name: "关联已有知识" });
    await user.type(within(reopened).getByRole("searchbox", { name: "搜索已有知识" }), "没有匹配");
    await user.click(within(reopened).getByRole("button", { name: "搜索" }));
    expect(await within(reopened).findByText("没有可关联的知识条目，请调整搜索条件。")).toBeVisible();
    await user.clear(within(reopened).getByRole("searchbox", { name: "搜索已有知识" }));
    await user.click(within(reopened).getByRole("button", { name: "搜索" }));
    await user.click(await within(reopened).findByRole("button", { name: "待关联知识" }));
    expect(await screen.findByRole("button", { name: /待关联知识/ })).toBeVisible();
    expect(screen.queryByRole("dialog", { name: "关联已有知识" })).not.toBeInTheDocument();
  });

  it("keeps the existing related list read-only when linking is not permitted", async () => {
    renderDialog({ load: async () => [], onOpenEntry: vi.fn() });
    await userEvent.click(screen.getByText("相关知识", { selector: "summary" }));
    expect(screen.queryByRole("button", { name: "关联已有知识" })).not.toBeInTheDocument();
  });

  it("lets a platform administrator preview identity correction without selecting an unrelated project", async () => {
    const user = userEvent.setup();
    const { preview } = renderDialog(undefined, undefined, { actor: "platform-admin", projects: [] });
    await user.type(screen.getByLabelText("属性键"), "-corrected");
    await user.type(screen.getByLabelText("修改原因"), "纠正尚未使用的定义身份");
    await user.click(screen.getByRole("button", { name: "预演影响" }));
    await waitFor(() => expect(preview).toHaveBeenCalledWith(expect.objectContaining({ projectIds: [] }), expect.anything()));
  });

  it("labels the zero-project preview as a global reference check and confirms correction without a migration table", async () => {
    const user = userEvent.setup();
    const { preview } = renderDialog(undefined, undefined, { actor: "platform-admin", projects: [] });
    const response = await preview.getMockImplementation()!({} as never, {} as never);
    preview.mockResolvedValue({ item: { ...response.item, projects: [], blockers: [], impact: {
      ...response.item.impact, selectedProjectCount: 0, compatibleProjectCount: 0, blockedProjectCount: 0,
      oldDefinitionCurrentReferenceCount: 0
    } } });
    await user.type(screen.getByLabelText("属性键"), "-corrected");
    await user.type(screen.getByLabelText("修改原因"), "纠正尚未使用的定义身份");
    await user.click(screen.getByRole("button", { name: "预演影响" }));
    expect(await screen.findByText("全平台当前引用")).toBeVisible();
    expect(screen.queryByRole("table", { name: "项目迁移预览" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "确认并执行纠错" }));
    expect(screen.getByRole("dialog", { name: "确认执行身份纠错" })).toHaveTextContent("无需迁移项目");
  });

  it("offers independent retirement only with a fresh authoritative zero-reference result", async () => {
    const user = userEvent.setup(), retire = vi.fn();
    const { catalog, preview, execute } = renderDialog(undefined, undefined, { actor: "platform-admin", projects: [], onRetireDefinition: retire });
    const frozen = (await preview.getMockImplementation()!({} as never, {} as never)).item;
    preview.mockResolvedValue({ item: { ...frozen, impact: { ...frozen.impact, selectedProjectCount: 0 } } });
    const completed = { ...(await execute.getMockImplementation()!({} as never, {} as never)).item, status: "completed" as const,
      projects: [], retirementEvidence: { scope: "platform" as const, authoritative: true as const, remainingCurrentReferenceCount: 0 } };
    execute.mockResolvedValue({ item: completed });
    vi.spyOn(catalog, "getDefinitionReplacement").mockResolvedValue({ item: { ...completed,
      retirementEvidence: { ...completed.retirementEvidence, remainingCurrentReferenceCount: 1 } } });
    await user.type(screen.getByLabelText("属性键"), "-corrected");
    await user.type(screen.getByLabelText("修改原因"), "纠正未使用身份");
    await user.click(screen.getByRole("button", { name: "预演影响" }));
    await user.click(await screen.findByRole("button", { name: "确认并执行纠错" }));
    await user.click(within(screen.getByRole("dialog", { name: "确认执行身份纠错" })).getByRole("button", { name: "确认执行" }));
    await user.click(await screen.findByRole("button", { name: "单独退役旧定义" }));
    expect(retire).not.toHaveBeenCalled();
    expect(await screen.findByRole("alert")).toHaveTextContent("旧定义已有当前项目引用");
    expect(screen.queryByRole("button", { name: "单独退役旧定义" })).not.toBeInTheDocument();
  });

  it("preserves a colliding identity and links to the existing Definition", async () => {
    const user = userEvent.setup();
    const { preview } = renderDialog(undefined, undefined, { actor: "platform-admin", projects: [] });
    preview.mockRejectedValue(new WiseEffApiError("CONFLICT", "Identity exists", { reason: "candidate-stale",
      replacement: "target-identity-conflict", existingDefinitionId: "pdef_existing", subjectId: "csub_existing" }, "req-collision"));
    const key = screen.getByLabelText("属性键");
    await user.clear(key); await user.type(key, "occupied_key");
    await user.type(screen.getByLabelText("修改原因"), "纠正身份");
    await user.click(screen.getByRole("button", { name: "预演影响" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("目标身份已存在");
    expect(key).toHaveValue("occupied_key");
    expect(screen.getByRole("link", { name: "查看已有定义" })).toHaveAttribute("href", "?subjectId=csub_existing&definitionId=pdef_existing");
  });

  it("reads and explicitly clears the brief description independently from documentation", async () => {
    const ports = createMockCatalogPorts({ scenario: "ready" });
    const preview = vi.spyOn(ports.catalog, "createPublicationCandidate");
    render(<DefinitionEditorBody authoringAllowed publishingAllowed history={null} actor="org-admin"
      sessionPermissions={["catalog:author", "catalog:publish"]} domainState={ready} catalog={ports.catalog}
      catalogReleaseId={CATALOG_RELEASE_ID} definition={{ ...activeDefinition, currentRevision: {
        ...activeDefinition.currentRevision, description: "输入电流", documentation: "详细说明"
      } }} subjects={[registeredSubject]} />);
    expect(screen.getByLabelText("简述")).toHaveValue("输入电流");
    await userEvent.clear(screen.getByLabelText("简述"));
    fireEvent.change(screen.getByLabelText("修改原因"), { target: { value: "移除简述" } });
    await userEvent.click(screen.getByRole("button", { name: "保存内容修订" }));
    expect(preview.mock.calls[0]?.[0].changeSet?.[0]).toMatchObject({
      class: "documentation", content: { description: null, documentation: "详细说明" }
    });
  });

  it("shows published examples and lets the operator clear unit and examples together", async () => {
    const user = userEvent.setup();
    const ports = createMockCatalogPorts({ scenario: "ready" });
    const preview = vi.spyOn(ports.catalog, "createPublicationCandidate");
    render(<DefinitionEditorBody authoringAllowed publishingAllowed history={<div />} actor="org-admin"
      sessionPermissions={["catalog:author", "catalog:publish"]} domainState={ready} catalog={ports.catalog}
      catalogReleaseId={CATALOG_RELEASE_ID} definition={{ ...activeDefinition, currentRevision: {
        ...activeDefinition.currentRevision, unit: { kind: "symbol", symbol: "mA" }, examples: [100, 200]
      } }} subjects={[registeredSubject]} />);
    expect(screen.getByLabelText(publicationCopy.examples)).toHaveValue("[100,200]");
    await user.clear(screen.getByLabelText("单位"));
    await user.clear(screen.getByLabelText(publicationCopy.examples));
    expect(screen.getByText(/本次将移除：单位、示例/)).toBeVisible();
    await user.type(screen.getByLabelText("修改原因"), "清除错误的单位与示例");
    await user.click(screen.getByRole("button", { name: "保存内容修订" }));
    await waitFor(() => expect(preview).toHaveBeenCalledWith({ changeSet: [expect.objectContaining({
      content: expect.objectContaining({ unit: null, examples: null })
    })] }, expect.anything()));
  });

  it("keeps the published schema and clears DTS source through a documentation revision", async () => {
    const user = userEvent.setup();
    const ports = createMockCatalogPorts({ scenario: "ready" });
    const preview = vi.spyOn(ports.catalog, "createPublicationCandidate");
    const schema = { type: "array", items: { type: "array", items: { type: "integer", minimum: 0 } }, maxItems: 2 };
    const source = `${activeDefinition.propertyKey} = <0x1>,\n\t<0x2>; /* Example */`;
    render(<DefinitionEditorBody authoringAllowed publishingAllowed history={null} actor="org-admin"
      sessionPermissions={["catalog:author", "catalog:publish"]} domainState={ready} catalog={ports.catalog}
      catalogReleaseId={CATALOG_RELEASE_ID} definition={{ ...activeDefinition, currentRevision: {
        ...activeDefinition.currentRevision, valueShape: { kind: "json-schema", schema }, dtsExamples: [source],
      } }} subjects={[registeredSubject]} />);
    const textarea = screen.getByLabelText("DTS 原文示例 1");
    expect(textarea).toHaveValue(source);
    expect(textarea).toHaveAttribute("spellcheck", "false");
    fireEvent.change(textarea, { target: { value: "wrong = <0x2>;" } });
    expect(textarea).toHaveAccessibleDescription(/属性名必须/);
    await user.click(screen.getByRole("button", { name: "移除第 1 个 DTS 示例" }));
    expect(screen.getByText(/本次将移除：DTS 示例/)).toBeVisible();
    await user.type(screen.getByLabelText("修改原因"), "移除过期示例");
    await user.click(screen.getByRole("button", { name: "保存内容修订" }));
    expect(preview).toHaveBeenCalledWith(expect.objectContaining({ changeSet: [expect.objectContaining({
      class: "documentation", content: expect.objectContaining({ dtsExamples: null, valueSchema: schema }),
    })] }), expect.anything());
  });

  it("revises a grouped GPIO to exactly three mixed array elements", async () => {
    const user = userEvent.setup();
    const { catalog } = createMockCatalogPorts({ scenario: "ready" });
    const preview = vi.spyOn(catalog, "createPublicationCandidate");
    const source = `${activeDefinition.propertyKey} = <&gpio28 5 0>;`;
    const schema = { type: "array", items: { type: "array", minItems: 3, maxItems: 3, items: { description: "mixed" } } };
    render(<DefinitionEditorBody authoringAllowed publishingAllowed history={null} actor="org-admin"
      sessionPermissions={["catalog:author", "catalog:publish"]} domainState={ready} catalog={catalog}
      catalogReleaseId={CATALOG_RELEASE_ID} definition={{ ...activeDefinition, currentRevision: {
        ...activeDefinition.currentRevision, valueShape: { kind: "json-schema", schema },
        examples: [[["&gpio28", 5, 0]]], dtsExamples: [source],
      } }} subjects={[registeredSubject]} />);

    expect(screen.getByLabelText("取值形状")).toHaveAttribute("data-value", "array");
    expect(screen.getByLabelText("数组元素类型")).toHaveAttribute("data-value", "array");
    expect(screen.getByLabelText("第 2 层最少项数")).toHaveValue("3");
    expect(screen.getByLabelText("第 2 层最多项数")).toHaveValue("3");
    await selectControlOption(screen.getByLabelText("数组元素类型"), "mixed");
    expect(screen.queryByLabelText("第 2 层最少项数")).not.toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("请填写元素类型说明");
    await user.type(screen.getByLabelText("元素类型说明"), "GPIO 控制器引用、引脚编号或标志");
    await user.type(screen.getByLabelText("最少项数"), "4");
    await user.type(screen.getByLabelText("最多项数"), "3");
    await user.type(screen.getByLabelText("修改原因"), "采用三项 GPIO 定义");
    const save = screen.getByRole("button", { name: "保存内容修订" });
    expect(save).toBeDisabled();
    expect(screen.getByRole("alert")).toHaveTextContent("最少项数不能大于最多项数");
    await user.clear(screen.getByLabelText("最少项数"));
    await user.type(screen.getByLabelText("最少项数"), "3");
    await user.click(save);
    expect(screen.getByRole("alert")).toHaveTextContent("请更新或清空现有示例");
    expect(preview).not.toHaveBeenCalled();

    await user.clear(screen.getByLabelText(publicationCopy.examples));
    fireEvent.change(screen.getByLabelText(publicationCopy.examples), { target: { value: source } });
    await user.click(save);
    expect(preview).toHaveBeenCalledWith({ changeSet: [expect.objectContaining({
      op: "revise-definition",
      definitionId: activeDefinition.id,
      class: "semantic",
      content: expect.objectContaining({
        valueSchema: {
          type: "array", minItems: 3, maxItems: 3, items: { description: "GPIO 控制器引用、引脚编号或标志" },
        },
        examples: [["&gpio28", 5, 0]],
        dtsExamples: [source],
      }),
    })] }, expect.anything());
  });

  it("blocks writing a draft over a newer revision of the same definition", async () => {
    const user = userEvent.setup();
    const { catalog } = createMockCatalogPorts({ scenario: "ready" });
    const preview = vi.spyOn(catalog, "createPublicationCandidate");
    const editor = (definition: typeof activeDefinition) => (
      <DefinitionEditorBody authoringAllowed publishingAllowed history={null} actor="org-admin"
        sessionPermissions={["catalog:author", "catalog:publish"]} domainState={ready} catalog={catalog}
        catalogReleaseId={CATALOG_RELEASE_ID} definition={definition} subjects={[registeredSubject]} />
    );
    const { rerender } = render(editor(activeDefinition));
    await user.clear(screen.getByLabelText("说明"));
    await user.type(screen.getByLabelText("说明"), "更新说明");
    await user.type(screen.getByLabelText("修改原因"), "纠正文案");

    rerender(editor({ ...activeDefinition, currentRevision: {
      ...activeDefinition.currentRevision, id: "drev_newer",
      valueShape: { kind: "json-schema", schema: { type: "array", minItems: 3, maxItems: 3, items: { description: "mixed" } } },
    } }));
    expect(screen.getByLabelText("说明")).toHaveValue("更新说明");
    expect(screen.getByText(/当前定义已有新修订/)).toBeVisible();
    const save = screen.getByRole("button", { name: "保存内容修订" });
    expect(save).toBeDisabled();
    await user.click(save);
    expect(preview).not.toHaveBeenCalled();
  });

  it.each([false, true])("saves a change to only DTS hot reload, originally %s", async (before) => {
    const { catalog } = createMockCatalogPorts();
    const candidate = vi.spyOn(catalog, "createPublicationCandidate");
    render(<DefinitionEditorBody authoringAllowed publishingAllowed history={null} actor="org-admin"
      sessionPermissions={["catalog:author", "catalog:publish"]} domainState={ready} catalog={catalog}
      catalogReleaseId={CATALOG_RELEASE_ID} definition={{ ...activeDefinition, currentRevision: {
        ...activeDefinition.currentRevision, supportsDtsHotReload: before || undefined,
      } }} subjects={[registeredSubject]} />);
    const toggle = screen.getByRole("checkbox", { name: "支持 DTS 热重载" });
    expect((toggle as HTMLInputElement).checked).toBe(before);
    fireEvent.click(toggle);
    fireEvent.change(screen.getByLabelText("修改原因"), { target: { value: "核对运行时解析能力" } });
    fireEvent.click(screen.getByRole("button", { name: "保存内容修订" }));
    expect(candidate).toHaveBeenCalledWith({ changeSet: [expect.objectContaining({
      op: "revise-definition", class: "semantic", content: expect.objectContaining({ supportsDtsHotReload: !before }),
    })] }, expect.anything());
    expect(await screen.findByRole("region", { name: "定义发布候选" })).toBeVisible();
  });

  it.each(["preview", "publish"] as const)("retains the draft after %s drift and waits for a reviewed, fresh baseline", async (stage) => {
    const { catalog } = createMockCatalogPorts({ scenario: "ready" });
    const latestId = "crel_latest";
    const drift = new WiseEffApiError("CONFLICT", "Release changed", { reason: "release-drift" }, "req-drift");
    const read = vi.spyOn(catalog, "getCatalog").mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValue({ item: { ...readyCatalogDocument.item, catalogReleaseId: latestId } });
    const candidate = vi.spyOn(catalog, "createPublicationCandidate").mockResolvedValue({
      item: { id: "ccand_latest", expectedBaseReleaseId: latestId, expectedBaseReleaseDigest: "sha256:latest",
        riskClass: "low", capabilityContract: { revision: "v1", allowListId: "test" },
        impactSummary: { addedDefinitionCount: 0, changedDefinitionCount: 1, addedSubjectCount: 0 } },
    });
    const publish = vi.spyOn(catalog, "publishPublicationCandidate").mockResolvedValue({ item: catalogPublicationJob });
    if (stage === "preview") candidate.mockRejectedValueOnce(drift);
    else publish.mockRejectedValueOnce(drift);
    const select = vi.fn();
    const makeKey = vi.fn().mockReturnValueOnce("first-attempt").mockReturnValueOnce("reviewed-attempt");
    const editor = (definition: typeof activeDefinition, pin: string, writable = true) => (
      <DefinitionEditorBody authoringAllowed={writable} publishingAllowed history={null} actor="org-admin"
        sessionPermissions={["catalog:author", "catalog:publish"]} domainState={ready} catalog={catalog}
        onSelectRelease={select} createIdempotencyKey={makeKey} catalogReleaseId={pin}
        definition={definition} subjects={[registeredSubject]} />);
    const { rerender } = render(editor(activeDefinition, CATALOG_RELEASE_ID));
    const save = () => screen.getByRole("button", { name: "保存内容修订" });
    const change = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
    change("显示名", "我的显示名");
    fireEvent.click(screen.getByRole("checkbox", { name: "支持 DTS 热重载" }));
    change("单位", "");
    change("修改原因", "修正参数名称和单位");
    fireEvent.click(save());
    expect(await screen.findByRole("alert")).toHaveTextContent("目录版本已变化");
    expect(save()).toBeDisabled();
    const reload = () => screen.getByRole("button", { name: "加载最新修订" });
    fireEvent.click(reload());
    await screen.findByText(/加载最新修订失败/);
    expect(screen.getByLabelText("显示名")).toHaveValue("我的显示名");
    fireEvent.click(reload());
    await waitFor(() => expect(select).toHaveBeenCalledWith(latestId));
    expect(read).toHaveBeenLastCalledWith();
    expect(save()).toBeDisabled();
    const latest = { ...activeDefinition, currentRevision: { ...activeDefinition.currentRevision,
      id: "drev_newer", revisionNumber: 7, displayName: "线上显示名", documentation: "线上新说明" } };
    rerender(editor(latest, latestId, false));
    expect(screen.getByRole("button", { name: "重新加载最新修订" })).toBeEnabled();
    expect(screen.queryByRole("button", { name: "确认并继续编辑" })).toBeNull();
    rerender(editor(latest, latestId));
    const confirm = screen.getByRole("button", { name: "确认并继续编辑" });
    expect(confirm).toBeDisabled();
    fireEvent.click(within(screen.getByRole("group", { name: "显示名" })).getByRole("radio",
      { name: stage === "preview" ? "使用我的输入" : "使用最新值" }));
    fireEvent.click(confirm);
    const chosen = stage === "preview" ? "我的显示名" : "线上显示名";
    expect(screen.getByLabelText("显示名")).toHaveValue(chosen);
    expect(screen.getByRole("checkbox", { name: "支持 DTS 热重载" })).toBeChecked();
    expect(screen.getByLabelText("说明")).toHaveValue("线上新说明");
    expect(screen.getByLabelText("单位")).toHaveValue("");
    expect(screen.getByLabelText("修改原因")).toHaveValue("修正参数名称和单位");
    expect(candidate).toHaveBeenCalledTimes(1);
    expect(publish).toHaveBeenCalledTimes(stage === "preview" ? 0 : 1);
    fireEvent.click(save());
    await waitFor(() => expect(publish).toHaveBeenLastCalledWith("ccand_latest",
      { idempotencyKey: "reviewed-attempt" }, { catalogReleaseId: latestId }));
    expect(candidate).toHaveBeenLastCalledWith({ changeSet: [expect.objectContaining({
      definitionId: activeDefinition.id, reason: "修正参数名称和单位",
      content: expect.objectContaining({ displayName: chosen, documentation: "线上新说明", unit: null, supportsDtsHotReload: true }),
    })] }, { catalogReleaseId: latestId });
  });

  it("recovers a submitted edit against a newer revision of the same definition in its own account and organization", async () => {
    const currentPersonId = "queue-editor-user";
    const organizationId = "org-draft-owner";
    submitStoredRevision(currentPersonId, organizationId);
    updateDefinitionPublicationJob(currentPersonId, organizationId, activeDefinition.id,
      { ...catalogPublicationJob, status: "needs-rebase", failure: { class: "lineage", reason: "needs-rebase" } });
    const ports = createMockCatalogPorts({ scenario: "ready" });
    const select = vi.fn();
    const latest = { ...activeDefinition, currentRevision: { ...activeDefinition.currentRevision,
      id: "revision-next", revisionNumber: activeDefinition.currentRevision.revisionNumber + 1,
      displayName: "另一人的名称", documentation: "最新线上说明",
    } };
    const editor = (user: string, org: string, recoveryAllowed = true) => <DefinitionEditorBody
      currentPersonId={user} organizationId={org} authoringAllowed publishingAllowed actor="org-admin"
      sessionPermissions={["catalog:author", "catalog:publish"]} recoveryAllowed={recoveryAllowed}
      catalogReleaseId="current-release" catalog={ports.catalog} subjects={[registeredSubject]}
      history={null} definition={latest} domainState={ready} onSelectRelease={select} />;
    vi.spyOn(ports.catalog, "getCatalog").mockResolvedValue({ item: { ...readyCatalogDocument.item, catalogReleaseId: "current-release" } });
    const create = vi.spyOn(ports.catalog, "createPublicationCandidate");
    const publish = vi.spyOn(ports.catalog, "publishPublicationCandidate");
    const { rerender } = render(editor("other-user", organizationId));
    expect(screen.getByLabelText("显示名")).toHaveValue("另一人的名称");
    rerender(editor(currentPersonId, "other-organization"));
    expect(screen.getByLabelText("修改原因")).toHaveValue("");
    rerender(editor(currentPersonId, organizationId));
    expect(await screen.findByLabelText("修改原因")).toHaveValue("调整名称并清空单位");
    rerender(editor(currentPersonId, organizationId, false));
    expect(screen.queryByRole("button", { name: "加载最新修订" })).not.toBeInTheDocument();
    expect(screen.getByLabelText("修改原因")).toHaveValue("");
    rerender(editor(currentPersonId, organizationId));
    fireEvent.click(screen.getByRole("button", { name: "加载最新修订" }));
    const review = await screen.findByRole("region", { name: "核对最新修订" });
    const confirm = within(review).getByRole("button", { name: "确认并继续编辑" });
    expect(confirm).toBeDisabled();
    fireEvent.click(within(review).getByRole("radio", { name: "使用我的输入" }));
    fireEvent.click(confirm);
    expect(screen.getByLabelText("显示名")).toHaveValue("我的名称");
    expect(screen.getByLabelText("说明")).toHaveValue("最新线上说明");
    expect(screen.getByLabelText("单位")).toHaveValue("");
    expect(create).not.toHaveBeenCalled();
    expect(publish).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "保存内容修订" }));
    await waitFor(() => expect(create).toHaveBeenCalledWith({ changeSet: [expect.objectContaining({
      definitionId: activeDefinition.id, reason: "调整名称并清空单位",
      content: expect.objectContaining({ displayName: "我的名称", documentation: "最新线上说明", unit: null }),
    })] }, { catalogReleaseId: "current-release" }));
  });

  it("lets the owner keep or discard a missing submitted job after reopening the definition", async () => {
    const currentPersonId = "missing-job-owner";
    const organizationId = "missing-job-org";
    submitStoredRevision(currentPersonId, organizationId);
    const first = renderDialog(undefined, undefined, { currentPersonId, organizationId, onSelectRelease: vi.fn() });
    vi.spyOn(first.catalog, "getPublication").mockRejectedValue(new WiseEffApiError("NOT_FOUND", "gone", {}, "missing"));
    fireEvent.click(screen.getByRole("button", { name: "刷新发布状态" }));
    expect(await screen.findByText(/未找到原发布任务/)).toBeVisible();
    expect(listDefinitionPublications(currentPersonId, organizationId)[0].jobMissing).toBe(true);
    first.unmount();
    renderDialog(undefined, undefined, { currentPersonId, organizationId, onSelectRelease: vi.fn() });
    expect(await screen.findByRole("button", { name: "加载最新修订" })).toBeVisible();
    expect(screen.getByLabelText("修改原因")).toHaveValue("调整名称并清空单位");
    fireEvent.click(screen.getByRole("button", { name: "放弃本次草稿" }));
    fireEvent.click(screen.getByRole("button", { name: "保留草稿" }));
    expect(listDefinitionPublications(currentPersonId, organizationId)).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "放弃本次草稿" }));
    fireEvent.click(screen.getByRole("button", { name: "放弃草稿" }));
    expect(listDefinitionPublications(currentPersonId, organizationId)).toHaveLength(0);
    expect(screen.getByLabelText("显示名")).toBeEnabled();
    expect(screen.getByLabelText("修改原因")).toHaveValue("");
  });

  it("finishes a restored active receipt after a transient failure reading the current release", async () => {
    const currentPersonId = "active-job-owner";
    const organizationId = "active-job-org";
    const active = { ...catalogPublicationJob, status: "active" as const, effective: true, isCurrent: true, currentness: "active" as const };
    submitStoredRevision(currentPersonId, organizationId, active);
    const refresh = vi.fn().mockRejectedValueOnce(new WiseEffApiError("NOT_FOUND", "catalog unavailable", {}, "catalog")).mockResolvedValue(undefined);
    const { catalog } = renderDialog(undefined, undefined, { currentPersonId, organizationId, onRefreshEvidence: refresh });
    vi.spyOn(catalog, "getPublication").mockResolvedValue({ item: active });
    await waitFor(() => expect(refresh).toHaveBeenCalled(), { timeout: 2500 });
    expect(listDefinitionPublications(currentPersonId, organizationId)[0].jobMissing).toBeFalsy();
    await waitFor(() => expect(listDefinitionPublications(currentPersonId, organizationId)).toHaveLength(0), { timeout: 2500 });
    expect(screen.getByRole("region", { name: "内容修订结果" })).toHaveTextContent("已生效");
  });

  it("ignores a superseded current-release read and can confirm an unchanged definition on the new release", async () => {
    const { catalog } = createMockCatalogPorts({ scenario: "ready" });
    const other = createMockCatalogPorts({ scenario: "ready" }).catalog;
    const select = vi.fn();
    let finish!: (document: typeof readyCatalogDocument) => void;
    vi.spyOn(catalog, "getCatalog").mockImplementation(() => new Promise(resolve => { finish = resolve; }));
    vi.spyOn(other, "getCatalog").mockResolvedValue({ item: { ...readyCatalogDocument.item, catalogReleaseId: "fresh" } });
    vi.spyOn(catalog, "createPublicationCandidate").mockRejectedValue(
      new WiseEffApiError("CONFLICT", "Release changed", { reason: "release-drift" }, "req-drift"));
    const editor = (repository: typeof catalog, pin: string) => <DefinitionEditorBody
      authoringAllowed publishingAllowed history={null} actor="org-admin" sessionPermissions={["catalog:author", "catalog:publish"]}
      domainState={ready} catalog={repository} catalogReleaseId={pin} onSelectRelease={select}
      definition={activeDefinition} subjects={[registeredSubject]} />;
    const { rerender } = render(editor(catalog, CATALOG_RELEASE_ID));
    fireEvent.change(screen.getByLabelText("说明"), { target: { value: "草稿说明" } });
    fireEvent.change(screen.getByLabelText("修改原因"), { target: { value: "补充" } });
    fireEvent.click(screen.getByRole("button", { name: "保存内容修订" }));
    const reload = await screen.findByRole("button", { name: "加载最新修订" });
    fireEvent.click(reload);
    expect(reload).toBeDisabled();
    rerender(editor(other, CATALOG_RELEASE_ID));
    await waitFor(() => expect(reload).toBeEnabled());
    finish(readyCatalogDocument);
    fireEvent.click(reload);
    await waitFor(() => expect(select).toHaveBeenCalledTimes(1));
    expect(select).toHaveBeenCalledWith("fresh");
    rerender(editor(other, "fresh"));
    expect(await screen.findByText(/这条参数的修订没有变化/)).toBeVisible();
    expect(screen.getByRole("button", { name: "保存内容修订" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "确认并继续编辑" }));
    expect(screen.getByLabelText("说明")).toHaveValue("草稿说明");
    expect(screen.getByRole("button", { name: "保存内容修订" })).toBeEnabled();
  });

  it("retains invalid example text and round-trips string examples without coercion", async () => {
    const user = userEvent.setup();
    const ports = createMockCatalogPorts({ scenario: "ready" });
    const preview = vi.spyOn(ports.catalog, "createPublicationCandidate");
    render(<DefinitionEditorBody authoringAllowed publishingAllowed history={<div />} actor="org-admin"
      sessionPermissions={["catalog:author", "catalog:publish"]} domainState={ready} catalog={ports.catalog}
      catalogReleaseId={CATALOG_RELEASE_ID} definition={{ ...activeDefinition, currentRevision: {
        ...activeDefinition.currentRevision, valueShape: { kind: "json-schema", schema: { type: "string" } },
        examples: ["with,comma", "", "123"]
      } }} subjects={[registeredSubject]} />);
    const examples = screen.getByLabelText(publicationCopy.examples);
    expect(examples).toHaveValue('["with,comma","","123"]');
    fireEvent.change(examples, { target: { value: "[invalid" } });
    await user.type(screen.getByLabelText("修改原因"), "更新示例");
    await user.click(screen.getByRole("button", { name: "保存内容修订" }));
    expect(screen.getByText(`${publicationCopy.invalidExamples}当前输入已保留。`)).toBeVisible();
    expect(examples).toHaveValue("[invalid");
    expect(preview).not.toHaveBeenCalled();
    fireEvent.change(examples, { target: { value: '["with,comma","","123","new"]' } });
    await user.click(screen.getByRole("button", { name: "保存内容修订" }));
    await waitFor(() => expect(preview).toHaveBeenCalledWith({ changeSet: [expect.objectContaining({
      content: expect.objectContaining({ examples: ["with,comma", "", "123", "new"] })
    })] }, expect.anything()));
  });

  it("accepts a multiline DTS property statement in the definition editor", async () => {
    const user = userEvent.setup();
    const ports = createMockCatalogPorts({ scenario: "ready" });
    const preview = vi.spyOn(ports.catalog, "createPublicationCandidate");
    render(<DefinitionEditorBody authoringAllowed publishingAllowed history={<div />} actor="org-admin"
      sessionPermissions={["catalog:author", "catalog:publish"]} domainState={ready} catalog={ports.catalog}
      catalogReleaseId={CATALOG_RELEASE_ID} definition={{ ...activeDefinition, propertyKey: "trx_plim", currentRevision: {
        ...activeDefinition.currentRevision, valueShape: { kind: "json-schema", schema: { type: "array", items: { type: "string" } } }
      } }} subjects={[registeredSubject]} />);
    fireEvent.change(screen.getByLabelText(publicationCopy.examples), { target: { value: 'trx_plim =\n "5017", "-1", "6|9|10", "3|4";' } });
    await user.type(screen.getByLabelText("修改原因"), "补充 DTS 示例");
    await user.click(screen.getByRole("button", { name: "保存内容修订" }));
    await waitFor(() => expect(preview).toHaveBeenCalledWith({ changeSet: [expect.objectContaining({
      content: expect.objectContaining({ examples: [["5017", "-1", "6|9|10", "3|4"]] })
    })] }, expect.anything()));
  });

  it.each([true, false])("preserves complete multiline published documentation with authoring=%s", (authoringAllowed) => {
    const firstLine = `first documentation line ${"x".repeat(300)}`;
    const lastLine = "last documentation line";
    const documentation = `${firstLine}\n${lastLine}`;
    const ports = createMockCatalogPorts({ scenario: "ready" });
    render(<DefinitionEditorBody authoringAllowed={authoringAllowed} publishingAllowed actor="org-admin" history={null}
      sessionPermissions={["catalog:author", "catalog:publish"]} domainState={ready}
      catalog={ports.catalog} catalogReleaseId={CATALOG_RELEASE_ID}
      definition={{ ...activeDefinition, currentRevision: { ...activeDefinition.currentRevision, documentation } }}
      subjects={[registeredSubject]} />);
    const content = screen.getByLabelText("已发布参数说明");
    const paragraph = content.querySelector("p");
    expect(paragraph?.textContent).toBe(firstLine + lastLine);
    expect(paragraph?.querySelector("br")?.previousSibling?.textContent).toBe(firstLine);
    expect(paragraph?.querySelector("br")?.nextSibling?.textContent).toBe(lastLine);
  });

  it.each([
    ["retired subject", { subjects: [retiredSubject] }],
    ["retired definition", { definition: { ...activeDefinition, lifecycle: "retired" } }],
    ["deprecated definition", { definition: { ...activeDefinition, lifecycle: "deprecated" } }],
    ["retired definition registration", { definition: { ...activeDefinition, registration: { ...registeredSubject.registration, status: "retired", id: "registration-retired" } } }],
    ["retired subject registration", { subjects: [{ ...registeredSubject, registration: { ...registeredSubject.registration, status: "retired", id: "registration-retired" } }] }],
    ["missing subject evidence", { subjects: [] }],
    ["loading", { domainState: deriveCatalogDomainState({ inFlight: true }) }],
    ["read failure", { domainState: catalogStateFromFailure(new Error("offline")) }],
    ["conflicting evidence", { domainState: catalogStateFromFailure(new WiseEffApiError("CONFLICT", "stale", { reason: "revision-conflict" }, "req-stale")) }],
    ["missing author permission", { sessionPermissions: [] }]
  ] satisfies [string, Partial<Parameters<typeof DefinitionEditorBody>[0]>][])("keeps complete details and history read-only for %s", async (_name, overrides) => {
    const ports = createMockCatalogPorts({ scenario: "ready" });
    const preview = vi.spyOn(ports.catalog, "previewDefinitionReplacement");
    const publish = vi.spyOn(ports.catalog, "createPublicationCandidate");
    render(<DefinitionEditorBody authoringAllowed publishingAllowed actor="org-admin"
      sessionPermissions={["catalog:author", "catalog:publish"]} domainState={ready}
      catalog={ports.catalog} catalogReleaseId={CATALOG_RELEASE_ID} definition={activeDefinition}
      subjects={[registeredSubject]} history={<p>保留的变更历史</p>} {...overrides} />);
    const details = screen.getByRole("region", { name: "定义详情" });
    expect(details).toHaveTextContent(activeDefinition.subject.canonicalName);
    expect(details).toHaveTextContent(activeDefinition.currentRevision.displayName);
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
    expect(screen.queryByRole("combobox", { name: "主体" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "保存内容修订" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "预演影响" })).not.toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole("button", { name: /查看历史/ }));
    expect(screen.getByText("保留的变更历史")).toBeVisible();
    expect(preview).not.toHaveBeenCalled();
    expect(publish).not.toHaveBeenCalled();
  });

  it("lets a platform administrator revise shared content from a retired organization registration", async () => {
    const user = userEvent.setup();
    const registration = { ...registeredSubject.registration, status: "retired" as const, id: "registration-retired" };
    const { catalog } = renderDialog(undefined, undefined, {
      actor: "platform-admin",
      definition: { ...activeDefinition, registration },
      subjects: [{ ...registeredSubject, registration }],
      domainState: { kind: "retired", target: "registration", catalogReleaseId: CATALOG_RELEASE_ID, writesEnabled: false }
    });
    const publicationPreview = vi.spyOn(catalog, "createPublicationCandidate");
    await user.clear(screen.getByLabelText("显示名"));
    await user.type(screen.getByLabelText("显示名"), "共享定义名称");
    await user.type(screen.getByLabelText("修改原因"), "纠正共享定义");
    await user.click(screen.getByRole("button", { name: "保存内容修订" }));
    await waitFor(() => expect(publicationPreview).toHaveBeenCalledWith({ changeSet: [expect.objectContaining({
      op: "revise-definition", definitionId: activeDefinition.id, content: expect.objectContaining({ displayName: "共享定义名称" })
    })] }, expect.anything()));
  });

  it("loads a saved hot-reload candidate and confirms its recorded direction for the matching definition", async () => {
    const { catalog } = renderDialog(undefined, undefined, {
      actor: "platform-admin", sessionPermissions: ["catalog:author", "catalog:review-high-risk"], reviewHighRiskAllowed: true,
    });
    const item = { id: "ccand_review_reload", expectedBaseReleaseId: CATALOG_RELEASE_ID, expectedBaseReleaseDigest: "sha256:base",
      riskClass: "high" as const, capabilityContract: { revision: "test", allowListId: "test" },
      impactSummary: { addedDefinitionCount: 0, changedDefinitionCount: 1, addedSubjectCount: 0,
        definitionDtsHotReloadChange: { definitionId: activeDefinition.id, before: true, after: false } } };
    vi.spyOn(catalog, "getPublicationCandidate").mockResolvedValue({ item });
    const publish = vi.spyOn(catalog, "publishPublicationCandidate").mockResolvedValue({ item: catalogPublicationJob });
    fireEvent.click(screen.getByText("复核定义发布候选"));
    fireEvent.change(screen.getByLabelText("候选编号"), { target: { value: item.id } });
    fireEvent.click(screen.getByRole("button", { name: "读取候选" }));
    const review = await screen.findByRole("region", { name: "定义发布候选" });
    expect(review).toHaveTextContent("是 → 否");
    fireEvent.click(within(review).getByRole("button", { name: "确认发布定义候选" }));
    await waitFor(() => expect(publish).toHaveBeenCalledWith(item.id, expect.anything(), { catalogReleaseId: CATALOG_RELEASE_ID }));
  });

  it.each([true, false])("previews deprecation withdrawal with high-risk review permission=%s", async (canReview) => {
    const user = userEvent.setup();
    const { catalog } = renderDialog(undefined, undefined, {
      actor: "platform-admin",
      sessionPermissions: canReview ? ["catalog:author", "catalog:review-high-risk"] : ["catalog:author"],
      publishingAllowed: false,
      reviewHighRiskAllowed: canReview,
      definition: { ...activeDefinition, lifecycle: "deprecated", currentRevision: {
        ...activeDefinition.currentRevision, successorDefinitionId: "pdef_successor"
      } },
      domainState: { kind: "retired", target: "definition", catalogReleaseId: CATALOG_RELEASE_ID, writesEnabled: false }
    });
    const candidate = vi.spyOn(catalog, "createPublicationCandidate").mockResolvedValue({ item: {
      id: "ccand_withdrawal", expectedBaseReleaseId: CATALOG_RELEASE_ID, expectedBaseReleaseDigest: "sha256:base",
      riskClass: "high", capabilityContract: { revision: "test", allowListId: "test" },
      impactSummary: { addedDefinitionCount: 0, changedDefinitionCount: 1, addedSubjectCount: 0,
        definitionSuccessorChange: { definitionId: activeDefinition.id, successorDefinitionId: null, successorLabel: null, reason: "撤销误弃用" } }
    } });
    const publish = vi.spyOn(catalog, "publishPublicationCandidate").mockResolvedValue({
      item: { ...catalogPublicationJob, candidateId: "ccand_withdrawal" }
    });
    await user.click(screen.getByRole("checkbox", { name: "弃用此定义" }));
    await user.type(screen.getByLabelText("修改原因"), "撤销误弃用");
    await user.click(screen.getByRole("button", { name: "预览弃用修订" }));
    expect(await screen.findByRole("region", { name: "定义发布候选" })).toHaveTextContent("ccand_withdrawal");
    expect(candidate).toHaveBeenCalledWith({ changeSet: [{
      op: "revise-definition", definitionId: activeDefinition.id, class: "semantic",
      successorDefinitionId: null, reason: "撤销误弃用"
    }] }, { catalogReleaseId: CATALOG_RELEASE_ID });
    expect(publish).not.toHaveBeenCalled();
    if (!canReview) {
      expect(screen.queryByRole("button", { name: "确认发布定义候选" })).not.toBeInTheDocument();
      return;
    }
    await user.type(screen.getByLabelText("修改原因"), "，补充依据");
    expect(screen.getByRole("button", { name: "确认发布定义候选" })).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "预览弃用修订" }));
    expect(candidate).toHaveBeenLastCalledWith({ changeSet: [expect.objectContaining({ reason: "撤销误弃用，补充依据" })] },
      { catalogReleaseId: CATALOG_RELEASE_ID });
    await user.click(screen.getByRole("button", { name: "确认发布定义候选" }));
    await waitFor(() => expect(publish).toHaveBeenCalledWith(
      "ccand_withdrawal", { idempotencyKey: "idem-847-correction" }, { catalogReleaseId: CATALOG_RELEASE_ID }
    ));
  });

  it("allows an author to preview an active unregistered definition without publication authority", async () => {
    const user = userEvent.setup();
    const { preview } = renderDialog(undefined, undefined, {
      sessionPermissions: ["catalog:author"],
      domainState: { kind: "unregistered", catalogReleaseId: CATALOG_RELEASE_ID, subjectId: unregisteredSubject.id, writesEnabled: false },
      definition: { ...activeDefinition, registration: { status: "unregistered" } }, subjects: [unregisteredSubject]
    });
    await user.type(screen.getByLabelText("显示名"), "更新");
    await user.type(screen.getByLabelText("修改原因"), "补充说明");
    expect(screen.getByRole("button", { name: "保存内容修订" })).toBeDisabled();
    await user.type(screen.getByLabelText("属性键"), "-new");
    await user.click(screen.getByRole("checkbox", { name: "项目 A" }));
    await user.click(screen.getByRole("button", { name: "预演影响" }));
    await waitFor(() => expect(preview).toHaveBeenCalledOnce());
    expect(await screen.findByRole("button", { name: "确认并执行迁移" })).toBeDisabled();
  });

  it("revokes an open migration confirmation when refreshed subject evidence becomes retired", async () => {
    const user = userEvent.setup();
    const { catalog, rerender, execute } = renderDialog();
    await user.type(screen.getByLabelText("属性键"), "-new");
    await user.type(screen.getByLabelText("修改原因"), "修正身份");
    await user.click(screen.getByRole("checkbox", { name: "项目 A" }));
    await user.click(screen.getByRole("button", { name: "预演影响" }));
    await user.click(await screen.findByRole("button", { name: "确认并执行迁移" }));
    expect(screen.getByRole("dialog", { name: "确认执行身份纠错迁移" })).toBeVisible();
    const props: Parameters<typeof DefinitionEditorBody>[0] = {
      authoringAllowed: true, publishingAllowed: true, actor: "org-admin",
      sessionPermissions: ["catalog:author", "catalog:publish"], domainState: ready, catalog,
      catalogReleaseId: CATALOG_RELEASE_ID, definition: activeDefinition,
      subjects: [retiredSubject], history: <div />
    };
    rerender(<DefinitionEditorBody {...props} />);
    expect(screen.queryByRole("dialog", { name: "确认执行身份纠错迁移" })).not.toBeInTheDocument();
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
    expect(screen.getByRole("region", { name: "定义详情" })).toHaveTextContent(activeDefinition.subject.canonicalName);
    rerender(<DefinitionEditorBody {...props} subjects={[registeredSubject]} />);
    expect(screen.queryByRole("dialog", { name: "确认执行身份纠错迁移" })).not.toBeInTheDocument();
    expect(execute).not.toHaveBeenCalled();
  });

  it("keeps an unavailable correction target labelled and blocks its preview after refresh", async () => {
    const user = userEvent.setup();
    const target = { ...registeredSubject, id: "target-subject", canonicalName: "target-subject-name" };
    const { catalog, rerender, preview } = renderDialog(undefined, undefined, { subjects: [registeredSubject, target] });
    await selectControlOption(screen.getByLabelText("主体"), target.id);
    await user.type(screen.getByLabelText("修改原因"), "纠正主体");
    await user.click(screen.getByRole("checkbox", { name: "项目 A" }));
    rerender(<DefinitionEditorBody authoringAllowed publishingAllowed actor="org-admin"
      sessionPermissions={["catalog:author", "catalog:publish"]} domainState={ready}
      catalog={catalog} catalogReleaseId={CATALOG_RELEASE_ID} definition={activeDefinition}
      subjects={[registeredSubject, { ...target, registration: { status: "retired", id: "target-registration" } }]}
      history={<div />} projects={[{ id: "proj-a", name: "项目 A" }]} />);
    expect(screen.getByLabelText("主体")).toHaveTextContent("target-subject-name（当前不可用）");
    expect(screen.getByRole("button", { name: "预演影响" })).toBeDisabled();
    expect(preview).not.toHaveBeenCalled();
  });

  function renderDialog(relatedKnowledge?: Parameters<typeof DefinitionEditorBody>[0]["relatedKnowledge"], createIdempotencyKey = () => "idem-847-correction", overrides: Partial<Parameters<typeof DefinitionEditorBody>[0]> = {}) {
    const ports = createMockCatalogPorts({ scenario: "ready" });
    const preview = vi
      .spyOn(ports.catalog, "previewDefinitionReplacement")
      .mockResolvedValue({
        item: {
          previewId: "drep_prev_1",
          previewFingerprint: "sha256:" + "a".repeat(64),
          organizationId: "org_acme",
          oldIdentity: {
            definitionId: activeDefinition.id,
            subjectId: activeDefinition.subject.id,
            subjectName: activeDefinition.subject.canonicalName,
            propertyKey: activeDefinition.propertyKey,
            revisionId: activeDefinition.currentRevision.id
          },
          newIdentity: {
            definitionId: "pdef_replacement",
            subjectId: registeredSubject.id,
            subjectName: registeredSubject.canonicalName,
            propertyKey: "gpio-int-v2",
            revisionId: "drev_replacement_1"
          },
          catalogReleaseId: CATALOG_RELEASE_ID,
          impact: {
            selectedProjectCount: 2,
            compatibleProjectCount: 1,
            blockedProjectCount: 1,
            coupledDefinitionCount: 0,
            sourceFormatSupported: true,
            oldDefinitionLifecycle: "active",
            oldDefinitionCurrentReferenceCount: 2,
            targetRegistrationRequired: false
          },
          blockers: [],
          projects: [],
          expiresAt: null
        }
      } as never);
    const execute = vi
      .spyOn(ports.catalog, "createDefinitionReplacement")
      .mockResolvedValue({
        item: {
          id: "drep_1",
          status: "blocked",
          organizationId: "org_acme",
          oldIdentity: {
            definitionId: activeDefinition.id,
            subjectId: activeDefinition.subject.id,
            subjectName: activeDefinition.subject.canonicalName,
            propertyKey: activeDefinition.propertyKey,
            revisionId: activeDefinition.currentRevision.id
          },
          newIdentity: {
            definitionId: "pdef_replacement",
            subjectId: registeredSubject.id,
            subjectName: registeredSubject.canonicalName,
            propertyKey: "gpio-int-v2",
            revisionId: "drev_replacement_1"
          },
          previewFingerprint: "sha256:" + "a".repeat(64),
          catalogReleaseId: CATALOG_RELEASE_ID,
          candidateId: "ccand_1",
          publicationJobId: "cjob_1",
          authorizationId: "cauth_1",
          reason: "identity was mis-authored",
          etag: '"drep_1-v1"',
          version: 1,          createdAt: "2026-09-14T00:00:00Z",
          projects: [
            {
              projectId: "proj-a",
              projectName: "proj-a",
              status: "completed",
              blockerReason: null,
              oldBindingId: "bind-a",
              oldValueId: "val-a",
              newBindingId: "bind-a-new",
              newValueId: "val-a-new",
              valueKind: "number",
              compatible: true,
              attemptCount: 1,
              registrationRequired: false
            },
            {
              projectId: "proj-b",
              projectName: "proj-b",
              status: "blocked",
              blockerReason: "incompatible-value",
              oldBindingId: "bind-b",
              oldValueId: "val-b",
              newBindingId: null,
              newValueId: null,
              valueKind: "number",
              compatible: false,
              attemptCount: 1,
              registrationRequired: false
            }
          ]
        }
      } as never);
    const continueReplacement = vi
      .spyOn(ports.catalog, "continueDefinitionReplacement")
      .mockResolvedValue({
        item: {
          id: "drep_1",
          status: "completed",
          organizationId: "org_acme",
          oldIdentity: {
            definitionId: activeDefinition.id,
            subjectId: activeDefinition.subject.id,
            subjectName: activeDefinition.subject.canonicalName,
            propertyKey: activeDefinition.propertyKey,
            revisionId: activeDefinition.currentRevision.id
          },
          newIdentity: {
            definitionId: "pdef_replacement",
            subjectId: registeredSubject.id,
            subjectName: registeredSubject.canonicalName,
            propertyKey: "gpio-int-v2",
            revisionId: "drev_replacement_1"
          },
          previewFingerprint: "sha256:" + "a".repeat(64),
          catalogReleaseId: CATALOG_RELEASE_ID,
          candidateId: "ccand_1",
          publicationJobId: "cjob_1",
          authorizationId: "cauth_1",
          reason: "identity was mis-authored",
          etag: '"drep_1-v2"',
          version: 2,
          createdAt: "2026-09-14T00:00:00Z",
          projects: [
            {
              projectId: "proj-a",
              projectName: "proj-a",
              status: "completed",
              blockerReason: null,
              oldBindingId: "bind-a",
              oldValueId: "val-a",
              newBindingId: "bind-a-new",
              newValueId: "val-a-new",
              valueKind: "number",
              compatible: true,
              attemptCount: 2,
              registrationRequired: false
            },
            {
              projectId: "proj-b",
              projectName: "proj-b",
              status: "completed",
              blockerReason: null,
              oldBindingId: "bind-b",
              oldValueId: "val-b",
              newBindingId: "bind-b-new",
              newValueId: "val-b-new",
              valueKind: "number",
              compatible: true,
              attemptCount: 2,
              registrationRequired: false
            }
          ]
        }
      } as never);
    const view = render(
      <DefinitionEditorBody
        authoringAllowed
        publishingAllowed
        history={<div />}
        actor="org-admin"
        sessionPermissions={["catalog:author", "catalog:publish"]}
        domainState={ready}
        catalog={ports.catalog}
        catalogReleaseId={CATALOG_RELEASE_ID}
        definition={activeDefinition}
        relatedKnowledge={relatedKnowledge}
        subjects={[registeredSubject]}
        projects={[{ id: "proj-a", name: "项目 A" }, { id: "proj-b", name: "项目 B" }]}
        createIdempotencyKey={createIdempotencyKey}
        {...overrides}
      />,
      { wrapper: EditorDialog }
    );
    return { ...view, catalog: ports.catalog, preview, execute, continueReplacement };
  }

  it("loads published knowledge by exact Definition identity and opens the entry", async () => {
    const load = vi.fn(async () => [{ entryId: "kb-903", title: "定义关联知识", excerpt: "", updatedAt: "2026-09-29T00:00:00Z" }]);
    const onOpenEntry = vi.fn();
    renderDialog({ load, onOpenEntry });
    expect(await screen.findByText("定义关联知识")).toBeInTheDocument();
    expect(load).toHaveBeenCalledWith(activeDefinition.id);
    const disclosure = screen.getByText("相关知识", { selector: "summary" }).closest("details")!;
    expect(disclosure).not.toHaveAttribute("open");
    expect(screen.getByLabelText("显示名").compareDocumentPosition(disclosure) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByRole("button", { name: "定义关联知识" })).not.toBeVisible();
    await userEvent.setup().click(screen.getByText("相关知识", { selector: "summary" }));
    await userEvent.setup().click(screen.getByRole("button", { name: "定义关联知识" }));
    expect(onOpenEntry).toHaveBeenCalledWith("kb-903");
  });

  it.each([
    ["artifact-too-large", "INTERNAL_ERROR", "生成的目录发布包超过存储写入上限，候选未保存。请管理员检查发布包大小。 当前输入已保留。"],
    ["candidate-stale", "CONFLICT", "预览候选已失效，请重新预览。输入已保留。"],
  ])("keeps the edit and shows one retained-input notice for %s", async (reason, code, message) => {
    const { catalog } = renderDialog();
    vi.spyOn(catalog, "createPublicationCandidate").mockRejectedValue(new WiseEffApiError(code, "Preview failed", { reason }, "preview"));
    const publish = vi.spyOn(catalog, "publishPublicationCandidate");
    fireEvent.change(screen.getByLabelText("显示名"), { target: { value: "修订后的显示名" } });
    fireEvent.change(screen.getByLabelText("修改原因"), { target: { value: "修正显示名" } });
    fireEvent.click(screen.getByRole("button", { name: "保存内容修订" }));
    expect((await screen.findByRole("alert")).textContent).toBe(message);
    expect(screen.getByLabelText("显示名")).toHaveValue("修订后的显示名");
    expect(screen.getByLabelText("修改原因")).toHaveValue("修正显示名");
    expect(publish).not.toHaveBeenCalled();
  });

  it("reports dirty and pending state and follows content publication to completion", async () => {
    const user = userEvent.setup();
    const ports = createMockCatalogPorts({ scenario: "ready", publicationOutcome: "queued" });
    const read = vi.spyOn(ports.catalog, "getPublication").mockRejectedValueOnce(new Error("temporary transport failure")).mockImplementation(async id => ({ item: {
      id, candidateId: "candidate-content", status: "active", attemptCount: 1,
      effective: true, isCurrent: true, currentness: "active", failure: null
    } }));
    const state = vi.fn();
    render(<DefinitionEditorBody authoringAllowed publishingAllowed history={<div />} actor="org-admin"
      sessionPermissions={["catalog:author", "catalog:publish"]} domainState={ready} catalog={ports.catalog}
      catalogReleaseId={CATALOG_RELEASE_ID} definition={activeDefinition} subjects={[registeredSubject]}
      onEditorStateChange={state} />);
    expect(screen.queryByRole("group", { name: "受影响项目" })).not.toBeInTheDocument();
    await user.type(screen.getByLabelText("显示名"), "更新");
    await user.type(screen.getByLabelText("修改原因"), "补充显示名称");
    expect(state).toHaveBeenLastCalledWith({ dirty: true, pending: false });
    await user.click(screen.getByRole("button", { name: "保存内容修订" }));
    expect(await screen.findByRole("region", { name: "内容修订结果" })).toHaveTextContent("发布已入队");
    expect(screen.getByRole("button", { name: "刷新发布状态" })).toBeVisible();
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("当前输入已保留"), { timeout: 3000 });
    await waitFor(() => expect(read).toHaveBeenCalledTimes(2), { timeout: 3000 });
    await waitFor(() => expect(screen.queryByRole("button", { name: "刷新发布状态" })).not.toBeInTheDocument());
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(state).toHaveBeenLastCalledWith({ dirty: false, pending: false });
  });

  it("requires a reason for an exact Definition semantic revision without policyTarget or migration", async () => {
    const user = userEvent.setup();
    const { catalog, preview, execute, continueReplacement } = renderDialog(undefined, undefined, {
      sessionPermissions: ["catalog:author", "catalog:publish", "catalog:review-high-risk"],
      reviewHighRiskAllowed: true
    });
    const createCandidate = vi.spyOn(catalog, "createPublicationCandidate");
    const publishCandidate = vi.spyOn(catalog, "publishPublicationCandidate");
    const save = screen.getByRole("button", { name: "保存内容修订" });

    await user.type(screen.getByLabelText("最大值"), "32");
    expect(save).toBeDisabled();
    await user.click(save);
    expect(createCandidate).not.toHaveBeenCalled();
    expect(publishCandidate).not.toHaveBeenCalled();

    await user.type(screen.getByLabelText("修改原因"), "   ");
    expect(save).toBeDisabled();
    await user.click(save);
    expect(createCandidate).not.toHaveBeenCalled();
    expect(publishCandidate).not.toHaveBeenCalled();

    await user.clear(screen.getByLabelText("修改原因"));
    await user.type(screen.getByLabelText("修改原因"), "限制允许的中断数量");
    expect(save).toBeEnabled();
    await user.click(save);
    await waitFor(() => expect(publishCandidate).toHaveBeenCalledTimes(1));

    expect(createCandidate).toHaveBeenCalledTimes(1);
    expect(createCandidate).toHaveBeenCalledWith(
      {
        changeSet: [{
          op: "revise-definition",
          definitionId: activeDefinition.id,
          class: "semantic",
          reason: "限制允许的中断数量",
          content: {
            displayName: activeDefinition.currentRevision.displayName,
            documentation: activeDefinition.currentRevision.documentation,
            examples: null,
            unit: "us",
            valueSchema: { type: "integer", maximum: 32 }
          }
        }]
      },
      { catalogReleaseId: CATALOG_RELEASE_ID }
    );
    const change = createCandidate.mock.calls[0][0].changeSet[0];
    expect(change).not.toHaveProperty("policyTarget");
    expect(change).toHaveProperty("content");
    if ("content" in change) expect(change.content).not.toHaveProperty("policyTarget");
    const candidate = await createCandidate.mock.results[0].value;
    expect(publishCandidate).toHaveBeenCalledWith(
      candidate.item.id,
      { idempotencyKey: "idem-847-correction" },
      { catalogReleaseId: CATALOG_RELEASE_ID }
    );
    expect(preview).not.toHaveBeenCalled();
    expect(execute).not.toHaveBeenCalled();
    expect(continueReplacement).not.toHaveBeenCalled();
  });

  it("resets editor input and reason when a different Definition is selected", async () => {
    const user = userEvent.setup();
    const { catalog, rerender, preview, execute } = renderDialog();
    const createCandidate = vi.spyOn(catalog, "createPublicationCandidate");
    const nextDefinition: typeof activeDefinition = {
      ...activeDefinition,
      id: "pdef_next_selected",
      propertyKey: "next-property",
      currentRevision: {
        ...activeDefinition.currentRevision,
        id: "drev_next_selected",
        definitionId: "pdef_next_selected",
        displayName: "新定义",
        documentation: "新定义的说明",
        unit: { kind: "symbol", symbol: "mA" },
        valueShape: { kind: "json-schema", schema: { type: "integer", minimum: 2, maximum: 8 } }
      }
    };

    await user.type(screen.getByLabelText("显示名"), "旧输入");
    await user.type(screen.getByLabelText("说明"), "旧说明");
    await user.type(screen.getByLabelText("最大值"), "64");
    await user.type(screen.getByLabelText("属性键"), "-old-edit");
    await user.click(screen.getByRole("checkbox", { name: "项目 A" }));
    await user.type(screen.getByLabelText("修改原因"), "旧审计原因");

    rerender(
      <DefinitionEditorBody
        authoringAllowed
        publishingAllowed
        history={<div />}
        actor="org-admin"
        sessionPermissions={["catalog:author", "catalog:publish"]}
        domainState={ready}
        catalog={catalog}
        catalogReleaseId={CATALOG_RELEASE_ID}
        definition={nextDefinition}
        subjects={[registeredSubject]}
        createIdempotencyKey={() => "idem-847-correction"}
      />
    );

    expect(screen.getByLabelText("属性键")).toHaveValue("next-property");
    expect(screen.getByLabelText("显示名")).toHaveValue("新定义");
    expect(screen.getByLabelText("说明")).toHaveValue("新定义的说明");
    expect(screen.getByLabelText("单位")).toHaveValue("mA");
    expect(screen.getByLabelText("取值形状")).toHaveAttribute("data-value", "integer");
    expect(screen.getByLabelText("最小值")).toHaveValue("2");
    expect(screen.getByLabelText("最大值")).toHaveValue("8");
    expect(screen.queryByRole("group", { name: "受影响项目" })).not.toBeInTheDocument();
    expect(screen.getByLabelText("修改原因")).toHaveValue("");
    const save = screen.getByRole("button", { name: "保存内容修订" });
    expect(save).toBeDisabled();
    await user.click(save);
    expect(createCandidate).not.toHaveBeenCalled();
    expect(preview).not.toHaveBeenCalled();
    expect(execute).not.toHaveBeenCalled();

    await selectControlOption(screen.getByLabelText("取值形状"), "number");
    expect(screen.getByLabelText("最小值")).toHaveValue("2");
    expect(screen.getByLabelText("最大值")).toHaveValue("8");
  });

  it("requires an identity change, a project manifest and a reason before previewing", async () => {
    const user = userEvent.setup();
    const { preview } = renderDialog();

    await user.click(screen.getByText("更多信息"));
    expect(screen.getByText(/策略使用量暂不可用/)).toBeInTheDocument();

    // Nothing changed yet: the content path is offered and the migration path is not.
    expect(screen.getByRole("button", { name: "保存内容修订" })).toBeDisabled();
    expect(screen.queryByRole("button", { name: "预演影响" })).not.toBeInTheDocument();
    expect(screen.getByText("未做任何修改。")).toBeInTheDocument();

    // An identity change turns the editor into the migration composer, but the
    // manifest and the reason are still required.
    await user.clear(screen.getByLabelText("属性键"));
    await user.type(screen.getByLabelText("属性键"), "gpio-int-v2");
    const button = screen.getByRole("button", { name: "预演影响" });
    expect(button).toBeDisabled();
    expect(preview).not.toHaveBeenCalled();

    await user.click(screen.getByRole("checkbox", { name: "项目 A" }));
    await user.type(screen.getByLabelText("修改原因"), "identity was mis-authored");
    expect(button).toBeEnabled();
  });

  it("keeps only checked project IDs when a platform is collapsed before preview", async () => {
    const user = userEvent.setup();
    const { preview } = renderDialog(undefined, undefined, { projects: [
      { id: "proj-a", name: "项目 A", platformNames: ["南昌"] },
      { id: "proj-b", name: "项目 B", platformNames: [] }
    ] });
    await user.clear(screen.getByLabelText("属性键"));
    await user.type(screen.getByLabelText("属性键"), "gpio-int-v2");
    await user.click(screen.getByRole("checkbox", { name: "项目 A" }));
    await user.click(screen.getByRole("button", { name: /南昌/ }));
    expect(screen.queryByRole("checkbox", { name: "项目 A" })).not.toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: "项目 B" })).not.toBeChecked();
    await user.type(screen.getByLabelText("修改原因"), "修正属性键");
    await user.click(screen.getByRole("button", { name: "预演影响" }));
    await waitFor(() => expect(preview).toHaveBeenCalledOnce());
    expect(preview.mock.calls[0]?.[0]).toMatchObject({ projectIds: ["proj-a"] });
    expect(await screen.findByRole("button", { name: /南昌/ })).toBeVisible();
  });

  it("previews the exact manifest, confirms once, and reports per-project outcomes with a continue path", async () => {
    const user = userEvent.setup();
    const { preview, execute, continueReplacement } = renderDialog();

    await user.clear(screen.getByLabelText("属性键"));
    await user.type(screen.getByLabelText("属性键"), "gpio-int-v2");
    await user.click(screen.getByRole("checkbox", { name: "项目 A" }));
    await user.click(screen.getByRole("checkbox", { name: "项目 B" }));
    await user.type(screen.getByLabelText("修改原因"), "identity was mis-authored");
    await user.click(screen.getByRole("button", { name: "预演影响" }));

    await waitFor(() => expect(preview).toHaveBeenCalledTimes(1));
    expect(preview.mock.calls[0]?.[0]).toMatchObject({
      oldDefinitionId: activeDefinition.id,
      newPropertyKey: "gpio-int-v2",
      projectIds: ["proj-a", "proj-b"]
    });
    // Preview is a catalog write route: it must carry the release pin and an
    // idempotency key, or the root API answers 409 revision-conflict.
    expect(preview.mock.calls[0]?.[1]).toMatchObject({
      catalogReleaseId: CATALOG_RELEASE_ID,
      idempotencyKey: "idem-847-correction"
    });

    const previewRegion = await screen.findByRole("region", { name: "纠错影响预览" });
    expect(within(previewRegion).getByText("可迁移")).toBeInTheDocument();
    expect(screen.getByLabelText("属性键")).toBeDisabled();
    for (const label of ["主体", "取值形状"]) {
      const trigger = screen.getByRole("combobox", { name: label });
      expect(trigger).toHaveAttribute("disabled");
      expect(trigger).toHaveAttribute("data-disabled");
      fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false, pointerType: "mouse" });
      expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
    }
    expect(screen.getByRole("checkbox", { name: "项目 A" })).toBeDisabled();
    expect(screen.getByRole("checkbox", { name: "支持 DTS 热重载" })).toBeDisabled();
    expect(screen.getByRole("textbox", { name: "修改原因" })).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "返回修改" }));
    expect(screen.getByLabelText("属性键")).toBeEnabled();
    expect(screen.queryByRole("button", { name: "确认并执行迁移" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "预演影响" }));

    await user.click(screen.getByRole("button", { name: "确认并执行迁移" }));
    const confirm = await screen.findByRole("dialog", { name: /确认执行身份纠错迁移/ });
    expect(within(confirm).getByText(/迁移不会自动退役旧定义/)).toBeInTheDocument();
    await user.click(within(confirm).getByRole("button", { name: "确认执行" }));

    await waitFor(() => expect(execute).toHaveBeenCalledTimes(1));
    // Create is fenced with If-Match = the frozen preview fingerprint.
    expect(execute.mock.calls[0]?.[1]).toMatchObject({
      catalogReleaseId: CATALOG_RELEASE_ID,
      idempotencyKey: "idem-847-correction",
      ifMatch: "sha256:" + "a".repeat(64)
    });
    const result = await screen.findByRole("region", { name: "纠错执行结果" });
    expect(result).toHaveAttribute("data-correction-result", "blocked");
    // Partial progress is reported honestly, and the blocked project is retained.
    expect(within(result).getByText(/已完成 1/)).toBeInTheDocument();
    expect(within(result).getByText(/被阻止 1/)).toBeInTheDocument();
    const continueButton = screen.getByRole("button", { name: "继续处理被阻止的项目" });
    expect(continueButton).toBeEnabled();
    await user.click(continueButton);
    // Continue is fenced on the replacement's own ETag version.
    await waitFor(() => expect(continueReplacement).toHaveBeenCalledTimes(1));
    expect(continueReplacement.mock.calls[0]?.[2]).toMatchObject({
      catalogReleaseId: CATALOG_RELEASE_ID,
      ifMatch: '"drep_1-v1"'
    });
  });

  it("uses a fresh execution key for a new preview after a failed execution", async () => {
    const user = userEvent.setup();
    let key = 0;
    const { preview, execute } = renderDialog(undefined, () => `attempt-${++key}`);
    execute.mockRejectedValueOnce(new WiseEffApiError("CONFLICT", "Preview expired", { reason: "revision-conflict" }, "req-expired"));
    await user.type(screen.getByLabelText("属性键"), "-first");
    await user.click(screen.getByRole("checkbox", { name: "项目 A" }));
    await user.type(screen.getByLabelText("修改原因"), "修正身份");
    await user.click(screen.getByRole("button", { name: "预演影响" }));
    await user.click(await screen.findByRole("button", { name: "确认并执行迁移" }));
    await user.click(await screen.findByRole("button", { name: "确认执行" }));
    await screen.findByRole("alert");
    expect(execute).toHaveBeenCalledTimes(1);
    const original = await preview.mock.results[0].value;
    preview.mockResolvedValue({ item: { ...original.item, previewId: "preview-new", previewFingerprint: "sha256:" + "b".repeat(64) } });
    await user.click(screen.getByRole("button", { name: "返回修改" }));
    await user.type(screen.getByLabelText("属性键"), "-second");
    await user.click(screen.getByRole("button", { name: "预演影响" }));
    await user.click(await screen.findByRole("button", { name: "确认并执行迁移" }));
    await user.click(await screen.findByRole("button", { name: "确认执行" }));
    await screen.findByRole("region", { name: "纠错执行结果" });
    expect(execute.mock.calls[1][0]).toMatchObject({ previewId: "preview-new", idempotencyKey: "attempt-4" });
    expect(execute.mock.calls[0][0]).toMatchObject({ idempotencyKey: "attempt-2" });
  });

  it("retries the same command while the publication manager installs the successor release", async () => {
    const user = userEvent.setup();
    const ports = createMockCatalogPorts({ scenario: "ready" });
    vi.spyOn(ports.catalog, "previewDefinitionReplacement").mockResolvedValue({
      item: {
        previewId: "drpv_retry",
        previewFingerprint: "sha256:" + "b".repeat(64),
        organizationId: "org_acme",
        oldIdentity: {
          definitionId: activeDefinition.id,
          subjectId: activeDefinition.subject.id,
          subjectName: activeDefinition.subject.canonicalName,
          propertyKey: activeDefinition.propertyKey,
          revisionId: activeDefinition.currentRevision.id
        },
        newIdentity: {
          definitionId: "pdef_replacement",
          subjectId: registeredSubject.id,
          subjectName: registeredSubject.canonicalName,
          propertyKey: "gpio-int-v3",
          revisionId: "drev_replacement_2"
        },
        catalogReleaseId: CATALOG_RELEASE_ID,
        impact: {
          selectedProjectCount: 1,
          compatibleProjectCount: 1,
          blockedProjectCount: 0,
          coupledDefinitionCount: 0,
          sourceFormatSupported: true,
          oldDefinitionLifecycle: "active",
          oldDefinitionCurrentReferenceCount: 1,
          targetRegistrationRequired: false
        },
        blockers: [],
        projects: [],
        expiresAt: null
      }
    } as never);
    const create = vi
      .spyOn(ports.catalog, "createDefinitionReplacement")
      .mockRejectedValueOnce(
        new WiseEffApiError("SERVICE_UNAVAILABLE", "Catalog is not ready.", { reason: "catalog-not-ready" }, "req-1")
      )
      .mockRejectedValueOnce(
        new WiseEffApiError("CONFLICT", "The catalog release changed.", { reason: "release-drift" }, "req-2")
      )
      .mockResolvedValue({ item: { id: "drep_retry", organizationId: "org_acme", oldIdentity: { propertyKey: activeDefinition.propertyKey },
        newIdentity: { propertyKey: "gpio-int-v3" }, status: "completed", projects: [], etag: '"drep_retry-v1"', version: 1 } } as never);
    const refresh = vi.spyOn(ports.catalog, "getCatalog").mockResolvedValue({
      item: { catalogReleaseId: "crel_successor" }
    } as never);

    render(
      <DefinitionEditorBody
        authoringAllowed
        publishingAllowed
        history={<div />}
        actor="org-admin"
        sessionPermissions={["catalog:author", "catalog:publish"]}
        domainState={ready}
        catalog={ports.catalog}
        catalogReleaseId={CATALOG_RELEASE_ID}
        definition={activeDefinition}
        subjects={[registeredSubject]}
        projects={[{ id: "proj-a", name: "项目 A" }]}
        createIdempotencyKey={() => "idem-847-activation"}
      />,
      { wrapper: EditorDialog }
    );

    await user.type(screen.getByLabelText("属性键"), "gpio-int-v3");
    await user.click(screen.getByRole("checkbox", { name: "项目 A" }));
    await user.type(screen.getByLabelText("修改原因"), "activation retry");
    await user.click(screen.getByRole("button", { name: "预演影响" }));
    await screen.findByRole("region", { name: "纠错影响预览" });
    await user.click(screen.getByRole("button", { name: "确认并执行迁移" }));
    await user.click(await screen.findByRole("button", { name: "确认执行" }));

    await vi.waitFor(() => expect(create).toHaveBeenCalledTimes(3), { timeout: 20_000 });
    await vi.waitFor(() => expect(refresh).toHaveBeenCalled(), { timeout: 20_000 });
    // Same idempotent command every time; the release pin follows the manager.
    expect(create.mock.calls.map((call) => call[1]?.catalogReleaseId)).toEqual([
      CATALOG_RELEASE_ID,
      "crel_successor",
      "crel_successor"
    ]);
    for (const call of create.mock.calls) {
      expect(call[0]).toMatchObject({
        previewId: "drpv_retry",
        idempotencyKey: "idem-847-activation"
      });
      expect(call[1]).toMatchObject({
        idempotencyKey: "idem-847-activation",
        ifMatch: "sha256:" + "b".repeat(64)
      });
    }
    await vi.waitFor(
      () => {
        expect(screen.queryByRole("region", { name: "纠错执行结果" })).not.toBeNull();
      },
      { timeout: 20_000 }
    );
  }, 30_000);

  it.each([null, 0])("keeps identity facts, policy count %s and on-demand history readable without authoring", async (policyCount) => {
    const user = userEvent.setup();
    const onHistoryOpenChange = vi.fn();
    render(
      <DefinitionEditorBody
        authoringAllowed={false}
        history={<ol aria-label="定义时间线"><li>目录发布</li></ol>}
        onHistoryOpenChange={onHistoryOpenChange}
        actor="org-admin"
        sessionPermissions={[]}
        domainState={ready}
        catalog={createMockCatalogPorts({ scenario: "ready" }).catalog}
        catalogReleaseId={CATALOG_RELEASE_ID}
        definition={{ ...activeDefinition, usageSummary: { ...activeDefinition.usageSummary, policyCount } }}
        subjects={[registeredSubject]}
      />,
      { wrapper: EditorDialog }
    );

    const detail = screen.getByRole("region", { name: "定义详情" });
    expect(detail).toHaveTextContent(activeDefinition.subject.id);
    expect(detail).toHaveTextContent(activeDefinition.id);
    expect(detail).toHaveTextContent(`修订 #${activeDefinition.currentRevision.revisionNumber}`);
    expect(detail).toHaveTextContent(activeDefinition.currentRevision.displayName);
    expect(detail).toHaveTextContent("整数");
    expect(detail).toHaveTextContent("us");
    expect(screen.queryByRole("button", { name: "保存内容修订" })).not.toBeInTheDocument();

    expect(screen.getByText(policyCount === null ? /策略使用量暂不可用/ : /策略 0/)).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /查看历史/ }));
    expect(onHistoryOpenChange).toHaveBeenLastCalledWith(true);
    expect(screen.getByRole("region", { name: "定义时间线" })).toHaveTextContent("目录发布");
    await user.click(screen.getByRole("button", { name: /收起历史/ }));
    expect(onHistoryOpenChange.mock.calls).toEqual([[true], [false]]);
  });
});

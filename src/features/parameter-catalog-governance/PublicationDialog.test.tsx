import { selectControlOption } from "@/test/selectControlOption";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { cloneElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  CATALOG_AUTHOR_PERSON_ID,
  CATALOG_ORGANIZATION_ID,
  CATALOG_RELEASE_ID,
  CATALOG_SUBJECT_ID,
  catalogProposal,
  catalogPublicationCandidate,
  readyCatalogDocument,
  activeDefinition,
  catalogPublicationJob,
  registeredSubject,
  retiredSubject,
  unregisteredSubject
} from "@/application/parameter-catalog/fixtures";
import { createMockCatalogPorts } from "@/application/parameter-catalog/mockAdapter";
import { deriveCatalogDomainState } from "@/application/parameter-catalog/states";
import type { CatalogActorKind } from "@/application/parameter-catalog/authority";

import { catalogApiFailure } from "@/application/parameter-catalog/errors";

import { PublicationDialog } from "./PublicationDialog";
import { PUBLICATION_JOB_STORAGE_KEY } from "./publicationJobStorage";
import { emptyPublicationDraft, publicationCopy } from "./publicationState";

const ready = deriveCatalogDomainState({ document: readyCatalogDocument });

function renderDialog(
  options: {
    actor?: CatalogActorKind;
    intent?: "create-definition" | "create-subject";
    initialOwnerSubjectId?: string;
    permissions?: readonly string[];
    publicationOutcome?: "queued" | "active" | "active-superseded" | "needs-rebase" | "policy-disabled" | "frozen";
    createIdempotencyKey?: () => string;
    paginate?: boolean;
    prepare?: (ports: ReturnType<typeof createMockCatalogPorts>) => void;
    onBatchRegistration?: (subjectId: string) => void;
  } = {}
) {
  const permissions = options.permissions ?? ["catalog:author", "catalog:publish", "catalog:review-high-risk"];
  const ports = createMockCatalogPorts({
    publicationOutcome: options.publicationOutcome ?? "queued",
    getSession: options.actor === "org-admin" ? () => ({ personId: CATALOG_AUTHOR_PERSON_ID,
      organizationId: CATALOG_ORGANIZATION_ID, actorKind: "org-admin", isActive: true }) : undefined
  });
  const createProposal = vi.spyOn(ports.governance, "createProposal");
  const createCandidate = vi.spyOn(ports.catalog, "createPublicationCandidate");
  const publish = vi.spyOn(ports.catalog, "publishPublicationCandidate");
  const getPublication = vi.spyOn(ports.catalog, "getPublication");
  const completed = vi.fn();
  const refreshed = vi.fn();
  if (options.paginate) {
    const subjects = ports.catalog.listSubjects.bind(ports.catalog);
    vi.spyOn(ports.catalog, "listSubjects").mockImplementation(async (query) => {
      const page = await subjects(query);
      return { ...page, items: query?.cursor ? [{ ...page.items[0], id: "subject-last-page", canonicalName: "最后一页主体" }] : page.items,
        hasMore: !query?.cursor, nextCursor: query?.cursor ? null : "subjects-page-2" };
    });
    vi.spyOn(ports.catalog, "listDefinitions");
  }
  options.prepare?.(ports);
  const element = (
    <PublicationDialog
      open
      intent={options.intent}
      initialOwnerSubjectId={options.initialOwnerSubjectId}
      actor={options.actor ?? "user"}
      sessionPermissions={permissions}
      domainState={ready}
      catalog={ports.catalog}
      governance={ports.governance}
      catalogReleaseId={CATALOG_RELEASE_ID}
      currentPersonId={CATALOG_AUTHOR_PERSON_ID}
      organizationId={CATALOG_ORGANIZATION_ID}
      publicationSurface={{
        publicationEnabled: true,
        lowRiskSingleActorPublish: false,
        policyRevision: 1,
        frozen: false,
        adopted: true,
        currentReleaseId: CATALOG_RELEASE_ID,
        authoringAllowed: permissions.includes("catalog:author"),
        publishingAllowed: permissions.includes("catalog:publish"),
        reviewHighRiskAllowed: permissions.includes("catalog:review-high-risk"),
        blockers: []
      }}
      createIdempotencyKey={options.createIdempotencyKey ?? (() => "pub-key")}
      onOpenChange={vi.fn()}
      onCompleted={completed}
      onBatchRegistration={options.onBatchRegistration}
      onRefreshEvidence={refreshed}
    />
  );
  const view = render(element);
  return { ...view, ports, createProposal, createCandidate, publish, getPublication, completed, refreshed,
    changeOrganization: (organizationId: string) => view.rerender(cloneElement(element, { organizationId })),
    changeRelease: (catalogReleaseId: string) => view.rerender(cloneElement(element, { catalogReleaseId })) };
}

async function fillSupportedDefinition(user: ReturnType<typeof userEvent.setup>) {
  await selectControlOption(await screen.findByLabelText("已发布主体"), CATALOG_SUBJECT_ID);
  const propertyKey = screen.getByLabelText("属性键");
  const displayName = screen.getByLabelText("显示名称");
  const documentation = screen.getByLabelText("说明");
  const reason = screen.getByLabelText("变更说明");
  await user.clear(propertyKey);
  await user.type(propertyKey, "iin_hold");
  await user.clear(displayName);
  await user.type(displayName, "保持电流");
  await user.clear(documentation);
  await user.type(documentation, "最小保持电流。");
  await user.clear(reason);
  await user.type(reason, "新增保持电流定义");
}

async function confirm(label: string) {
  const user = userEvent.setup();
  const dialog = await screen.findByRole("dialog", { name: /确认/ });
  await user.click(within(dialog).getByRole("checkbox"));
  await user.click(within(dialog).getByRole("button", { name: label }));
}

it("saves and previews multiline DTS examples through the create form", async () => {
  const { createProposal, createCandidate } = renderDialog({ actor: "org-admin" });
  const user = userEvent.setup();
  await fillSupportedDefinition(user);
  await user.clear(screen.getByLabelText("属性键"));
  await user.type(screen.getByLabelText("属性键"), "trx_plim");
  await selectControlOption(screen.getByLabelText("取值形状"), "array");
  await selectControlOption(screen.getByLabelText("数组元素类型"), "string");
  const examples = screen.getByLabelText(publicationCopy.examples);
  const reload = screen.getByRole("checkbox", { name: "支持 DTS 热重载" });
  expect(reload).not.toBeChecked();
  await user.click(reload);
  expect(reload).toBeChecked();
  await user.keyboard("[Space]");
  expect(reload).not.toBeChecked();
  await user.keyboard("[Space]");
  expect(reload).toBeChecked();
  expect(reload).toHaveFocus();
  expect(screen.getByRole("button", { name: "预览发布" })).toHaveAttribute("data-primary-action", "true");
  expect(examples.tagName).toBe("TEXTAREA");
  fireEvent.change(examples, { target: { value: 'other = "5017";' } });
  await user.click(screen.getByRole("button", { name: "保存草稿" }));
  expect(screen.getByText(/示例属性名应为「trx_plim」/)).toBeVisible();
  expect(examples).toHaveAttribute("aria-invalid", "true");
  expect(createProposal).not.toHaveBeenCalled();
  fireEvent.change(examples, { target: { value: 'trx_plim =\n "5017", "-1", "6|9|10", "3|4";' } });
  await user.click(screen.getByRole("button", { name: "保存草稿" }));
  await waitFor(() => expect(createProposal).toHaveBeenCalledWith(expect.objectContaining({
    requestedChange: expect.objectContaining({ content: expect.objectContaining({ supportsDtsHotReload: true, examples: [["5017", "-1", "6|9|10", "3|4"]] }) })
  }), expect.anything()));
  await user.click(screen.getByRole("button", { name: "预览发布" }));
  await confirm("确认预览");
  await waitFor(() => expect(createCandidate).toHaveBeenCalledWith({ proposalId: expect.any(String), changeSet: [expect.objectContaining({
    content: expect.objectContaining({ supportsDtsHotReload: true, examples: [["5017", "-1", "6|9|10", "3|4"]] })
  })] }, expect.anything()));
});

describe("PublicationDialog", () => {
  it("searches even a single eligible subject by active aliases, display name and effective compatible", async () => {
    const user = userEvent.setup();
    renderDialog({ prepare: ports => {
      vi.spyOn(ports.catalog, "listSubjects").mockResolvedValue({
        items: [{ ...registeredSubject, registration: { status: "active", id: "registered", displayAlias: "充电泵" }, aliases: ["secondary", "retired-driver"],
          formalAliases: [{ selector: "secondary", status: "active" }, { selector: "old-driver", status: "active" }, { selector: "retired-driver", status: "retired" }],
          recognitionSelectors: ["vendor,alternate"] }],
        totalCount: 1, hasMore: false, nextCursor: null, catalogReleaseId: CATALOG_RELEASE_ID
      });
    } });
    await user.click(await screen.findByLabelText("已发布主体"));
    const search = await screen.findByRole("searchbox", { name: "搜索已发布主体" });
    fireEvent.change(search, { target: { value: "retired-driver" } });
    expect(screen.queryByRole("option", { name: /充电泵/ })).toBeNull();
    for (const value of ["驱动", "SC8562", "充电泵", "secondary", "OLD-driver", "ALTERNATE"]) {
      fireEvent.change(search, { target: { value } });
      expect(screen.getByRole("option", { name: /充电泵/ })).toBeVisible();
    }
    await user.click(screen.getByRole("option", { name: /充电泵/ }));
    expect(screen.getByLabelText("已发布主体")).toHaveAttribute("data-value", CATALOG_SUBJECT_ID);
  });

  it("retains exact mixed array constraints from draft through preview and rejects stale publication", async () => {
    const user = userEvent.setup();
    const { createProposal, createCandidate } = renderDialog({ actor: "org-admin" });
    await fillSupportedDefinition(user);
    const fill = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
    fill("属性键", "gpio_int");
    fill("简述", "中断脚");
    await selectControlOption(screen.getByLabelText("取值形状"), "array");
    await selectControlOption(screen.getByLabelText("数组元素类型"), "mixed");
    expect(screen.getByRole("button", { name: "预览发布" })).toBeDisabled();
    fill("元素类型说明", "引脚引用、编号和标志");
    fill("最少项数", "4");
    fill("最多项数", "3");
    expect(screen.getByRole("button", { name: "保存草稿" })).toBeDisabled();
    fill("最少项数", "3");
    fill(publicationCopy.examples, "gpio_int = <&gpio28 5>;");
    await user.click(screen.getByRole("button", { name: "保存草稿" }));
    expect(createProposal).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toHaveTextContent("示例不符合");
    fill(publicationCopy.examples, "gpio_int = <&gpio28 5 0>;");
    const content = { description: "中断脚", examples: [["&gpio28", 5, 0]],
      valueSchema: { type: "array", minItems: 3, maxItems: 3, items: { description: "引脚引用、编号和标志" } } };
    await user.click(screen.getByRole("button", { name: "保存草稿" }));
    expect(await screen.findByText(publicationCopy.draftSaved)).toBeVisible();
    expect(createProposal.mock.calls[0]?.[0].requestedChange.content).toMatchObject(content);
    await user.click(screen.getByRole("button", { name: "预览发布" }));
    await confirm("确认预览");
    expect(createCandidate.mock.calls[0]?.[0].changeSet?.[0]).toMatchObject({ content });
    fill("最多项数", "4");
    expect(screen.getByRole("button", { name: "发布到目录" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "重新预览" })).toBeEnabled();
  });

  it("recovers only personal drafts on this release and preserves nested bounds and documentation", async () => {
    const user = userEvent.setup();
    const draft = { ...catalogProposal, status: "draft" as const, submittedByPersonId: CATALOG_AUTHOR_PERSON_ID,
      base: { catalogReleaseId: CATALOG_RELEASE_ID, definitionId: null, definitionRevisionId: null },
      requestedChange: { kind: "create-definition", subjectId: CATALOG_SUBJECT_ID, propertyKey: "matrix", reason: "新增",
        content: { displayName: "矩阵", description: "负载", documentation: "工程说明", supportsDtsHotReload: true,
          valueSchema: { type: "array", items: { type: "array", minItems: 2, items: { type: "integer", minimum: -40 } } } } } };
    renderDialog({ actor: "org-admin", prepare: ports => {
      vi.spyOn(ports.governance, "listProposals").mockResolvedValue({ items: [draft,
        { ...draft, id: "other", submittedByPersonId: "other" },
        { ...draft, id: "outside", organizationId: "different" },
        { ...draft, id: "old", base: { ...draft.base, catalogReleaseId: "old" } }],
        totalCount: 4, hasMore: false, nextCursor: null, catalogReleaseId: CATALOG_RELEASE_ID });
    } });
    await user.click(await screen.findByRole("button", { name: "恢复草稿" }));
    await user.click(await screen.findByLabelText("恢复新增定义草稿"));
    expect(screen.getAllByRole("option")).toHaveLength(1);
    await user.click(screen.getByRole("option", { name: /矩阵/ }));
    expect(screen.getByLabelText("第 2 层最少项数")).toHaveValue("2");
    expect(screen.getByLabelText("元素最小值")).toHaveValue("-40");
    expect(screen.getByLabelText("简述")).toHaveValue("负载");
    expect(screen.getByLabelText("支持 DTS 热重载")).toBeChecked();
    expect(screen.getByLabelText("变更说明")).toHaveValue("新增");
  });

  it("creates a child node from a driver context through the existing draft and preview flow", async () => {
    const { createCandidate, createProposal } = renderDialog({ actor: "org-admin", intent: "create-subject",
      initialOwnerSubjectId: CATALOG_SUBJECT_ID });
    const user = userEvent.setup();
    await waitFor(() => expect(screen.getByLabelText("所属驱动")).toHaveTextContent(registeredSubject.canonicalName));
    expect(screen.getByLabelText("主体类型")).toBeDisabled();
    await user.type(screen.getByLabelText("节点名称"), "battery_checker");
    await user.type(screen.getByLabelText("变更说明"), "为所属驱动新增子节点类型");
    await user.click(screen.getByRole("button", { name: "保存草稿" }));
    await waitFor(() => expect(createProposal).toHaveBeenCalledWith(expect.objectContaining({ requestedChange: {
      kind: "create-subject", changeSet: [expect.objectContaining({ kind: "node-type", ownerSubjectId: CATALOG_SUBJECT_ID })]
    } }), expect.anything()));
    await user.click(screen.getByRole("button", { name: "预览发布" }));
    await confirm("确认预览");
    await waitFor(() => expect(createCandidate).toHaveBeenCalledWith(expect.objectContaining({
      changeSet: [expect.objectContaining({ kind: "node-type", ownerSubjectId: CATALOG_SUBJECT_ID })]
    }), expect.anything()));
  });

  it("blocks saving and previewing when the context driver is unavailable", async () => {
    const { createCandidate, createProposal } = renderDialog({ actor: "org-admin", intent: "create-subject",
      initialOwnerSubjectId: retiredSubject.id, prepare: (ports) => {
        vi.spyOn(ports.catalog, "listSubjects").mockResolvedValue({ items: [retiredSubject], totalCount: 1,
          hasMore: false, nextCursor: null, catalogReleaseId: CATALOG_RELEASE_ID });
      } });
    const user = userEvent.setup();
    await screen.findByText("所选驱动当前不可编写，请重新选择有效驱动。");
    await user.type(screen.getByLabelText("节点名称"), "battery_checker");
    await user.type(screen.getByLabelText("变更说明"), "新增子节点类型");
    expect(screen.getByRole("button", { name: "保存草稿" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "预览发布" })).toBeDisabled();
    expect(createCandidate).not.toHaveBeenCalled();
    expect(createProposal).not.toHaveBeenCalled();
  });

  it("does not publish a child under an organization-only driver correction", async () => {
    const { createCandidate, createProposal } = renderDialog({ actor: "org-admin", intent: "create-subject",
      initialOwnerSubjectId: CATALOG_SUBJECT_ID, prepare: (ports) => {
        vi.spyOn(ports.catalog, "listSubjects").mockResolvedValue({ items: [{ ...registeredSubject, canonicalType: "node-type" }], totalCount: 1,
          hasMore: false, nextCursor: null, catalogReleaseId: CATALOG_RELEASE_ID });
      } });
    await screen.findByText("所选驱动当前不可编写，请重新选择有效驱动。");
    expect(screen.getByRole("button", { name: "保存草稿" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "预览发布" })).toBeDisabled();
    expect(createCandidate).not.toHaveBeenCalled();
    expect(createProposal).not.toHaveBeenCalled();
  });

  it("offers the driver selector in the generic new-node form", async () => {
    const { createCandidate } = renderDialog({ actor: "org-admin", intent: "create-subject" });
    const user = userEvent.setup();
    await selectControlOption(await screen.findByLabelText("主体类型"), "node-type");
    await selectControlOption(screen.getByLabelText("所属驱动"), CATALOG_SUBJECT_ID);
    await user.type(screen.getByLabelText("节点名称"), "battery_checker");
    await user.click(screen.getByRole("button", { name: "预览发布" }));
    await confirm("确认预览");
    await waitFor(() => expect(createCandidate).toHaveBeenCalledWith(expect.objectContaining({
      changeSet: [expect.objectContaining({ kind: "node-type", ownerSubjectId: CATALOG_SUBJECT_ID })]
    }), expect.anything()));
  });

  it("explains duplicate definitions and preserves the draft without offering publication", async () => {
    const { publish } = renderDialog({ prepare: (ports) => {
      vi.mocked(ports.catalog.createPublicationCandidate).mockRejectedValue(catalogApiFailure("definition-already-exists"));
    } });
    const user = userEvent.setup();
    await fillSupportedDefinition(user);
    await user.click(screen.getByRole("button", { name: "预览发布" }));
    await confirm("确认预览");
    expect(await screen.findByText("该主体下已存在同名参数定义，请在目录中找到已有定义进行修改。输入已保留。")).toBeVisible();
    expect(screen.getByLabelText("属性键")).toHaveValue("iin_hold");
    expect(screen.getByLabelText("显示名称")).toHaveValue("保持电流");
    expect(screen.getByLabelText("说明")).toHaveValue("最小保持电流。");
    expect(screen.queryByRole("button", { name: "发布到目录" })).not.toBeInTheDocument();
    expect(publish).not.toHaveBeenCalled();
  });

  it.each(["active", "active-superseded"] as const)(
    "refreshes the host release pin exactly once after %s publication",
    async (publicationOutcome) => {
      const { completed, refreshed } = renderDialog({ actor: "org-admin", publicationOutcome });
      const user = userEvent.setup();
      await fillSupportedDefinition(user);
      await user.click(screen.getByRole("button", { name: "预览发布" }));
      await confirm("确认预览");
      await user.click(await screen.findByRole("button", { name: "发布到目录" }));
      await confirm("确认发布");
      await waitFor(() => expect(refreshed).toHaveBeenCalledTimes(1));
      expect(completed).toHaveBeenCalledTimes(1);
    }
  );

  it("refreshes the host release pin when a queued publication becomes active", async () => {
    const { ports, completed, refreshed } = renderDialog({ actor: "org-admin", publicationOutcome: "queued" });
    vi.spyOn(ports.catalog, "getPublication").mockResolvedValue({
      item: { ...catalogPublicationJob, status: "active", effective: true, isCurrent: true, currentness: "active" }
    });
    const user = userEvent.setup();
    await fillSupportedDefinition(user);
    await user.click(screen.getByRole("button", { name: "预览发布" }));
    await confirm("确认预览");
    await user.click(await screen.findByRole("button", { name: "发布到目录" }));
    await confirm("确认发布");
    await waitFor(() => expect(refreshed).toHaveBeenCalledTimes(1));
    expect(completed).toHaveBeenCalledTimes(1);
  });

  it("does not call its own successful activation a stale preview after the Catalog refreshes", async () => {
    const { changeRelease, ports } = renderDialog({ actor: "org-admin", publicationOutcome: "active" });
    const user = userEvent.setup();
    await fillSupportedDefinition(user);
    await user.click(screen.getByRole("button", { name: "预览发布" }));
    await confirm("确认预览");
    await user.click(await screen.findByRole("button", { name: "发布到目录" }));
    await confirm("确认发布");
    await screen.findByText(/目录发布已生效/);
    vi.spyOn(ports.catalog, "listSubjects").mockResolvedValue({ items: [], totalCount: 0,
      hasMore: false, nextCursor: null, catalogReleaseId: "crel_after_publication" });
    changeRelease("crel_after_publication");
    await waitFor(() => expect(screen.queryByText(/正文已修改，旧预览已作废/)).not.toBeInTheDocument());
    expect(screen.queryByLabelText("发布预览")).not.toBeInTheDocument();
  });

  it("creates a configuration schema using an explicit governed identity without driver facts", async () => {
    const { createCandidate } = renderDialog({ actor: "org-admin", intent: "create-subject" });
    await selectControlOption(await screen.findByLabelText("主体类型"), "configuration-schema");
    await userEvent.setup().type(screen.getByLabelText("配置规范标识"), "wiseeff.power-profile");
    expect(screen.queryByLabelText("驱动性质")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("实例基数")).not.toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole("button", { name: "预览发布" }));
    await confirm("确认预览");
    await waitFor(() => expect(createCandidate).toHaveBeenCalledWith({ changeSet: [{
      op: "create-subject", kind: "configuration-schema", canonicalKey: "configuration-schema:wiseeff.power-profile",
      selector: { kind: "configuration-schema-id", value: "wiseeff.power-profile" },
    }] }, expect.anything()));
    expect(screen.queryByText(/新驱动可能改变节点类型回退匹配/)).not.toBeInTheDocument();
  });

  it("creates a standalone subject without parameter fields or a second creation mode", async () => {
    const { createCandidate, createProposal } = renderDialog({ actor: "org-admin", intent: "create-subject" });
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText("compatible 标识"), "acme,declaration-only");
    expect(screen.queryByLabelText("属性键")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("显示名称")).not.toBeInTheDocument();
    expect(screen.queryByRole("radio")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "预览发布" })).toBeDisabled();
    await selectControlOption(screen.getByLabelText("驱动性质"), "physical-device");
    await selectControlOption(screen.getByLabelText("实例基数"), "multiple");
    await user.type(screen.getByLabelText("变更说明"), "登记设备声明");
    await user.click(screen.getByRole("button", { name: "保存草稿" }));
    await waitFor(() => expect(createProposal).toHaveBeenCalledWith(expect.objectContaining({ requestedChange: {
      kind: "create-subject", changeSet: [{
        op: "create-subject", kind: "driver", canonicalKey: "driver:acme,declaration-only",
        selector: { kind: "driver-compatible", value: "acme,declaration-only" },
        nature: "physical-device", cardinality: "multiple",
      }],
    } }), expect.anything()));
    await user.click(screen.getByRole("button", { name: "预览发布" }));
    await confirm("确认预览");
    await waitFor(() => expect(createCandidate).toHaveBeenCalledWith(expect.objectContaining({ changeSet: [{
      op: "create-subject", kind: "driver", canonicalKey: "driver:acme,declaration-only",
      selector: { kind: "driver-compatible", value: "acme,declaration-only" },
      nature: "physical-device", cardinality: "multiple",
    }] }), expect.anything()));
    expect(screen.getByLabelText("发布预览")).toHaveTextContent("高");
  });

  it("keeps creation separate from editing and has no permanent evidence refresh action", async () => {
    renderDialog();
    await screen.findByLabelText("已发布主体");
    expect(screen.queryByRole("radio")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "刷新证据" })).not.toBeInTheDocument();
  });

  it("retries a failed subject load without discarding entered fields", async () => {
    renderDialog({ prepare: (ports) => {
      const read = ports.catalog.listSubjects.bind(ports.catalog);
      vi.spyOn(ports.catalog, "listSubjects").mockRejectedValueOnce(new Error("offline")).mockImplementation(read);
    } });
    const user = userEvent.setup();
    await screen.findByText("主体列表加载失败，请稍后重试。");
    await user.type(screen.getByLabelText("显示名称"), "重试时保留");
    await user.click(screen.getByRole("button", { name: "重试" }));
    await waitFor(() => expect(screen.queryByText("主体列表加载失败，请稍后重试。")).not.toBeInTheDocument());
    await selectControlOption(screen.getByLabelText("已发布主体"), CATALOG_SUBJECT_ID);
    expect(screen.getByLabelText("显示名称")).toHaveValue("重试时保留");
  });
  it("only offers active owners with writable registration and does not fetch existing definitions", async () => {
    const { ports } = renderDialog({ prepare: (ports) => {
      const owner = { ...retiredSubject, id: "retired-owner", canonicalName: "退役主体" };
      const registrationRetired = { ...registeredSubject, id: "retired-registration-owner", canonicalName: "退役登记主体", registration: { status: "retired" as const, id: "registration-retired" } };
      vi.spyOn(ports.catalog, "listSubjects").mockResolvedValue({ items: [registeredSubject, owner, registrationRetired], totalCount: 3, hasMore: false, nextCursor: null, catalogReleaseId: CATALOG_RELEASE_ID });
      vi.spyOn(ports.catalog, "listDefinitions");
    } });
    const user = userEvent.setup();
    await user.click(await screen.findByLabelText("已发布主体"));
    expect(await screen.findByRole("dialog", { name: "已发布主体选项" })).toHaveClass("select-menu--modal");
    expect(screen.queryByRole("option", { name: "退役主体" })).not.toBeInTheDocument();
    expect(screen.queryByRole("option", { name: "退役登记主体" })).not.toBeInTheDocument();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("radio", { name: "修订定义" })).not.toBeInTheDocument();
    expect(ports.catalog.listDefinitions).not.toHaveBeenCalled();
  });

  it("allows creating a new subject when the current directory has no subjects", async () => {
    const { createCandidate } = renderDialog({ intent: "create-subject", prepare: (ports) => {
      const page = { items: [], totalCount: 0, hasMore: false, nextCursor: null, catalogReleaseId: CATALOG_RELEASE_ID };
      vi.spyOn(ports.catalog, "listSubjects").mockResolvedValue(page);
      vi.spyOn(ports.catalog, "listDefinitions").mockResolvedValue(page);
    } });
    const user = userEvent.setup();
    await screen.findByLabelText("compatible 标识");
    await user.type(screen.getByLabelText("compatible 标识"), "vendor,new");
    await selectControlOption(screen.getByLabelText("驱动性质"), "physical-device");
    await selectControlOption(screen.getByLabelText("实例基数"), "multiple");
    await user.click(screen.getByRole("button", { name: "预览发布" }));
    await confirm("确认预览");
    await waitFor(() => expect(createCandidate).toHaveBeenCalledOnce());
  });

  it("allows creating a definition under an active unregistered owner", async () => {
    const { createCandidate } = renderDialog({ prepare: (ports) => {
      vi.spyOn(ports.catalog, "listSubjects").mockResolvedValue({ items: [unregisteredSubject], totalCount: 1, hasMore: false, nextCursor: null, catalogReleaseId: CATALOG_RELEASE_ID });
      vi.spyOn(ports.catalog, "listDefinitions").mockResolvedValue({ items: [{ ...activeDefinition, registration: { status: "unregistered" } }], totalCount: 1, hasMore: false, nextCursor: null, catalogReleaseId: CATALOG_RELEASE_ID });
    } });
    const user = userEvent.setup();
    await fillSupportedDefinition(user);
    await user.click(screen.getByRole("button", { name: "预览发布" }));
    await confirm("确认预览");
    await waitFor(() => expect(createCandidate).toHaveBeenCalledOnce());
  });

  it.each(["create-definition", "revise-definition"] as const)("blocks restored %s writes without converting the stored task", async (mode) => {
    window.localStorage.setItem(PUBLICATION_JOB_STORAGE_KEY, JSON.stringify({
      jobId: "job-restored", candidateId: "candidate-restored", catalogReleaseId: CATALOG_RELEASE_ID,
      userId: CATALOG_AUTHOR_PERSON_ID, organizationId: CATALOG_ORGANIZATION_ID, idempotencyKey: "restored",
      draft: { ...emptyPublicationDraft(), mode, subjectId: retiredSubject.id, definitionId: activeDefinition.id, propertyKey: "old-key", displayName: "保留的显示名", reason: "恢复的草稿" }
    }));
    const { createCandidate, publish } = renderDialog({ prepare: (ports) => {
      vi.spyOn(ports.catalog, "listSubjects").mockResolvedValue({ items: [retiredSubject], totalCount: 1, hasMore: false, nextCursor: null, catalogReleaseId: CATALOG_RELEASE_ID });
      vi.mocked(ports.catalog.getPublication).mockResolvedValue({ item: { id: "job-restored", candidateId: "candidate-restored", status: "cancelled", attemptCount: 0, effective: false, isCurrent: false, currentness: null, failure: null } });
    } });
    if (mode === "create-definition") {
      expect(await screen.findByDisplayValue("保留的显示名")).toBeVisible();
      expect(await screen.findByText(/请重新选择有效/)).toBeVisible();
      expect(screen.getByLabelText("已发布主体")).toHaveAttribute("data-value", retiredSubject.id);
      expect(screen.getByRole("button", { name: "重新预览" })).toBeDisabled();
      await waitFor(() => expect(screen.getByRole("button", { name: "发布到目录" })).toBeDisabled());
    } else {
      await screen.findByRole("dialog", { name: "历史发布任务" });
      expect(screen.getByText(/此处仅跟踪已有发布任务/)).toBeVisible();
      expect(screen.queryByLabelText("属性键")).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "预览发布" })).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "发布到目录" })).not.toBeInTheDocument();
      expect(screen.queryByText(publicationCopy.authorRequired)).not.toBeInTheDocument();
    }
    expect(createCandidate).not.toHaveBeenCalled();
    expect(publish).not.toHaveBeenCalled();
    expect(screen.queryByLabelText("发布预览")).not.toBeInTheDocument();
    if (mode === "revise-definition") {
      await userEvent.click(await screen.findByRole("button", { name: "结束跟踪并开始新增" }));
      expect(await screen.findByRole("dialog", { name: "向已发布主体新增定义" })).toBeVisible();
      expect(screen.getByLabelText("属性键")).toHaveValue("");
      expect(window.localStorage.getItem(PUBLICATION_JOB_STORAGE_KEY)).toBeNull();
      expect(createCandidate).not.toHaveBeenCalled();
      expect(publish).not.toHaveBeenCalled();
    }
  });

  it("includes subjects beyond the first API page", async () => {
    const { ports } = renderDialog({ paginate: true });
    await selectControlOption(await screen.findByLabelText("已发布主体"), "subject-last-page");
    expect(screen.getByLabelText("已发布主体")).toHaveAttribute("data-value", "subject-last-page");
    expect(ports.catalog.listSubjects).toHaveBeenCalledWith(expect.objectContaining({ cursor: "subjects-page-2" }));
    expect(ports.catalog.listDefinitions).not.toHaveBeenCalled();
  });
  it("completes a new publication after finishing a successful legacy revision task", async () => {
    window.localStorage.setItem(PUBLICATION_JOB_STORAGE_KEY, JSON.stringify({
      jobId: "job-old", candidateId: "candidate-old", catalogReleaseId: CATALOG_RELEASE_ID,
      userId: CATALOG_AUTHOR_PERSON_ID, organizationId: CATALOG_ORGANIZATION_ID, idempotencyKey: "old",
      draft: { ...emptyPublicationDraft(), mode: "revise-definition", definitionId: activeDefinition.id }
    }));
    const { completed } = renderDialog({ publicationOutcome: "active", prepare: (ports) => {
      vi.mocked(ports.catalog.getPublication).mockResolvedValue({ item: {
        id: "job-old", candidateId: "candidate-old", status: "active", attemptCount: 1,
        effective: true, isCurrent: true, currentness: "active", failure: null
      } });
    } });
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "结束跟踪并开始新增" }));
    await fillSupportedDefinition(user);
    await user.click(screen.getByRole("button", { name: "预览发布" }));
    await confirm("确认预览");
    await user.click(await screen.findByRole("button", { name: "发布到目录" }));
    await confirm("确认发布");
    await waitFor(() => expect(completed).toHaveBeenCalledTimes(2));
    expect(window.localStorage.getItem(PUBLICATION_JOB_STORAGE_KEY)).toBeNull();
  });
  afterEach(() => {
    cleanup();
    window.localStorage.removeItem(PUBLICATION_JOB_STORAGE_KEY);
  });

  it("hides publish without catalog:publish and does not offer digest or git inputs", async () => {
    renderDialog({ actor: "org-admin", permissions: ["catalog:author"] });
    expect(await screen.findByRole("dialog", { name: "向已发布主体新增定义" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "发布到目录" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "保存草稿" })).toBeVisible();
    expect(screen.queryByLabelText(/摘要|仓库|Git|digest|release version|内部编号/i)).not.toBeInTheDocument();
    expect(screen.getByText("此处编写共享参数规范，项目取值在项目工作台修改。")).toBeVisible();
  });

  it("saves a draft through existing Proposal resources then previews a typed ChangeSet", async () => {
    const { createProposal, createCandidate } = renderDialog({
      actor: "org-admin",
      permissions: ["catalog:author", "catalog:publish"]
    });
    const user = userEvent.setup();
    await fillSupportedDefinition(user);
    await user.click(screen.getByRole("button", { name: "保存草稿" }));
    await waitFor(() => expect(createProposal).toHaveBeenCalledTimes(1));
    expect(createProposal.mock.calls[0]?.[0]).toMatchObject({
      requestedChange: { kind: "create-definition", propertyKey: "iin_hold" }
    });
    await user.click(screen.getByRole("button", { name: "预览发布" }));
    await confirm("确认预览");
    await waitFor(() => expect(createCandidate).toHaveBeenCalledTimes(1));
    expect(createCandidate).toHaveBeenCalledWith(
      expect.objectContaining({
        changeSet: [
          expect.objectContaining({
            op: "create-definition",
            subjectId: CATALOG_SUBJECT_ID,
            propertyKey: "iin_hold"
          })
        ]
      }),
      { catalogReleaseId: CATALOG_RELEASE_ID }
    );
    expect(await screen.findByText("低风险变更可由具备发布或高风险复核权限的人员确认。")).toBeVisible();
    expect(screen.getByLabelText("发布预览")).toHaveTextContent("新增定义");
  });

  it("ignores a late publish after switching organizations and returning to the original one", async () => {
    const { publish, changeOrganization, getPublication, completed, refreshed } = renderDialog();
    let resolve!: (response: { item: typeof catalogPublicationJob }) => void;
    publish.mockImplementationOnce(() => new Promise(done => { resolve = done; }));
    const user = userEvent.setup();
    await fillSupportedDefinition(user);
    await user.click(screen.getByRole("button", { name: "预览发布" }));
    await confirm("确认预览");
    await screen.findByLabelText("发布预览");
    await user.click(screen.getByRole("button", { name: "发布到目录" }));
    await confirm("确认发布");
    await waitFor(() => expect(publish).toHaveBeenCalledTimes(1));

    changeOrganization("org_other");
    changeOrganization(CATALOG_ORGANIZATION_ID);
    const otherJob = JSON.stringify({ userId: CATALOG_AUTHOR_PERSON_ID, organizationId: "org_other",
      jobId: "other-job", candidateId: "other-candidate", catalogReleaseId: CATALOG_RELEASE_ID,
      draft: emptyPublicationDraft(), idempotencyKey: "other-key" });
    window.localStorage.setItem(PUBLICATION_JOB_STORAGE_KEY, otherJob);
    await act(async () => resolve({ item: catalogPublicationJob }));
    expect(window.localStorage.getItem(PUBLICATION_JOB_STORAGE_KEY)).toBe(otherJob);
    expect(getPublication).not.toHaveBeenCalled();
    expect(completed).not.toHaveBeenCalled();
    expect(refreshed).not.toHaveBeenCalled();
  });

  it("publishes once with idempotencyKey and shows queued processing", async () => {
    const { publish } = renderDialog({ createIdempotencyKey: () => "pub-once" });
    const user = userEvent.setup();
    await fillSupportedDefinition(user);
    await user.click(screen.getByRole("button", { name: "预览发布" }));
    await confirm("确认预览");
    await screen.findByLabelText("发布预览");
    await user.click(screen.getByRole("button", { name: "发布到目录" }));
    await confirm("确认发布");
    await waitFor(() => expect(publish).toHaveBeenCalledTimes(1));
    expect(publish.mock.calls[0]?.[1]).toEqual({ idempotencyKey: "pub-once" });
    expect(await screen.findByText(/发布已入队/)).toBeVisible();
    await user.click(screen.getByRole("button", { name: "发布到目录" }));
    expect(publish).toHaveBeenCalledTimes(1);
  });

  it.each([
    { permission: "catalog:publish", canConfirm: false },
    { permission: "catalog:review-high-risk", canConfirm: true }
  ])("controls high-risk confirmation with $permission", async ({ permission, canConfirm }) => {
    const { createCandidate } = renderDialog({ permissions: ["catalog:author", permission] });
    createCandidate.mockResolvedValueOnce({ item: { ...catalogPublicationCandidate, riskClass: "high" } });
    const user = userEvent.setup();
    await fillSupportedDefinition(user);
    await user.click(screen.getByRole("button", { name: "预览发布" }));
    await confirm("确认预览");
    await screen.findByLabelText("发布预览");
    const submit = screen.queryByRole("button", { name: "发布到目录" });
    if (canConfirm) expect(submit).toBeVisible();
    else expect(submit).not.toBeInTheDocument();
  });

  it("renders active-superseded as historical success", async () => {
    renderDialog({ publicationOutcome: "active-superseded" });
    const user = userEvent.setup();
    await fillSupportedDefinition(user);
    await user.click(screen.getByRole("button", { name: "预览发布" }));
    await confirm("确认预览");
    await user.click(await screen.findByRole("button", { name: "发布到目录" }));
    await confirm("确认发布");
    expect(await screen.findByText(/曾经成功/)).toBeVisible();
    expect(screen.getByText(/曾经成功/).closest("[data-tone]")).toHaveAttribute("data-tone", "success");
  });

  it("keeps the filled definition after needs-rebase", async () => {
    renderDialog({ publicationOutcome: "needs-rebase" });
    const user = userEvent.setup();
    await fillSupportedDefinition(user);
    await user.click(screen.getByRole("button", { name: "预览发布" }));
    await confirm("确认预览");
    await user.click(await screen.findByRole("button", { name: "发布到目录" }));
    await confirm("确认发布");
    expect(await screen.findByRole("button", { name: "重新预览" })).toBeVisible();
    expect(screen.getByLabelText("属性键")).toHaveValue("iin_hold");
    expect(screen.getByLabelText("显示名称")).toHaveValue("保持电流");
  });

  it("blocks republish after needs-rebase until a new candidate and idempotency key exist", async () => {
    let keySerial = 0;
    const { createCandidate, publish } = renderDialog({
      publicationOutcome: "needs-rebase",
      createIdempotencyKey: () => `key-${++keySerial}`
    });
    const user = userEvent.setup();
    await fillSupportedDefinition(user);
    await user.click(screen.getByRole("button", { name: "预览发布" }));
    await confirm("确认预览");
    await user.click(await screen.findByRole("button", { name: "发布到目录" }));
    await confirm("确认发布");
    await waitFor(() => expect(publish).toHaveBeenCalledTimes(1));
    expect(publish.mock.calls[0]?.[1]).toEqual({ idempotencyKey: "key-1" });
    expect(await screen.findByRole("button", { name: "发布到目录" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "重新预览" })).toBeEnabled();
    await user.click(screen.getByRole("button", { name: "重新预览" }));
    await confirm("确认预览");
    await waitFor(() => expect(createCandidate).toHaveBeenCalledTimes(2));
    const firstCandidate = await createCandidate.mock.results[0]?.value;
    const secondCandidate = await createCandidate.mock.results[1]?.value;
    expect(firstCandidate.item.id).not.toBe(secondCandidate.item.id);
    await user.click(await screen.findByRole("button", { name: "发布到目录" }));
    await confirm("确认发布");
    await waitFor(() => expect(publish).toHaveBeenCalledTimes(2));
    expect(publish.mock.calls[1]?.[0]).not.toBe(publish.mock.calls[0]?.[0]);
    expect(publish.mock.calls[1]?.[1]).toEqual({ idempotencyKey: "key-2" });
  });

  it("blocks publish of a stale preview until the operator re-previews with a new key", async () => {
    let keySerial = 0;
    const { createCandidate, publish } = renderDialog({
      createIdempotencyKey: () => `stale-${++keySerial}`
    });
    const user = userEvent.setup();
    await fillSupportedDefinition(user);
    await user.click(screen.getByRole("button", { name: "预览发布" }));
    await confirm("确认预览");
    await screen.findByLabelText("发布预览");
    await user.type(screen.getByLabelText("说明"), "补充约束。");
    expect(await screen.findByRole("button", { name: "发布到目录" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "重新预览" })).toBeEnabled();
    await user.click(screen.getByRole("button", { name: "重新预览" }));
    await confirm("确认预览");
    await waitFor(() => expect(createCandidate).toHaveBeenCalledTimes(2));
    await user.click(await screen.findByRole("button", { name: "发布到目录" }));
    await confirm("确认发布");
    await waitFor(() => expect(publish).toHaveBeenCalledTimes(1));
    expect(publish.mock.calls[0]?.[1]).toEqual({ idempotencyKey: "stale-1" });
  });

  it("previews a new driver as high risk without a published subjectId", async () => {
    const { createCandidate } = renderDialog({
      intent: "create-subject",
      actor: "org-admin",
      permissions: ["catalog:author", "catalog:publish"]
    });
    const user = userEvent.setup();
    expect(await screen.findByRole("dialog", { name: "新增主体" })).toBeVisible();
    await selectControlOption(screen.getByLabelText("主体类型"), "driver");
    await user.type(screen.getByLabelText("compatible 标识"), "acme,aux");
    await selectControlOption(screen.getByLabelText("驱动性质"), "physical-device");
    await selectControlOption(screen.getByLabelText("实例基数"), "multiple");
    await user.click(screen.getByRole("button", { name: "预览发布" }));
    await confirm("确认预览");
    await waitFor(() => expect(createCandidate).toHaveBeenCalledTimes(1));
    const body = createCandidate.mock.calls[0]?.[0] as { changeSet: Array<Record<string, unknown>> };
    expect(body.changeSet[0]).toMatchObject({
      op: "create-subject",
      kind: "driver"
    });
    expect(JSON.stringify(body.changeSet[0])).not.toMatch(/csub_acme|subjectId/i);
    expect(await screen.findByText(/新驱动可能改变节点类型回退匹配/)).toBeVisible();
    expect(screen.getByLabelText("发布预览")).toHaveTextContent("高");
  });

  it.each(["active", "queued"] as const)("opens batch registration for the new subject after %s publication activates", async (publicationOutcome) => {
    const onBatchRegistration = vi.fn();
    const { ports } = renderDialog({
      intent: "create-subject",
      actor: "org-admin",
      permissions: ["catalog:author", "catalog:publish", "catalog:review-high-risk"],
      publicationOutcome,
      onBatchRegistration
    });
    const register = vi.spyOn(ports.governance, "createRegistration");
    if (publicationOutcome === "queued") vi.spyOn(ports.catalog, "getPublication").mockResolvedValue({
      item: { ...catalogPublicationJob, status: "active", effective: true, isCurrent: true, currentness: "active" }
    });
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText("compatible 标识"), "acme,aux");
    await selectControlOption(screen.getByLabelText("驱动性质"), "physical-device");
    await selectControlOption(screen.getByLabelText("实例基数"), "multiple");
    await user.click(screen.getByRole("button", { name: "预览发布" }));
    await confirm("确认预览");
    await user.click(await screen.findByRole("button", { name: "发布到目录" }));
    await confirm("确认发布");
    expect(await screen.findByText(/目录发布已生效/)).toBeVisible();
    expect(screen.queryByText("如需在本组织使用，请单独登记主体。")).not.toBeInTheDocument();
    expect(register).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "前往批量登记" }));
    expect(onBatchRegistration).toHaveBeenCalledWith("csub_new_1");
    expect(register).not.toHaveBeenCalled();
  });

  it.each(["active", "unregistered"] as const)("hands off only an unregistered parent after owned-child publication (%s)", async (status) => {
    const onBatchRegistration = vi.fn();
    renderDialog({ intent: "create-subject", initialOwnerSubjectId: registeredSubject.id,
      actor: "org-admin", publicationOutcome: "active", onBatchRegistration,
      prepare: (ports) => { vi.spyOn(ports.catalog, "listSubjects").mockResolvedValue({
        items: [{ ...registeredSubject, registration: status === "active" ? registeredSubject.registration : { status: "unregistered" } }],
        totalCount: 1, hasMore: false, nextCursor: null, catalogReleaseId: CATALOG_RELEASE_ID }); } });
    await userEvent.type(await screen.findByLabelText("节点名称"), "battery_extra");
    await userEvent.click(screen.getByRole("button", { name: "预览发布" }));
    await confirm("确认预览");
    await userEvent.click(await screen.findByRole("button", { name: "发布到目录" }));
    await confirm("确认发布");
    expect(await screen.findByText(/子节点随所属驱动一同登记.*单独移除、恢复/)).toBeVisible();
    expect(screen.queryByRole("button", { name: "前往批量登记" })).not.toBeInTheDocument();
    if (status === "unregistered") {
      await userEvent.click(screen.getByRole("button", { name: "前往登记所属驱动" }));
      expect(onBatchRegistration).toHaveBeenCalledWith(registeredSubject.id);
    } else expect(onBatchRegistration).not.toHaveBeenCalled();
  });

  it("preserves the new subject for batch registration when a queued publication is reopened", async () => {
    const onBatchRegistration = vi.fn();
    const first = renderDialog({ intent: "create-subject", actor: "org-admin", publicationOutcome: "queued", onBatchRegistration,
      prepare: (ports) => { vi.spyOn(ports.catalog, "getPublication").mockResolvedValue({ item: { ...catalogPublicationJob,
        status: "queued", effective: false, isCurrent: false, currentness: null } }); } });
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText("compatible 标识"), "acme,restored");
    await selectControlOption(screen.getByLabelText("驱动性质"), "physical-device");
    await selectControlOption(screen.getByLabelText("实例基数"), "multiple");
    await user.click(screen.getByRole("button", { name: "预览发布" }));
    await confirm("确认预览");
    await user.click(await screen.findByRole("button", { name: "发布到目录" }));
    await confirm("确认发布");
    await waitFor(() => expect(window.localStorage.getItem(PUBLICATION_JOB_STORAGE_KEY)).not.toBeNull());
    expect(screen.queryByRole("button", { name: "前往批量登记" })).not.toBeInTheDocument();
    first.unmount();
    renderDialog({ intent: "create-subject", actor: "org-admin", onBatchRegistration,
      prepare: (ports) => { vi.spyOn(ports.catalog, "getPublication").mockResolvedValue({ item: { ...catalogPublicationJob,
        status: "active", effective: true, isCurrent: true, currentness: "active" } }); } });
    await user.click(await screen.findByRole("button", { name: "前往批量登记" }));
    expect(onBatchRegistration).toHaveBeenCalledWith("csub_new_1");
  });

  it("preserves fields and invalidates the previous preview when the directory version changes", async () => {
    const { changeRelease, createCandidate } = renderDialog({ prepare: (ports) => {
      vi.spyOn(ports.catalog, "listSubjects").mockImplementation(async (query) => ({
        items: [{ ...registeredSubject, membership: { ...registeredSubject.membership, catalogReleaseId: query?.catalogReleaseId ?? CATALOG_RELEASE_ID } }],
        totalCount: 1, hasMore: false, nextCursor: null, catalogReleaseId: query?.catalogReleaseId ?? CATALOG_RELEASE_ID
      }));
    } });
    const user = userEvent.setup();
    await fillSupportedDefinition(user);
    await user.click(screen.getByRole("button", { name: "预览发布" }));
    await confirm("确认预览");
    await screen.findByLabelText("发布预览");
    changeRelease("crel_newer");
    await waitFor(() => expect(screen.getByRole("button", { name: "发布到目录" })).toBeDisabled());
    expect(screen.getByLabelText("显示名称")).toHaveValue("保持电流");
    expect(screen.getByLabelText("属性键")).toHaveValue("iin_hold");
    expect(screen.getByRole("button", { name: "重新预览" })).toBeVisible();
    expect(createCandidate).toHaveBeenCalledTimes(1);
  });

  it("does not use unpublished-empty copy for a permission miss when published subjects exist", async () => {
    renderDialog({ permissions: [] });
    expect(await screen.findByRole("dialog", { name: "向已发布主体新增定义" })).toBeVisible();
    expect(screen.queryByText(publicationCopy.unpublishedEmpty)).not.toBeInTheDocument();
    expect(screen.getByText(publicationCopy.authorRequired)).toBeVisible();
    expect(screen.queryByLabelText("属性键")).not.toBeInTheDocument();
  });

  it("keeps input for policy-disabled and freeze refusals", async () => {
    const { unmount } = renderDialog({ publicationOutcome: "policy-disabled" });
    const user = userEvent.setup();
    await fillSupportedDefinition(user);
    await user.click(screen.getByRole("button", { name: "预览发布" }));
    await confirm("确认预览");
    expect(await screen.findByText(/策略已关闭/)).toBeVisible();
    expect(screen.getByLabelText("属性键")).toHaveValue("iin_hold");
    unmount();

    renderDialog({ publicationOutcome: "frozen" });
    const nextUser = userEvent.setup();
    await fillSupportedDefinition(nextUser);
    await nextUser.click(screen.getByRole("button", { name: "预览发布" }));
    await confirm("确认预览");
    expect(await screen.findByText(/冻结/)).toBeVisible();
    expect(screen.getByLabelText("显示名称")).toHaveValue("保持电流");
  });

  it("restores a saved job after reopen", async () => {
    window.localStorage.setItem(
      PUBLICATION_JOB_STORAGE_KEY,
      JSON.stringify({
        jobId: "cjob_01KPAGE_1",
        candidateId: "ccand_01KPAGE_1",
        catalogReleaseId: CATALOG_RELEASE_ID,
        userId: CATALOG_AUTHOR_PERSON_ID,
        organizationId: CATALOG_ORGANIZATION_ID,
        idempotencyKey: "pub-restore",
        draft: {
          subjectId: CATALOG_SUBJECT_ID,
          propertyKey: "iin_hold",
          displayName: "保持电流",
          documentation: "最小保持电流。",
          valueType: "integer",
          minimum: "0",
          maximum: "",
          unit: "mA",
          examples: "",
          reason: "恢复"
        }
      })
    );
    const ports = createMockCatalogPorts({ publicationOutcome: "queued" });
    vi.spyOn(ports.catalog, "getPublication").mockResolvedValue({
      item: {
        id: "cjob_01KPAGE_1",
        candidateId: "ccand_01KPAGE_1",
        status: "queued",
        attemptCount: 0,
        effective: false,
        isCurrent: false,
        currentness: null,
        failure: null
      }
    });
    render(
      <PublicationDialog
        open
        actor="user"
        sessionPermissions={["catalog:author", "catalog:publish"]}
        domainState={ready}
        catalog={ports.catalog}
        governance={ports.governance}
        catalogReleaseId={CATALOG_RELEASE_ID}
        currentPersonId={CATALOG_AUTHOR_PERSON_ID}
        organizationId={CATALOG_ORGANIZATION_ID}
        publicationSurface={{
          publicationEnabled: true,
          lowRiskSingleActorPublish: false,
          policyRevision: 1,
          frozen: false,
          adopted: true,
          currentReleaseId: CATALOG_RELEASE_ID,
          authoringAllowed: true,
          publishingAllowed: true,
          reviewHighRiskAllowed: false,
          blockers: []
        }}
        onOpenChange={vi.fn()}
      />
    );
    expect(await screen.findByLabelText("属性键")).toHaveValue("iin_hold");
    await waitFor(() => expect(ports.catalog.getPublication).toHaveBeenCalledWith("cjob_01KPAGE_1"));
    window.localStorage.removeItem(PUBLICATION_JOB_STORAGE_KEY);
  });
});

import { selectControlOption } from "@/test/selectControlOption";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";

import {
  CATALOG_ORGANIZATION_ID,
  CATALOG_RELEASE_ID,
  activeDefinition,
  readyCatalogDocument,
  registeredSubject,
  unregisteredSubject
} from "@/application/parameter-catalog/fixtures";
import { deriveCatalogDomainState } from "@/application/parameter-catalog/states";
import type { ParameterCatalogGovernanceRepository } from "@/application/ports/ParameterCatalogGovernanceRepository";
import type { ParameterCatalogRepository } from "@/application/ports/ParameterCatalogRepository";
import type { ParameterModule } from "@/domain/parameter-topology/moduleRegistry";
import type { CatalogListQuery } from "@/infrastructure/http/parameterCatalogDtos";
import { catalogApiFailure } from "@/application/parameter-catalog/errors";
import { createMockCatalogPorts } from "@/application/parameter-catalog/mockAdapter";
import { takeBatchRegistrationHandoff } from "@/features/parameter-catalog-governance/batchRegistrationHandoff";

import { CanonicalSubjectPlacementPanel } from "./CanonicalSubjectPlacementPanel";
import { ParameterModuleMappingPanel } from "@/components/parameter-topology/ParameterModuleMappingPanel";
import { createTestModuleRegistryRepository } from "@/test/harness";

const ready = deriveCatalogDomainState({ document: readyCatalogDocument });

function subject(
  overrides: Partial<typeof unregisteredSubject> & { id: string; canonicalName: string }
) {
  return {
    ...unregisteredSubject,
    ...overrides,
    membership: { ...unregisteredSubject.membership, status: "active" as const, catalogReleaseId: CATALOG_RELEASE_ID },
    registration: { status: "unregistered" as const },
    definitionCounts: { active: 1, deprecated: 0, retired: 0 }
  };
}

function module(id: string, name: string, kind: ParameterModule["kind"]): ParameterModule {
  return {
    id,
    name,
    parentId: null,
    sortOrder: 0,
    description: "",
    scope: "organization",
    importance: "medium",
    kind,
    origin: "curated",
    sourceKey: null,
    effectiveImportance: "medium",
    parameterCount: 0,
    definitionCount: 0
  };
}

function createPorts() {
  const driver = {
    ...registeredSubject,
    id: "subject-driver",
    canonicalName: "vendor,driver",
    registration: {
      ...registeredSubject.registration,
      status: "active" as const,
      id: "registration-driver",
      placement: {
        id: "placement-driver",
        displayName: "Driver A",
        parentPlacementId: null,
        moduleId: "issue897-driver-a"
      }
    }
  };
  const node = subject({
    id: "subject-node",
    type: "node-type",
    canonicalName: "vendor,node"
  });
  const configuration = subject({
    id: "subject-config",
    type: "configuration-schema",
    canonicalName: "vendor,configuration"
  });
  const secondDefinition = {
    ...activeDefinition,
    id: "definition-extra-119",
    propertyKey: "extra_119",
    subject: {
      ...activeDefinition.subject,
      id: driver.id,
      canonicalName: driver.canonicalName
    }
  };
  const subjectQueries: CatalogListQuery[] = [];
  const definitionQueries: CatalogListQuery[] = [];
  const listSubjects = vi.fn<ParameterCatalogRepository["listSubjects"]>(async (query?: CatalogListQuery) => {
    subjectQueries.push(query ?? {});
    if (query?.lifecycle === "retired") return { items: [], totalCount: 0, hasMore: false, nextCursor: null, catalogReleaseId: CATALOG_RELEASE_ID };
    if (query?.cursor === "subjects-2") {
      return {
        items: [configuration],
        totalCount: 3,
        hasMore: false,
        nextCursor: null,
        catalogReleaseId: CATALOG_RELEASE_ID
      };
    }
    return {
      items: [driver, node],
      totalCount: 3,
      hasMore: true,
      nextCursor: "subjects-2",
      catalogReleaseId: CATALOG_RELEASE_ID
    };
  });
  const listDefinitions = vi.fn(async (query?: CatalogListQuery) => {
    definitionQueries.push(query ?? {});
    if (query?.cursor === "definitions-2") {
      return {
        items: [secondDefinition],
        totalCount: 2,
        hasMore: false,
        nextCursor: null,
        catalogReleaseId: CATALOG_RELEASE_ID
      };
    }
    if (query?.subjectId === driver.id) {
      return {
        items: [
          {
            ...activeDefinition,
            subject: {
              ...activeDefinition.subject,
              id: driver.id,
              canonicalName: driver.canonicalName
            }
          }
        ],
        totalCount: 2,
        hasMore: true,
        nextCursor: "definitions-2",
        catalogReleaseId: CATALOG_RELEASE_ID
      };
    }
    return {
      items: [],
      totalCount: 0,
      hasMore: false,
      nextCursor: null,
      catalogReleaseId: CATALOG_RELEASE_ID
    };
  });
  const catalog = {
    getPublicationSurface: createMockCatalogPorts().catalog.getPublicationSurface,
    getCatalog: vi.fn(async () => readyCatalogDocument),
    listSubjects,
    listDefinitions
  } as unknown as ParameterCatalogRepository;
  const listRegistrations = vi.fn<ParameterCatalogGovernanceRepository["listRegistrations"]>(async () => ({
    items: [
      {
        id: "registration-driver",
        organizationId: CATALOG_ORGANIZATION_ID,
        subjectId: driver.id,
        status: "active" as const,
        method: "explicit" as const,
        placement: {
          id: "placement-driver",
          displayName: "Driver A",
          parentPlacementId: null,
          moduleId: "issue897-driver-a"
        },
        catalogReleaseId: CATALOG_RELEASE_ID
      }
    ],
    totalCount: 1,
    hasMore: false,
    nextCursor: null,
    catalogReleaseId: CATALOG_RELEASE_ID
  }));
  const createRegistration = vi.fn<ParameterCatalogGovernanceRepository["createRegistration"]>(async () => ({
    item: {
      id: "registration-node",
      organizationId: CATALOG_ORGANIZATION_ID,
      subjectId: node.id,
      status: "active" as const,
      method: "explicit" as const,
      placement: {
        id: "placement-node",
        displayName: "Node",
        parentPlacementId: null,
        moduleId: "issue897-node"
      },
      catalogReleaseId: CATALOG_RELEASE_ID
    }
  }));
  const getRegistration = vi.fn<ParameterCatalogGovernanceRepository["getRegistration"]>(async () => ({
    item: {
      id: "registration-driver",
      organizationId: CATALOG_ORGANIZATION_ID,
      subjectId: driver.id,
      status: "active" as const,
      method: "explicit" as const,
      placement: {
        id: "placement-driver",
        displayName: "Driver A",
        parentPlacementId: null,
        moduleId: "issue897-driver-a"
      },
      catalogReleaseId: CATALOG_RELEASE_ID,
      impact: { bindingCount: 1, projectCount: 1 }
    }
  }));
  const getPlacement = vi.fn<(...args: Parameters<ParameterCatalogGovernanceRepository["getPlacement"]>) => Promise<Awaited<ReturnType<ParameterCatalogGovernanceRepository["getPlacement"]>> & { etag: string }>>(async () => ({
    item: {
      id: "placement-driver",
      displayName: "Driver A",
      parentPlacementId: null,
      moduleId: "issue897-driver-a"
    },
    etag: "etag-driver"
  }));
  const updatePlacement = vi.fn<ParameterCatalogGovernanceRepository["updatePlacement"]>(async () => ({
    item: {
      id: "placement-driver",
      displayName: "Driver B",
      parentPlacementId: null,
      moduleId: "issue897-driver-b"
    },
    etag: "etag-driver-b"
  }));
  const governance = {
    listRegistrations,
    createRegistration,
    getRegistration,
    getPlacement,
    updatePlacement,
    getRegistrationRecognition: vi.fn<ParameterCatalogGovernanceRepository["getRegistrationRecognition"]>(async () => ({ item: {
      kind: "driver", recognitionSubjectId: driver.id, compatibles: [driver.canonicalName], driverNature: "physical-device",
      instanceCardinality: "multiple", nodeTypeName: null, overridden: false
    }, etag: "recognition-v1" }))
  } as unknown as ParameterCatalogGovernanceRepository;

  return {
    catalog,
    governance,
    listSubjects,
    listRegistrations,
    createRegistration,
    getRegistration,
    getPlacement,
    updatePlacement,
    subjectQueries,
    definitionQueries,
    modules: [
      module("issue897-driver-a", "Driver A", "business"),
      module("issue897-driver-b", "Driver B", "business"),
      module("issue897-node", "Node", "node-type"),
      module("issue897-config", "Configuration", "business")
    ]
  };
}

async function openPlacementEditor(name: string, kind = "主体") {
  await userEvent.click(await screen.findByRole("button", { name: `编辑${kind}：${name}` }));
  await userEvent.click(screen.getByRole("tab", { name: "归属" }));
}

describe("CanonicalSubjectPlacementPanel", () => {
  it("includes pending child nodes but keeps retired subjects and registered subjects with an unset module out of the pending group", async () => {
    const ports = createPorts();
    const pendingChild = { ...unregisteredSubject, type: "node-type" as const, ownerSubjectId: "owner" };
    const retiredRegistration = { ...registeredSubject, id: "stopped", registration: { status: "retired" as const, id: "reg-stopped" } };
    const unset = { ...registeredSubject, id: "unset", canonicalName: "vendor,unassigned-driver", registration: { status: "active" as const, id: "reg-unset",
      placement: { id: "placement-unset", displayName: "unset", parentPlacementId: null } } };
    const retiredSubject = { ...unregisteredSubject, id: "retired", membership: { ...unregisteredSubject.membership, status: "retired" as const } };
    const items = [pendingChild, retiredRegistration, unset, retiredSubject];
    ports.listSubjects.mockResolvedValue({ items, totalCount: items.length, hasMore: false, nextCursor: null, catalogReleaseId: CATALOG_RELEASE_ID });
    const onTreeSubjectsChange = vi.fn();
    render(<CanonicalSubjectPlacementPanel {...ports} organizationId={CATALOG_ORGANIZATION_ID} actor="org-admin" canAdmin
      modules={ports.modules} onTreeSubjectsChange={onTreeSubjectsChange} />);
    await waitFor(() => expect(onTreeSubjectsChange).toHaveBeenLastCalledWith([
      expect.objectContaining({ id: pendingChild.id, moduleId: null, ownerSubjectId: "owner" })
    ]));
    const row = await screen.findByRole("listitem", { name: `${pendingChild.canonicalName}（节点类型）` });
    expect(within(row).getByText("未登记")).toBeVisible();
    expect(within(row).getByText("归属：—")).toBeVisible();
    const registered = screen.getByRole("listitem", { name: `${unset.canonicalName}（驱动）` });
    expect(within(registered).getByText("已登记")).toBeVisible();
    expect(within(registered).getByText("归属：未分配模块")).toBeVisible();
    expect(within(row).queryByRole("button", { name: /登记主体/ })).not.toBeInTheDocument();
  });

  it("navigates pending subjects from every page and moves a newly registered subject into its module on refresh", async () => {
    const ports = createPorts();
    const repository = createTestModuleRegistryRepository({
      getRegistry: vi.fn().mockResolvedValue({ modules: ports.modules, mappings: [] })
    });
    const onNavigate = vi.fn();
    render(<ParameterModuleMappingPanel canonicalEnabled canonicalCatalog={ports.catalog}
      canonicalGovernance={ports.governance} canonicalOrganizationId={CATALOG_ORGANIZATION_ID}
      repository={repository} search="?moduleId=issue897-driver-a&organizationId=org" onNavigate={onNavigate} />);
    const tree = await screen.findByRole("tree", { name: "模块归属树" });
    const toggle = await within(tree).findByRole("button", { name: "展开 待登记主体" });
    const pending = toggle.closest<HTMLElement>('[role="treeitem"]')!;
    await userEvent.click(toggle);
    expect(within(pending).getByText("2 个主体")).toBeVisible();
    expect(within(pending).queryByText("vendor,driver")).not.toBeInTheDocument();
    const fromSecondPage = within(pending).getByRole("button", { name: "查看主体：vendor,configuration" });
    await userEvent.click(fromSecondPage);
    const url = new URL(onNavigate.mock.lastCall![0], "http://localhost");
    expect(url.searchParams.has("moduleId")).toBe(false);
    expect(url.searchParams.get("organizationId")).toBe("org");
    expect(url.searchParams.get("selectedSubject")).toBe("subject-config");
    expect(await screen.findByRole("listitem", { name: "vendor,configuration（配置规范）" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "登记主体：vendor,configuration" })).not.toBeInTheDocument();
    await userEvent.keyboard("{ArrowLeft}");
    expect(pending).toHaveFocus();

    const registrations = await ports.listRegistrations(CATALOG_ORGANIZATION_ID);
    ports.listRegistrations.mockResolvedValue({ ...registrations, totalCount: 2, items: [
      ...registrations.items, { ...registrations.items[0]!, id: "reg-config", subjectId: "subject-config" }
    ] });
    await userEvent.click(screen.getByRole("button", { name: "刷新规范数据" }));
    await waitFor(() => expect(within(pending).queryByText("vendor,configuration")).not.toBeInTheDocument());
    const target = within(tree).getByRole("button", { name: "查看模块：Driver A" }).closest<HTMLElement>('[role="treeitem"]')!;
    expect(within(target).getByRole("button", { name: "查看主体：vendor,configuration" })).toBeVisible();
    expect(within(pending).getByText("1 个主体")).toBeVisible();
  });

  it("shows a registration alias beside the canonical name and passes it to the module tree", async () => {
    const ports = createPorts();
    const registrations = await ports.listRegistrations(CATALOG_ORGANIZATION_ID);
    ports.listRegistrations.mockResolvedValue({ ...registrations, items: registrations.items.map((item) =>
      item.id === "registration-driver" ? { ...item, displayAlias: "旧驱动名称" } : item) });
    const onTreeSubjectsChange = vi.fn();
    render(<CanonicalSubjectPlacementPanel {...ports} organizationId={CATALOG_ORGANIZATION_ID} actor="org-admin" canAdmin
      onTreeSubjectsChange={onTreeSubjectsChange} />);
    const row = await screen.findByRole("listitem", { name: "vendor,driver（驱动）" });
    expect(within(row).getByText("别名：旧驱动名称")).toBeInTheDocument();
    expect(onTreeSubjectsChange).toHaveBeenCalledWith(expect.arrayContaining([
      expect.objectContaining({ id: "subject-driver", name: "vendor,driver", displayAlias: "旧驱动名称" }),
    ]));
  });

  it("retains an alias draft after a conflict without undoing the refreshed placement", async () => {
    const ports = createPorts();
    const registration = await ports.getRegistration(CATALOG_ORGANIZATION_ID, "registration-driver");
    ports.getRegistration.mockResolvedValue({ ...registration, item: { ...registration.item, displayAlias: "旧名称" }, etag: "registration-v1" });
    ports.updatePlacement.mockRejectedValueOnce(catalogApiFailure("placement-conflict"));
    render(<CanonicalSubjectPlacementPanel {...ports} organizationId={CATALOG_ORGANIZATION_ID} actor="org-admin" canAdmin />);

    await openPlacementEditor("vendor,driver");
    const alias = await screen.findByRole("textbox", { name: "展示别名" });
    expect(alias).toHaveValue("旧名称");
    await userEvent.clear(alias);
    await userEvent.type(alias, "新名称");
    const confirmAlias = async (currentAlias: string) => {
      await userEvent.click(screen.getByRole("button", { name: "继续确认" }));
      const confirmation = screen.getByRole("dialog", { name: "确认修改展示别名" });
      expect(confirmation).toHaveTextContent(`当前展示名称：${currentAlias}`);
      expect(confirmation).toHaveTextContent("新名称");
      await userEvent.click(within(confirmation).getByRole("checkbox"));
      await userEvent.click(within(confirmation).getByRole("button", { name: "确认修改展示别名" }));
    };
    await confirmAlias("旧名称");
    expect(ports.updatePlacement).toHaveBeenCalledWith(CATALOG_ORGANIZATION_ID, "registration-driver",
      { displayAlias: { value: "新名称", registrationEtag: "registration-v1" } },
      expect.objectContaining({ ifMatch: "etag-driver" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("输入已保留");

    const placement = await ports.getPlacement(CATALOG_ORGANIZATION_ID, "registration-driver");
    ports.getRegistration.mockResolvedValue({ ...registration, item: { ...registration.item, displayAlias: "另一位管理员保存的名称" }, etag: "registration-v2" });
    ports.getPlacement.mockResolvedValue({ item: { ...placement.item, moduleId: "issue897-driver-b" }, etag: "etag-refreshed" });
    await userEvent.click(screen.getByRole("button", { name: "刷新证据" }));
    await waitFor(() => expect(screen.getByLabelText("目标模块")).toHaveAttribute("data-value", "issue897-driver-b"));
    expect(alias).toHaveValue("新名称");
    await confirmAlias("另一位管理员保存的名称");
    expect(ports.updatePlacement).toHaveBeenLastCalledWith(CATALOG_ORGANIZATION_ID, "registration-driver",
      { displayAlias: { value: "新名称", registrationEtag: "registration-v2" } },
      expect.objectContaining({ ifMatch: "etag-refreshed" }));
  });

  it("nests registered owned nodes under their driver with independent removal", async () => {
    const ports = createPorts();
    const driver = (await ports.catalog.listSubjects()).items[0]!;
    const child = { ...driver, id: "owned-node", canonicalName: "battery1", type: "node-type" as const,
      ownerSubjectId: driver.id, registration: { ...driver.registration, id: "owned-registration" } };
    ports.listSubjects.mockResolvedValue({ items: [child, driver], totalCount: 2, hasMore: false, nextCursor: null, catalogReleaseId: CATALOG_RELEASE_ID } as never);
    const registrations = await ports.listRegistrations(CATALOG_ORGANIZATION_ID);
    ports.listRegistrations.mockResolvedValue({ ...registrations, totalCount: 2, items: [...registrations.items,
      { ...registrations.items[0]!, id: "owned-registration", subjectId: child.id, ownerSubjectId: driver.id, structural: true }] });
    ports.catalog.getSubject = vi.fn(async (id: string) => ({ item: id === child.id ? child : driver }));
    ports.getRegistration.mockImplementation(async () => ({ item: { ...registrations.items[0]!, id: "owned-registration",
      subjectId: child.id, ownerSubjectId: driver.id, impact: { bindingCount: 1, projectCount: 1 } }, etag: "child-v1" }));
    const onNavigate = vi.fn();
    render(<CanonicalSubjectPlacementPanel {...ports} organizationId={CATALOG_ORGANIZATION_ID} actor="org-admin" canAdmin onNavigate={onNavigate} />);
    const childRow = await screen.findByRole("listitem", { name: "battery1（节点类型）" });
    expect(childRow).toHaveAttribute("data-owner-subject-id", driver.id);
    expect(within(childRow).queryByRole("button", { name: /登记主体/ })).not.toBeInTheDocument();
    expect(within(childRow).getByRole("button", { name: "编辑节点：battery1" })).toBeEnabled();
    expect(within(childRow).queryByRole("button", { name: /识别规则|调整归属|管理.*所属驱动/ })).not.toBeInTheDocument();
    await userEvent.click(within(childRow).getByRole("button", { name: "更多操作：battery1" }));
    expect(screen.getByRole("menuitem", { name: "移除节点：battery1" })).toHaveAttribute("data-destructive", "true");
    await userEvent.keyboard("{Escape}");
    expect(screen.getByText(/含 1 个子节点/)).toBeInTheDocument();
    expect(within(childRow).getByRole("link", { name: driver.canonicalName })).toHaveAttribute("href", `/parameter-admin/modules?selectedSubject=${driver.id}`);
    await openPlacementEditor("battery1", "节点");
    await screen.findByRole("dialog", { name: "编辑节点：battery1" });
    await screen.findByText("没有其他已启用并登记的驱动。请先在本组织登记目标驱动。");
    expect(ports.updatePlacement).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "取消" }));
    await userEvent.click(within(childRow).getByRole("link", { name: driver.canonicalName }));
    expect(onNavigate).toHaveBeenCalledWith(`/parameter-admin/modules?selectedSubject=${driver.id}`);
  });

  it.each(["active", "retired", "unregistered"] as const)("restores an owned child only when its driver is active (driver=%s)", async (ownerStatus) => {
    const ports = createPorts();
    const driver = (await ports.catalog.listSubjects()).items[0]!;
    const child = { ...driver, id: "owned-node", canonicalName: "battery1", type: "node-type" as const,
      ownerSubjectId: driver.id, registration: { ...driver.registration, id: "owned-registration", status: "retired" as const } };
    ports.listSubjects.mockResolvedValue({ items: [child, { ...driver,
      registration: ownerStatus === "unregistered" ? { status: "unregistered" } : { ...driver.registration, id: "registration-driver", status: ownerStatus } }],
      totalCount: 2, hasMore: false, nextCursor: null, catalogReleaseId: CATALOG_RELEASE_ID });
    const registrations = await ports.listRegistrations(CATALOG_ORGANIZATION_ID);
    ports.listRegistrations.mockResolvedValue({ ...registrations, items: [
      ...(ownerStatus === "unregistered" ? [] : [{ ...registrations.items[0]!, status: ownerStatus }]),
      { ...registrations.items[0]!, id: "owned-registration", subjectId: child.id, ownerSubjectId: driver.id,
        status: "retired", structural: true }] });
    render(<CanonicalSubjectPlacementPanel {...ports} organizationId={CATALOG_ORGANIZATION_ID} actor="org-admin" canAdmin />);
    await selectControlOption(await screen.findByRole("combobox", { name: "筛选登记状态" }), "retired");
    const childRow = await screen.findByRole("listitem", { name: "battery1（节点类型）" });
    const restore = within(childRow).getByRole("button", { name: "恢复节点：battery1" });
    if (ownerStatus === "active") expect(restore).toBeEnabled();
    else {
      expect(restore).toBeDisabled();
      expect(within(childRow).getByText("所属驱动未启用，请先恢复所属驱动。")).toBeVisible();
    }
  });
  it("edits recognition rules on a registered subject", async () => {
    const ports = createPorts();
    const item = { kind: "driver" as const, recognitionSubjectId: "subject-driver", compatibles: ["vendor,driver"],
      driverNature: "physical-device" as const, instanceCardinality: "multiple" as const, nodeTypeName: null, overridden: false };
    const getRecognition = vi.fn().mockResolvedValue({ item, etag: '"recognition-1"' });
    const updateRecognition = vi.fn().mockResolvedValue({ item: { ...item, compatibles: ["vendor,updated"], overridden: true } });
    const governance = { ...ports.governance, getRegistrationRecognition: getRecognition, updateRegistrationRecognition: updateRecognition };
    render(<CanonicalSubjectPlacementPanel catalog={ports.catalog} governance={governance} modules={ports.modules}
      organizationId={CATALOG_ORGANIZATION_ID} actor="org-admin" canAdmin />);
    await userEvent.click(await screen.findByRole("button", { name: "编辑主体：vendor,driver" }));
    const dialog = await screen.findByRole("dialog", { name: "编辑主体：vendor,driver" });
    await userEvent.clear(within(dialog).getByLabelText("compatible 匹配规则"));
    await userEvent.type(within(dialog).getByLabelText("compatible 匹配规则"), "vendor,updated");
    await userEvent.click(within(dialog).getByRole("button", { name: "保存识别规则" }));
    await waitFor(() => expect(updateRecognition).toHaveBeenCalledWith(CATALOG_ORGANIZATION_ID, "registration-driver",
      expect.objectContaining({ compatibles: ["vendor,updated"] }), expect.objectContaining({ ifMatch: '"recognition-1"', catalogReleaseId: CATALOG_RELEASE_ID })));
  });

  it("switches one editor between independently saved sections with dirty guards and keyboard focus", async () => {
    const ports = createPorts();
    render(<CanonicalSubjectPlacementPanel {...ports} organizationId={CATALOG_ORGANIZATION_ID} actor="org-admin" canAdmin />);
    const trigger = await screen.findByRole("button", { name: "编辑主体：vendor,driver" });
    await userEvent.click(trigger);
    await userEvent.type(await screen.findByLabelText("compatible 匹配规则"), "\nvendor,draft");
    const placementTab = screen.getByRole("tab", { name: "归属" });
    await act(async () => { placementTab.focus(); });
    await userEvent.keyboard("{Enter}");
    await screen.findByRole("dialog", { name: "放弃未保存的识别规则？" });
    expect(ports.getPlacement).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "继续编辑" }));
    expect(screen.getByLabelText("compatible 匹配规则")).toHaveValue("vendor,driver\nvendor,draft");
    await userEvent.click(screen.getByRole("tab", { name: "归属" }));
    await userEvent.click(screen.getByRole("button", { name: "放弃修改" }));
    await screen.findByRole("tabpanel", { name: "归属" });
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    expect(screen.getByRole("tab", { name: "归属" })).toHaveFocus();
    await selectControlOption(screen.getByLabelText("目标模块"), "issue897-driver-b");
    screen.getByRole("tab", { name: "归属" }).focus();
    await userEvent.keyboard("{ArrowLeft}{Enter}");
    await screen.findByRole("dialog", { name: "放弃未保存的归属修改？" });
    expect(ports.updatePlacement).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "继续编辑" }));
    expect(screen.getByLabelText("目标模块")).toHaveAttribute("data-value", "issue897-driver-b");
    await userEvent.click(screen.getByRole("tab", { name: "识别规则" }));
    await userEvent.click(screen.getByRole("button", { name: "放弃修改" }));
    expect(await screen.findByLabelText("compatible 匹配规则")).toHaveValue("vendor,driver");
    expect(screen.getByRole("tab", { name: "识别规则" })).toHaveFocus();
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
  });

  it("locks recognition inputs while placement evidence loads and cancels that read when the editor closes", async () => {
    const ports = createPorts();
    const placement = await ports.getPlacement(CATALOG_ORGANIZATION_ID, "registration-driver");
    let release!: (value: typeof placement) => void;
    ports.getPlacement.mockImplementation(() => new Promise(resolve => { release = resolve; }));
    render(<CanonicalSubjectPlacementPanel {...ports} organizationId={CATALOG_ORGANIZATION_ID} actor="org-admin" canAdmin />);
    await userEvent.click(await screen.findByRole("button", { name: "编辑主体：vendor,driver" }));
    const input = await screen.findByLabelText("compatible 匹配规则");
    await userEvent.type(input, "\nvendor,draft");
    const placementTab = screen.getByRole("tab", { name: "归属" });
    await act(async () => { placementTab.focus(); });
    await userEvent.click(placementTab);
    await userEvent.click(screen.getByRole("button", { name: "放弃修改" }));
    expect(await screen.findByText("正在读取归属与引用影响…")).toBeVisible();
    expect(input).toHaveAttribute("readonly");
    expect(screen.getByRole("button", { name: "保存识别规则" })).toBeDisabled();
    await userEvent.type(input, "new-input");
    expect(input).toHaveValue("vendor,driver\nvendor,draft");
    await userEvent.click(screen.getByRole("button", { name: "关闭" }));
    await userEvent.click(screen.getByRole("button", { name: "放弃修改" }));
    release(placement);
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(ports.updatePlacement).not.toHaveBeenCalled();
  });

  it("blocks section switching during a recognition write and saves no placement changes", async () => {
    const ports = createPorts();
    const recognition = await ports.governance.getRegistrationRecognition(CATALOG_ORGANIZATION_ID, "registration-driver");
    let finish!: (value: typeof recognition) => void;
    ports.governance.updateRegistrationRecognition = vi.fn<ParameterCatalogGovernanceRepository["updateRegistrationRecognition"]>(
      () => new Promise(resolve => { finish = resolve; }));
    render(<CanonicalSubjectPlacementPanel {...ports} organizationId={CATALOG_ORGANIZATION_ID} actor="org-admin" canAdmin />);
    await userEvent.click(await screen.findByRole("button", { name: "编辑主体：vendor,driver" }));
    await userEvent.type(await screen.findByLabelText("compatible 匹配规则"), "\nvendor,new");
    await userEvent.click(screen.getByRole("button", { name: "保存识别规则" }));
    expect(screen.getByRole("button", { name: "正在保存…" })).toBeDisabled();
    expect(screen.getByRole("tab", { name: "归属" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "关闭" })).toBeDisabled();
    finish(recognition);
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(ports.updatePlacement).not.toHaveBeenCalled();
  });

  it("opens only the placement section for a registered configuration schema", async () => {
    const ports = createPorts();
    const driver = (await ports.catalog.listSubjects()).items[0]!;
    ports.listSubjects.mockResolvedValue({ items: [{ ...driver, type: "configuration-schema", canonicalName: "config" }],
      totalCount: 1, hasMore: false, nextCursor: null, catalogReleaseId: CATALOG_RELEASE_ID });
    render(<CanonicalSubjectPlacementPanel {...ports} organizationId={CATALOG_ORGANIZATION_ID} actor="org-admin" canAdmin />);
    await userEvent.click(await screen.findByRole("button", { name: "编辑主体：config" }));
    expect(await screen.findByRole("tabpanel", { name: "归属" })).toBeVisible();
    expect(screen.queryByRole("tab", { name: "识别规则" })).not.toBeInTheDocument();
    expect(ports.governance.getRegistrationRecognition).not.toHaveBeenCalled();
  });
  it("hands the newly published subject to the Catalog batch registration view", async () => {
    const ports = createPorts();
    const publication = createMockCatalogPorts({ publicationOutcome: "active" });
    const navigate = vi.fn();
    const register = vi.spyOn(publication.governance, "createRegistration");
    render(<CanonicalSubjectPlacementPanel {...ports} catalog={{ ...publication.catalog, ...ports.catalog }}
      governance={{ ...publication.governance, ...ports.governance }} organizationId={CATALOG_ORGANIZATION_ID}
      currentPersonId="batch-user" actor="org-admin" canAdmin sessionPermissions={["catalog:author", "catalog:review-high-risk"]} onNavigate={navigate} />);
    const user = userEvent.setup();
    const create = await screen.findByRole("button", { name: "新增主体" });
    await waitFor(() => expect(create).toBeEnabled());
    await user.click(create);
    await user.type(await screen.findByLabelText("compatible 标识"), "acme,batch-handoff");
    await selectControlOption(screen.getByLabelText("驱动性质"), "physical-device");
    await selectControlOption(screen.getByLabelText("实例基数"), "multiple");
    await user.click(screen.getByRole("button", { name: "预览发布" }));
    let confirmation = await screen.findByRole("dialog", { name: /确认/ });
    await user.click(within(confirmation).getByRole("checkbox"));
    await user.click(within(confirmation).getByRole("button", { name: "确认预览" }));
    await user.click(await screen.findByRole("button", { name: "发布到目录" }));
    confirmation = await screen.findByRole("dialog", { name: /确认/ });
    await user.click(within(confirmation).getByRole("checkbox"));
    await user.click(within(confirmation).getByRole("button", { name: "确认发布" }));
    await user.click(await screen.findByRole("button", { name: "前往批量登记" }));
    expect(navigate).toHaveBeenLastCalledWith(expect.stringContaining("/parameter-admin/specs"));
    expect(takeBatchRegistrationHandoff(CATALOG_ORGANIZATION_ID, "batch-user")).toEqual({ subjectIds: ["csub_new_1"], hints: undefined });
    expect(register).not.toHaveBeenCalled();
    expect(ports.createRegistration).not.toHaveBeenCalled();
  });

  it("owns standalone subject creation and offers a real definition action for a zero-definition subject", async () => {
    const ports = createPorts();
    const navigate = vi.fn();
    ports.listSubjects.mockResolvedValue({ items: [{ ...subject({ id: "declaration", canonicalName: "vendor,declaration" }),
      definitionCounts: { active: 0, deprecated: 0, retired: 0 } }], totalCount: 1, hasMore: false, nextCursor: null, catalogReleaseId: CATALOG_RELEASE_ID });
    render(<CanonicalSubjectPlacementPanel {...ports} organizationId={CATALOG_ORGANIZATION_ID}
      actor="org-admin" canAdmin sessionPermissions={["catalog:author", "catalog:publish"]} onNavigate={navigate} />);
    const row = await screen.findByRole("listitem", { name: /vendor,declaration/ });
    await userEvent.click(within(row).getByRole("button", { name: "更多操作：vendor,declaration" }));
    await userEvent.click(screen.getByRole("menuitem", { name: "新增定义：vendor,declaration" }));
    expect(navigate).toHaveBeenCalledWith(expect.stringContaining("subjectId=declaration&createDefinition=1"));
    const create = screen.getByRole("button", { name: "新增主体" });
    await waitFor(() => expect(create).toBeEnabled());
    await userEvent.setup().click(create);
    const dialog = await screen.findByRole("dialog", { name: "新增主体" });
    expect(within(dialog).getByLabelText("compatible 标识")).toBeVisible();
    expect(within(dialog).queryByLabelText("属性键")).not.toBeInTheDocument();
  });

  it("opens child creation with the chosen driver as owner", async () => {
    const ports = createPorts();
    render(<CanonicalSubjectPlacementPanel {...ports} organizationId={CATALOG_ORGANIZATION_ID}
      actor="org-admin" canAdmin sessionPermissions={["catalog:author", "catalog:publish"]} />);
    await userEvent.click(await screen.findByRole("button", { name: "更多操作：vendor,driver" }));
    const create = screen.getByRole("menuitem", { name: "新增子节点类型：vendor,driver" });
    await userEvent.click(create);
    const dialog = await screen.findByRole("dialog", { name: "新增主体" });
    expect(within(dialog).getByLabelText("节点名称")).toBeVisible();
    expect(within(dialog).getByRole("combobox", { name: "所属驱动" })).toHaveTextContent("vendor,driver");
  });

  it("explains why an organization-corrected driver cannot own a new Catalog child", async () => {
    const ports = createPorts();
    ports.listSubjects.mockResolvedValue({ items: [{ ...registeredSubject, id: "corrected-driver", type: "driver", canonicalType: "node-type",
      canonicalName: "fm1230_swi" }], totalCount: 1, hasMore: false, nextCursor: null, catalogReleaseId: CATALOG_RELEASE_ID });
    render(<CanonicalSubjectPlacementPanel {...ports} organizationId={CATALOG_ORGANIZATION_ID}
      actor="org-admin" canAdmin sessionPermissions={["catalog:author", "catalog:publish"]} />);
    await userEvent.click(await screen.findByRole("button", { name: "更多操作：fm1230_swi" }));
    const create = screen.getByRole("menuitem", { name: "新增子节点类型：fm1230_swi" });
    expect(create).toHaveAttribute("aria-disabled", "true");
    expect(create).toHaveAttribute("title", "此主体仅在当前组织按驱动识别；新增子节点需要目录中的驱动主体。");
  });

  it.each(["active", "retired"] as const)("counts %s registrations in shared business destinations even when their subject is absent from the current list", async (status) => {
    const ports = createPorts();
    const registrations = await ports.listRegistrations(CATALOG_ORGANIZATION_ID);
    const source = await ports.getRegistration(CATALOG_ORGANIZATION_ID, "registration-driver");
    const sourcePlacement = await ports.getPlacement(CATALOG_ORGANIZATION_ID, "registration-driver");
    const placement = { id: "placement-retired-owner", moduleId: "issue897-driver-b", displayName: "Driver B", parentPlacementId: null };
    const occupant = { ...source.item, id: "registration-retired-owner", subjectId: "subject-outside-list",
      status, placement, impact: { bindingCount: 8, projectCount: 3 } };
    ports.listRegistrations.mockResolvedValue({ ...registrations, items: [...registrations.items, occupant], totalCount: 2 });
    ports.getRegistration.mockImplementation(async (_org, id) => id === occupant.id
      ? { item: occupant, etag: `"registration-retired-owner:${status}:200"` } : source);
    ports.getPlacement.mockImplementation(async (_org, id) => id === occupant.id
      ? { item: placement, etag: '"placement-retired-owner:300"' } : sourcePlacement);
    render(<CanonicalSubjectPlacementPanel {...ports} organizationId={CATALOG_ORGANIZATION_ID} actor="org-admin" canAdmin />);
    await openPlacementEditor("vendor,driver");
    await userEvent.setup().click(screen.getByLabelText("目标模块"));
    expect(screen.getByRole("option", { name: /Driver B.*当前 1 个主体、有效定义统计暂不可用/ })).toBeVisible();
    expect(screen.queryByRole("option", { name: /Node/ })).not.toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole("option", { name: /Driver B/ }));
    expect(screen.queryByRole("region", { name: "替换归属影响" })).not.toBeInTheDocument();
    expect(ports.updatePlacement).not.toHaveBeenCalled();
  });

  it("hides retired registrations by default and exposes a labelled recovery in the retired filter", async () => {
    const ports = createPorts();
    const registrations = await ports.listRegistrations(CATALOG_ORGANIZATION_ID);
    ports.listRegistrations.mockResolvedValue({ ...registrations, items: registrations.items.map(item => ({ ...item, status: "retired" })) });
    render(<CanonicalSubjectPlacementPanel {...ports} organizationId={CATALOG_ORGANIZATION_ID} actor="org-admin" canAdmin />);
    await screen.findByRole("list", { name: "规范主体列表" });
    expect(screen.queryByText("vendor,driver")).not.toBeInTheDocument();
    await selectControlOption(screen.getByRole("combobox", { name: "筛选登记状态" }), "retired");
    const row = await screen.findByRole("listitem", { name: "vendor,driver（驱动）" });
    expect(row).toHaveTextContent("已停用");
    expect(within(row).getByRole("button", { name: "恢复驱动：vendor,driver" })).toBeEnabled();
    expect(within(row).queryByRole("button", { name: /调整归属|移除驱动/ })).not.toBeInTheDocument();
  });

  it.each([true, false])("offers removal only to an administrator (canAdmin=%s)", async (canAdmin) => {
    const ports = createPorts();
    render(<CanonicalSubjectPlacementPanel {...ports} organizationId={CATALOG_ORGANIZATION_ID} actor={canAdmin ? "org-admin" : "user"} canAdmin={canAdmin} />);
    await screen.findByRole("list", { name: "规范主体列表" });
    const trigger = screen.queryByRole("button", { name: "更多操作：vendor,driver" });
    if (trigger) await userEvent.click(trigger);
    expect(Boolean(screen.queryByRole("menuitem", { name: "移除驱动：vendor,driver" }))).toBe(canAdmin);
  });

  it.each([0, 2])("offers removal for an unregistered driver with %s definitions without requiring a destination module", async (count) => {
    const ports = createPorts();
    ports.listSubjects.mockResolvedValue({ items: [{ ...subject({ id: unregisteredSubject.id, canonicalName: "arm,gic-v3", type: "driver" }),
      definitionCounts: { active: count, deprecated: 0, retired: 0 } }],
    totalCount: 1, hasMore: false, nextCursor: null, catalogReleaseId: CATALOG_RELEASE_ID });
    ports.listRegistrations.mockResolvedValue({ items: [], totalCount: 0, hasMore: false, nextCursor: null,
      catalogReleaseId: CATALOG_RELEASE_ID });
    render(<CanonicalSubjectPlacementPanel {...ports} modules={[]} organizationId={CATALOG_ORGANIZATION_ID} actor="org-admin" canAdmin />);
    await userEvent.click(await screen.findByRole("button", { name: "更多操作：arm,gic-v3" }));
    const remove = screen.getByRole("menuitem", { name: "移除驱动：arm,gic-v3" });
    await waitFor(() => expect(remove).not.toHaveAttribute("aria-disabled", "true"));
  });

  it("keeps a failed partial inventory readable and retries the complete inventory before enabling writes", async () => {
    const ports = createPorts();
    const original = ports.listSubjects.getMockImplementation()!;
    let fail = true;
    ports.listSubjects.mockImplementation(async (query) => {
      if (query?.cursor && fail) throw new Error("offline");
      return original(query);
    });
    render(<CanonicalSubjectPlacementPanel catalog={ports.catalog} governance={ports.governance}
      organizationId={CATALOG_ORGANIZATION_ID} actor="org-admin" canAdmin modules={ports.modules} />);
    expect(await screen.findByRole("button", { name: "重新读取完整目录" })).toBeVisible();
    expect(screen.getByText("vendor,node")).toBeVisible();
    expect(screen.queryByRole("button", { name: "登记主体：vendor,node" })).not.toBeInTheDocument();
    fail = false;
    await userEvent.setup().click(screen.getByRole("button", { name: "重新读取完整目录" }));
    expect(await screen.findByText("vendor,configuration")).toBeVisible();
    expect(screen.getByRole("button", { name: "登记主体：vendor,node" })).toBeEnabled();
  });

  it("keeps the expanded snapshot during refresh and ignores an in-flight read invalidated by a change", async () => {
    const ports = createPorts();
    const getCatalog = vi.mocked(ports.catalog.getCatalog);
    const view = (refreshKey: number) => <CanonicalSubjectPlacementPanel {...ports}
      organizationId={CATALOG_ORGANIZATION_ID} actor="org-admin" canAdmin refreshKey={refreshKey}
      search="?subjectQ=driver&expandedSubject=subject-driver" />;
    const rendered = render(view(0));
    expect(await screen.findByText("extra_119")).toBeVisible();
    const refresh = screen.getByRole("button", { name: "刷新规范数据" });
    await waitFor(() => expect(refresh).toBeEnabled());

    let resolveOld!: (value: Awaited<ReturnType<typeof getCatalog>>) => void;
    const oldRead = new Promise<Awaited<ReturnType<typeof getCatalog>>>(resolve => { resolveOld = resolve; });
    getCatalog.mockReturnValueOnce(oldRead);
    await userEvent.click(refresh);
    expect(refresh).toBeDisabled();
    expect(screen.getByLabelText("筛选规范主体")).toHaveValue("driver");
    expect(screen.getByText("extra_119")).toBeVisible();

    const current = ports.listSubjects.getMockImplementation()!;
    ports.listSubjects.mockImplementation(async query => {
      const result = await current(query);
      return { ...result, items: result.items.map(item => item.id === "subject-driver"
        ? { ...item, canonicalName: "vendor,driver-updated" } : item) };
    });
    rendered.rerender(view(1));
    expect(await screen.findByRole("listitem", { name: /vendor,driver-updated/ })).toBeVisible();
    await act(async () => { resolveOld(readyCatalogDocument); });
    expect(screen.getByRole("listitem", { name: /vendor,driver-updated/ })).toBeVisible();
    expect(getCatalog).toHaveBeenCalledTimes(3);
    expect(ports.listSubjects).toHaveBeenCalledTimes(6);
    expect(ports.catalog.listDefinitions).toHaveBeenCalledTimes(2);
  });

  it("keeps zero-definition subjects quiet while preserving a real empty response for nonzero counts", async () => {
    const ports = createPorts();
    const empty = { ...subject({ id: "empty", canonicalName: "empty-subject" }), definitionCounts: { active: 0, deprecated: 0, retired: 0 } };
    const counted = subject({ id: "counted", canonicalName: "counted-subject" });
    ports.listSubjects.mockResolvedValue({ items: [empty, counted], totalCount: 2, hasMore: false, nextCursor: null, catalogReleaseId: CATALOG_RELEASE_ID });
    render(<CanonicalSubjectPlacementPanel catalog={ports.catalog} governance={ports.governance}
      organizationId={CATALOG_ORGANIZATION_ID} actor="org-admin" canAdmin modules={ports.modules} />);
    const row = await screen.findByRole("listitem", { name: /empty-subject/ });
    expect(within(row).queryByRole("button", { name: "暂无有效参数" })).not.toBeInTheDocument();
    expect(within(row).queryByText(/已废弃定义/)).not.toBeInTheDocument();
    await userEvent.setup().click(within(screen.getByRole("listitem", { name: /counted-subject/ })).getByRole("button", { name: "查看参数" }));
    expect(await screen.findByText("当前主体没有有效参数定义。")).toBeVisible();
  });

  it("shows the first batch while later pages load, blocks writes and stops cancelled pagination", async () => {
    const ports = createPorts();
    let resolveSecondPage!: (value: Awaited<ReturnType<typeof ports.listSubjects>>) => void;
    const secondPage = { promise: new Promise<Awaited<ReturnType<typeof ports.listSubjects>>>((resolve) => { resolveSecondPage = resolve; }) };
    const original = ports.listSubjects.getMockImplementation()!;
    ports.listSubjects.mockImplementation(async (query) => {
      if (query?.cursor === "subjects-2") return secondPage.promise;
      return original(query);
    });
    const view = render(<CanonicalSubjectPlacementPanel catalog={ports.catalog} governance={ports.governance}
      organizationId={CATALOG_ORGANIZATION_ID} actor="org-admin" canAdmin
      modules={[module("issue897-node", "Node", "node-type"), module("issue897-driver-a", "Driver A", "business")]} />);
    expect(await screen.findByText("vendor,node")).toBeVisible();
    expect(screen.getByText(/搜索与筛选仅覆盖已加载记录/)).toBeVisible();
    expect(screen.getByRole("button", { name: "登记主体：vendor,node" })).toBeDisabled();
    await userEvent.click(screen.getByRole("button", { name: "编辑主体：vendor,driver" }));
    expect(screen.getByRole("tab", { name: "归属" })).toBeDisabled();
    view.unmount();
    resolveSecondPage({ items: [], totalCount: 3, hasMore: true, nextCursor: "subjects-3", catalogReleaseId: CATALOG_RELEASE_ID });
    await secondPage.promise;
    await Promise.resolve();
    expect(ports.listSubjects).toHaveBeenCalledTimes(3);
  });
  it("restores a later subject page and treats an empty tree-filter scope as empty", async () => {
    const ports = createPorts();
    ports.listSubjects.mockResolvedValue({ items: Array.from({ length: 25 }, (_, index) => subject({ id: `subject-${index}`, canonicalName: `vendor,subject-${index}` })), totalCount: 25, hasMore: false, nextCursor: null, catalogReleaseId: CATALOG_RELEASE_ID } as never);
    const view = render(<CanonicalSubjectPlacementPanel {...ports} organizationId={CATALOG_ORGANIZATION_ID} actor="user" search="?subjectPage=3&expandedSubject=subject-24" />);
    expect(await screen.findByRole("navigation", { name: "规范主体分页" })).toHaveTextContent("第 3 / 3 页");
    expect(await screen.findByRole("region", { name: "vendor,subject-24 的有效参数" })).toBeVisible();
    view.rerender(<CanonicalSubjectPlacementPanel {...ports} organizationId={CATALOG_ORGANIZATION_ID} actor="user" search="?subjectPage=3" visibleModuleIds={[]} />);
    expect(screen.queryByRole("listitem", { name: /vendor,subject-/ })).not.toBeInTheDocument();
    expect(screen.getByText("没有匹配的规范主体。")).toBeVisible();
  });
  it("ignores an earlier subject placement response after a later subject was selected", async () => {
    const ports = createPorts();
    const first = (await ports.catalog.listSubjects()).items[0];
    const second = { ...first, id: "subject-second", canonicalName: "vendor,second", registration: { ...first.registration, id: "registration-second" } };
    ports.listSubjects.mockResolvedValue({ items: [first, second], totalCount: 2, hasMore: false, nextCursor: null, catalogReleaseId: CATALOG_RELEASE_ID } as never);
    const registrations = await ports.governance.listRegistrations(CATALOG_ORGANIZATION_ID);
    ports.listRegistrations.mockResolvedValue({ ...registrations, items: [...registrations.items, { ...registrations.items[0], id: "registration-second", subjectId: second.id }], totalCount: 2 });
    const initialRegistration = await ports.governance.getRegistration(CATALOG_ORGANIZATION_ID, "registration-driver");
    const initialPlacement = await ports.governance.getPlacement(CATALOG_ORGANIZATION_ID, "registration-driver");
    let releaseFirst!: (value: typeof initialPlacement) => void;
    vi.spyOn(ports.governance, "getRegistration").mockImplementation(async (_org, id) => ({ item: { ...initialRegistration.item, id, subjectId: id === "registration-second" ? second.id : first.id } }));
    vi.spyOn(ports.governance, "getPlacement").mockImplementation((_org, id) => id === "registration-driver"
      ? new Promise((resolve) => { releaseFirst = resolve; }) : Promise.resolve({ ...initialPlacement, etag: "etag-second" }));
    render(<CanonicalSubjectPlacementPanel {...ports} organizationId={CATALOG_ORGANIZATION_ID} actor="org-admin" canAdmin />);
    const user = userEvent.setup();
    await openPlacementEditor("vendor,driver");
    await user.click(screen.getByRole("button", { name: "关闭" }));
    await openPlacementEditor("vendor,second");
    await screen.findByRole("dialog", { name: "编辑主体：vendor,second" });
    releaseFirst(initialPlacement);
    await selectControlOption(screen.getByLabelText("目标模块"), "issue897-driver-b");
    await user.click(screen.getByRole("button", { name: "继续确认" }));
    const confirm = screen.getByRole("dialog", { name: "确认调整放置" });
    await user.click(within(confirm).getByRole("checkbox"));
    await user.click(within(confirm).getByRole("button", { name: "确认调整放置" }));
    await waitFor(() => expect(ports.updatePlacement).toHaveBeenCalled());
    expect(ports.updatePlacement.mock.calls[0]).toMatchObject([CATALOG_ORGANIZATION_ID, "registration-second", expect.anything(), expect.objectContaining({ ifMatch: "etag-second" })]);
  });

  it("refreshes current placement and impact together while keeping the draft target and requiring confirmation again", async () => {
    const ports = createPorts();
    ports.updatePlacement.mockRejectedValueOnce(catalogApiFailure("placement-conflict"));
    render(<CanonicalSubjectPlacementPanel {...ports} organizationId={CATALOG_ORGANIZATION_ID} actor="org-admin" canAdmin />);
    const user = userEvent.setup();
    await openPlacementEditor("vendor,driver");
    await selectControlOption(screen.getByLabelText("目标模块"), "issue897-driver-b");
    const confirm = async () => { await user.click(screen.getByRole("button", { name: "继续确认" })); const dialog = screen.getByRole("dialog", { name: "确认调整放置" }); await user.click(within(dialog).getByRole("checkbox")); await user.click(within(dialog).getByRole("button", { name: "确认调整放置" })); };
    await confirm();
    await screen.findByRole("alert");
    const registration = await ports.governance.getRegistration(CATALOG_ORGANIZATION_ID, "registration-driver");
    ports.getRegistration.mockResolvedValue({ item: { ...registration.item, impact: { bindingCount: 9, projectCount: 3 } } });
    const placement = await ports.governance.getPlacement(CATALOG_ORGANIZATION_ID, "registration-driver");
    ports.getPlacement.mockResolvedValue({ ...placement, etag: "etag-refreshed", item: { ...placement.item, moduleId: "issue897-driver-b", displayName: "Driver B" } });
    await user.click(screen.getByRole("button", { name: "刷新证据" }));
    expect(await screen.findByText(/证据已刷新/)).toBeVisible();
    expect(screen.getByText(/9 个参数绑定、3 个项目/)).toBeVisible();
    expect(screen.getByLabelText("目标模块")).toHaveAttribute("data-value", "issue897-driver-b");
    expect(ports.updatePlacement).toHaveBeenCalledTimes(1);
    await confirm();
    await waitFor(() => expect(ports.updatePlacement).toHaveBeenCalledTimes(2));
    expect(ports.updatePlacement.mock.calls[1][3]).toMatchObject({ ifMatch: "etag-refreshed" });
  });
  it("restores subject filters and expanded definitions from the URL and preserves module query keys", async () => {
    const ports = createPorts();
    const navigate = vi.fn();
    function Harness() {
      const [search, setSearch] = useState("?tab=tree&moduleId=scope&subjectQ=driver&subjectKind=driver&subjectRegistration=registered&expandedSubject=subject-driver");
      return <CanonicalSubjectPlacementPanel {...ports} organizationId={CATALOG_ORGANIZATION_ID} actor="org-admin" search={search}
        onNavigate={(path) => { navigate(path); setSearch(new URL(path, window.location.origin).search); }} />;
    }
    render(<Harness />);
    const row = await screen.findByRole("listitem", { name: /vendor,driver/ });
    expect(screen.getByRole("searchbox", { name: "筛选规范主体" })).toHaveValue("driver");
    expect(await within(row).findByText("extra_119")).toBeVisible();
    expect(screen.queryByRole("listitem", { name: /vendor,node/ })).not.toBeInTheDocument();
    await userEvent.clear(screen.getByRole("searchbox", { name: "筛选规范主体" }));
    expect(new URL(navigate.mock.calls.at(-1)![0], window.location.origin).searchParams.get("moduleId")).toBe("scope");
    expect(screen.getByLabelText("筛选登记状态")).toHaveAttribute("data-value", "registered");
    screen.getByRole("button", { name: "清除主体筛选" }).focus();
    await userEvent.keyboard("{Enter}");
    expect(screen.getByRole("searchbox", { name: "筛选规范主体" })).toHaveFocus();
    expect(screen.getByLabelText("筛选登记状态")).toHaveAttribute("data-value", "all");
    const cleared = new URL(navigate.mock.calls.at(-1)![0], window.location.origin).searchParams;
    expect(cleared.get("moduleId")).toBe("scope");
    expect(cleared.has("subjectRegistration")).toBe(false);
    expect(cleared.has("subjectKind")).toBe(false);
  });
  it("collapses and reopens definitions without clearing the selected subject", async () => {
    const ports = createPorts();
    function Harness() {
      const [search, setSearch] = useState("?selectedSubject=subject-driver&expandedSubject=subject-driver");
      return <CanonicalSubjectPlacementPanel {...ports} organizationId={CATALOG_ORGANIZATION_ID} actor="org-admin"
        selectedSubjectId="subject-driver" search={search}
        onNavigate={(path) => setSearch(new URL(path, window.location.origin).search)} />;
    }
    render(<Harness />);
    const row = await screen.findByRole("listitem", { name: /vendor,driver/ });
    expect(await within(row).findByRole("region", { name: "vendor,driver 的有效参数" })).toBeVisible();
    await userEvent.click(within(row).getByRole("button", { name: "收起参数" }));
    expect(within(row).queryByRole("region", { name: "vendor,driver 的有效参数" })).not.toBeInTheDocument();
    expect(screen.queryByRole("listitem", { name: /vendor,node/ })).not.toBeInTheDocument();
    await userEvent.click(within(row).getByRole("button", { name: "查看参数" }));
    expect(await within(row).findByRole("region", { name: "vendor,driver 的有效参数" })).toBeVisible();
  });
  it("collapses a locally selected subject when navigation is unavailable", async () => {
    const ports = createPorts();
    render(<CanonicalSubjectPlacementPanel {...ports} organizationId={CATALOG_ORGANIZATION_ID} actor="org-admin"
      selectedSubjectId="subject-driver" />);
    const row = await screen.findByRole("listitem", { name: /vendor,driver/ });
    expect(await within(row).findByRole("region", { name: "vendor,driver 的有效参数" })).toBeVisible();
    await userEvent.click(within(row).getByRole("button", { name: "收起参数" }));
    expect(within(row).queryByRole("region", { name: "vendor,driver 的有效参数" })).not.toBeInTheDocument();
    await userEvent.click(within(row).getByRole("button", { name: "查看参数" }));
    expect(await within(row).findByRole("region", { name: "vendor,driver 的有效参数" })).toBeVisible();
  });
  it("pages a large subject list and searches across every page", async () => {
    const ports = createPorts();
    ports.listSubjects.mockReset();
    ports.listSubjects.mockResolvedValue({
      items: Array.from({ length: 25 }, (_, index) => subject({
        id: `subject-${index}`,
        canonicalName: `vendor,subject-${index}`
      })),
      totalCount: 25,
      hasMore: false,
      nextCursor: null,
      catalogReleaseId: CATALOG_RELEASE_ID
    } as never);
    render(
      <CanonicalSubjectPlacementPanel
        catalog={ports.catalog}
        governance={ports.governance}
        organizationId={CATALOG_ORGANIZATION_ID}
        actor="org-admin"
        canAdmin
        modules={ports.modules}
      />
    );

    expect(await screen.findByRole("navigation", { name: "规范主体分页" })).toHaveTextContent("第 1 / 3 页");
    expect(screen.getAllByRole("listitem", { name: /vendor,subject-/ })).toHaveLength(10);
    await userEvent.setup().click(screen.getByRole("button", { name: "下一页" }));
    expect(screen.getByRole("navigation", { name: "规范主体分页" })).toHaveTextContent("第 2 / 3 页");
    expect(screen.getByRole("listitem", { name: /vendor,subject-10/ })).toBeInTheDocument();
    await userEvent.setup().type(screen.getByRole("searchbox", { name: "筛选规范主体" }), "subject-24");
    expect(screen.getByRole("listitem", { name: /vendor,subject-24/ })).toBeInTheDocument();
    expect(screen.queryByRole("navigation", { name: "规范主体分页" })).not.toBeInTheDocument();
  });

  it("loads all subject pages, keeps identity visible, and loads all active definitions", async () => {
    const ports = createPorts();
    render(
      <CanonicalSubjectPlacementPanel
        catalog={ports.catalog}
        governance={ports.governance}
        organizationId={CATALOG_ORGANIZATION_ID}
        actor="org-admin"
        canAdmin
        modules={ports.modules}
      />
    );

    expect(await screen.findByText("vendor,configuration")).toBeInTheDocument();
    expect(screen.getAllByText("驱动").length).toBeGreaterThan(0);
    expect(screen.getAllByText("节点类型").length).toBeGreaterThan(0);
    expect(screen.getAllByText("配置规范").length).toBeGreaterThan(0);
    expect(ports.subjectQueries).toEqual([
      { catalogReleaseId: CATALOG_RELEASE_ID, limit: 100 },
      { catalogReleaseId: CATALOG_RELEASE_ID, lifecycle: "retired", limit: 100 },
      { catalogReleaseId: CATALOG_RELEASE_ID, limit: 100, cursor: "subjects-2" }
    ]);

    const driverRow = screen.getByRole("listitem", { name: /vendor,driver/ });
    await userEvent.setup().click(within(driverRow).getByRole("button", { name: "查看参数" }));
    expect(await within(driverRow).findByText("extra_119")).toBeInTheDocument();
    expect(within(driverRow).getAllByRole("link")[0]).toHaveAttribute("href",
      expect.stringContaining(`subjectId=subject-driver&definitionId=${activeDefinition.id}&catalogReleaseId=${CATALOG_RELEASE_ID}`));
    expect(ports.definitionQueries).toEqual([
      {
        subjectId: "subject-driver",
        lifecycle: "active",
        catalogReleaseId: CATALOG_RELEASE_ID,
        limit: 100
      },
      {
        subjectId: "subject-driver",
        lifecycle: "active",
        catalogReleaseId: CATALOG_RELEASE_ID,
        limit: 100,
        cursor: "definitions-2"
      }
    ]);
  });

  it("filters placements by selected module and descendants while preserving search", async () => {
    const ports = createPorts();
    const modules = [...ports.modules, module("category-root", "业务分类", "business")]
      .map((item) => item.id === "issue897-driver-a" ? { ...item, parentId: "category-root" } : item);
    const view = (selectedModuleId: string | null) => <CanonicalSubjectPlacementPanel catalog={ports.catalog}
      governance={ports.governance} organizationId={CATALOG_ORGANIZATION_ID} actor="user" modules={modules}
      selectedModuleId={selectedModuleId} />;
    const rendered = render(view("category-root"));
    expect(await screen.findByRole("listitem", { name: /vendor,driver/ })).toBeInTheDocument();
    expect(screen.queryByRole("listitem", { name: /vendor,node/ })).not.toBeInTheDocument();
    await userEvent.type(screen.getByRole("searchbox", { name: "筛选规范主体" }), "driver");
    rendered.rerender(view("issue897-driver-b"));
    expect(screen.queryByRole("listitem", { name: /vendor,driver/ })).not.toBeInTheDocument();
    expect(screen.getByRole("searchbox", { name: "筛选规范主体" })).toHaveValue("driver");
    rendered.rerender(view(null));
    expect(screen.getByRole("listitem", { name: /vendor,driver/ })).toBeInTheDocument();
  });

  it("registers an unregistered subject with the selected real module ID", async () => {
    const ports = createPorts();
    render(
      <CanonicalSubjectPlacementPanel
        catalog={ports.catalog}
        governance={ports.governance}
        organizationId={CATALOG_ORGANIZATION_ID}
        actor="org-admin"
        canAdmin
        modules={ports.modules}
      />
    );

    const nodeRow = await screen.findByRole("listitem", { name: /vendor,node/ });
    const user = userEvent.setup();
    await user.click(within(nodeRow).getByRole("button", { name: "登记主体：vendor,node" }));
    expect(screen.getByRole("button", { name: "继续确认" })).toBeDisabled();
    await selectControlOption(screen.getByLabelText("目标模块"), "issue897-config");
    await user.click(screen.getByRole("button", { name: "继续确认" }));
    const confirmation = await screen.findByRole("dialog", { name: "确认登记主体" });
    await user.click(within(confirmation).getByRole("checkbox"));
    await user.click(within(confirmation).getByRole("button", { name: "确认登记" }));

    await waitFor(() => expect(ports.createRegistration).toHaveBeenCalledTimes(1));
    expect(ports.createRegistration.mock.calls[0]?.[1]).toMatchObject({
      subjectId: "subject-node",
      placement: { mode: "use-default" },
      destinationModuleId: "issue897-config"
    });
    expect(ports.createRegistration.mock.calls[0]?.[2]).toMatchObject({
      catalogReleaseId: CATALOG_RELEASE_ID,
      idempotencyKey: expect.any(String)
    });
  });

  it("reads an ETag before changing a registered subject's module", async () => {
    const ports = createPorts();
    render(
      <CanonicalSubjectPlacementPanel
        catalog={ports.catalog}
        governance={ports.governance}
        organizationId={CATALOG_ORGANIZATION_ID}
        actor="org-admin"
        canAdmin
        modules={ports.modules}
      />
    );

    const driverRow = await screen.findByRole("listitem", { name: /vendor,driver/ });
    const user = userEvent.setup();
    await user.click(within(driverRow).getByRole("button", { name: "编辑主体：vendor,driver" }));
    await user.click(screen.getByRole("tab", { name: "归属" }));
    await waitFor(() => expect(ports.getPlacement).toHaveBeenCalledWith(
      CATALOG_ORGANIZATION_ID,
      "registration-driver"
    ));
    expect(ports.getRegistration).toHaveBeenCalledWith(
      CATALOG_ORGANIZATION_ID,
      "registration-driver"
    );
    expect(screen.getByText(/14 个有效定义、1 个参数绑定、1 个项目/)).toBeInTheDocument();
    await selectControlOption(screen.getByLabelText("目标模块"), "issue897-driver-b");
    await user.click(screen.getByRole("button", { name: "继续确认" }));
    const confirmation = await screen.findByRole("dialog", { name: "确认调整放置" });
    await user.click(within(confirmation).getByRole("checkbox"));
    await user.click(within(confirmation).getByRole("button", { name: "确认调整放置" }));

    await waitFor(() => expect(ports.updatePlacement).toHaveBeenCalledTimes(1));
    expect(ports.updatePlacement.mock.calls[0]).toEqual([
      CATALOG_ORGANIZATION_ID,
      "registration-driver",
      {
        placement: { mode: "use-default" },
        destinationModuleId: "issue897-driver-b"
      },
      {
        catalogReleaseId: CATALOG_RELEASE_ID,
        idempotencyKey: expect.any(String),
        ifMatch: "etag-driver"
      }
    ]);
  });

  it("blocks placement changes when a registered subject has no canonical impact", async () => {
    const ports = createPorts();
    ports.getRegistration.mockResolvedValueOnce({
      item: {
        id: "registration-driver",
        organizationId: CATALOG_ORGANIZATION_ID,
        subjectId: "subject-driver",
        status: "active",
        method: "explicit",
        placement: {
          id: "placement-driver",
          displayName: "Driver A",
          parentPlacementId: null,
          moduleId: "issue897-driver-a"
        },
        catalogReleaseId: CATALOG_RELEASE_ID
      }
    } as never);
    render(
      <CanonicalSubjectPlacementPanel
        catalog={ports.catalog}
        governance={ports.governance}
        organizationId={CATALOG_ORGANIZATION_ID}
        actor="org-admin"
        canAdmin
        modules={ports.modules}
      />
    );

    const driverRow = await screen.findByRole("listitem", { name: /vendor,driver/ });
    await userEvent.click(within(driverRow).getByRole("button", { name: "编辑主体：vendor,driver" }));
    await userEvent.click(screen.getByRole("tab", { name: "归属" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("当前主体缺少影响数据");
    expect(screen.getByRole("listitem", { name: /vendor,node/ })).toBeVisible();
    expect(screen.getByRole("listitem", { name: /vendor,driver/ })).toBeVisible();
    expect(screen.queryByLabelText("目标模块")).not.toBeInTheDocument();
    expect(ports.updatePlacement).not.toHaveBeenCalled();
  });

  it("keeps retired subjects visible but read-only", async () => {
    const ports = createPorts();
    const retiredSubject = {
      ...subject({ id: "subject-retired", canonicalName: "vendor,retired" }),
      membership: { status: "retired" as const, catalogReleaseId: CATALOG_RELEASE_ID },
      registration: {
        status: "retired" as const,
        id: "registration-retired",
        method: "explicit" as const,
        placement: {
          id: "placement-retired",
          displayName: "Driver A",
          parentPlacementId: null,
          moduleId: "issue897-driver-a"
        }
      }
    };
    ports.listSubjects.mockReset();
    ports.listSubjects.mockImplementation(async (query) => ({
      items: query?.lifecycle === "retired" ? [retiredSubject] : [],
      totalCount: query?.lifecycle === "retired" ? 1 : 0,
      hasMore: false,
      nextCursor: null,
      catalogReleaseId: CATALOG_RELEASE_ID
    }) as never);
    render(
      <CanonicalSubjectPlacementPanel
        catalog={ports.catalog}
        governance={ports.governance}
        organizationId={CATALOG_ORGANIZATION_ID}
        actor="org-admin"
        canAdmin
        modules={ports.modules}
      />
    );

    await selectControlOption(await screen.findByRole("combobox", { name: "筛选登记状态" }), "retired");
    const row = await screen.findByRole("listitem", { name: /vendor,retired/ });
    expect(within(row).queryByRole("button", { name: "登记主体：vendor,retired" })).not.toBeInTheDocument();
    expect(within(row).queryByRole("button", { name: "调整归属：vendor,retired" })).not.toBeInTheDocument();
    expect(within(row).getByRole("button", { name: "恢复驱动：vendor,retired" })).toBeDisabled();
    await userEvent.click(within(row).getByRole("button", { name: "编辑主体：vendor,retired" }));
    expect(screen.queryByRole("tab", { name: "归属" })).not.toBeInTheDocument();
  });

  it("does not show a zero active count while canonical loading fails", async () => {
    const ports = createPorts();
    vi.spyOn(ports.catalog, "getCatalog").mockRejectedValueOnce(new Error("catalog unavailable"));
    render(
      <CanonicalSubjectPlacementPanel
        catalog={ports.catalog}
        governance={ports.governance}
        organizationId={CATALOG_ORGANIZATION_ID}
        actor="org-admin"
        canAdmin
        modules={ports.modules}
      />
    );

    expect(await screen.findByRole("alert")).toBeInTheDocument();
    expect(screen.getByText("查看参数定义，或维护主体的模块归属。")).toBeInTheDocument();
    expect(screen.queryByText(/个有效主体/)).not.toBeInTheDocument();
  });

  it("keeps an active subject read-only when its organization registration is retired", async () => {
    const ports = createPorts();
    ports.listRegistrations.mockResolvedValue({
      items: [
        {
          id: "registration-driver",
          organizationId: CATALOG_ORGANIZATION_ID,
          subjectId: "subject-driver",
          status: "retired" as const,
          method: "explicit" as const,
          placement: {
            id: "placement-driver",
            displayName: "Driver A",
            parentPlacementId: null,
            moduleId: "issue897-driver-a"
          },
          catalogReleaseId: CATALOG_RELEASE_ID
        }
      ],
      totalCount: 1,
      hasMore: false,
      nextCursor: null,
      catalogReleaseId: CATALOG_RELEASE_ID
    });
    render(
      <CanonicalSubjectPlacementPanel
        catalog={ports.catalog}
        governance={ports.governance}
        organizationId={CATALOG_ORGANIZATION_ID}
        actor="org-admin"
        canAdmin
        modules={ports.modules}
      />
    );

    await selectControlOption(await screen.findByRole("combobox", { name: "筛选登记状态" }), "retired");
    const row = await screen.findByRole("listitem", { name: /vendor,driver/ });
    expect(within(row).queryByRole("button", { name: "调整归属：vendor,driver" })).not.toBeInTheDocument();
    expect(screen.queryByRole("list", { name: "规范模块统计" })).not.toBeInTheDocument();
    await userEvent.click(within(row).getByRole("button", { name: "编辑主体：vendor,driver" }));
    expect(screen.queryByRole("tab", { name: "归属" })).not.toBeInTheDocument();
  });
});

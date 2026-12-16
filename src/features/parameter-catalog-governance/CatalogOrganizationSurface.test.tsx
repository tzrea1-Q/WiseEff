import { useEffect, useState } from "react";
import { selectControlOption } from "@/test/selectControlOption";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { createMockCatalogPorts } from "@/application/parameter-catalog/mockAdapter";
import { activeDefinition, catalogPublicationJob, CATALOG_ORGANIZATION_ID, CATALOG_RELEASE_ID, readyCatalogDocument, registeredSubject } from "@/application/parameter-catalog/fixtures";
import { deriveCatalogDomainState } from "@/application/parameter-catalog/states";
import type { CatalogPageProps } from "@/features/parameter-catalog/CatalogPage";
import type { ParameterCatalogRepository } from "@/application/ports/ParameterCatalogRepository";
import { CatalogOrganizationSurface } from "./CatalogOrganizationSurface";
import { forgetDefinitionPublication, listDefinitionPublications } from "./definitionPublicationRecovery";

// Isolate the heavy catalog page, but keep the real editor and its subject select.
// These are component/port-double tests, not public API or browser evidence.
vi.mock("@/features/parameter-catalog", () => ({
  CatalogPage: function EditorHost(props: CatalogPageProps) {
    const [open, setOpen] = useState(false);
    const { onDomainStateChange } = props;
    useEffect(() => {
      onDomainStateChange?.(deriveCatalogDomainState({ document: readyCatalogDocument }));
    }, [onDomainStateChange]);
    return <>
      <button onClick={() => setOpen(true)}>打开定义编辑器</button>
      <button onClick={() => props.onAction?.("preview-publication")}>新增定义</button>
      {props.onImportDefinitions ? <button onClick={props.onImportDefinitions}>批量导入定义</button> : null}
      <button onClick={() => props.onEditorClosed?.(true)}>刷新目录</button>
      {open && props.renderDefinitionEditor?.(activeDefinition, {
        domainState: deriveCatalogDomainState({ document: readyCatalogDocument }),
        loadedReleaseId: readyCatalogDocument.item.catalogReleaseId,
        timeline: null, revisions: [], onHistoryOpenChange: vi.fn(), onClose: vi.fn()
      })}
    </>;
  }
}));
vi.mock("../parameter-catalog/CatalogPage", () => ({ CatalogHistoryBody: () => null }));

type SubjectPage = Awaited<ReturnType<ParameterCatalogRepository["listSubjects"]>>;
const firstSubjects = Array.from({ length: 100 }, (_, index) => ({
  ...registeredSubject,
  id: index === 0 ? registeredSubject.id : `subject-${index + 1}`,
  canonicalName: `主体 ${index + 1}`
}));
const laterSubject = { ...registeredSubject, id: "subject-101", canonicalName: "最后一页主体" };
const firstPage: SubjectPage = { items: firstSubjects, hasMore: true, nextCursor: "page-2", totalCount: 101, catalogReleaseId: CATALOG_RELEASE_ID };
const lastPage: SubjectPage = { items: [laterSubject], hasMore: false, nextCursor: null, totalCount: 101, catalogReleaseId: CATALOG_RELEASE_ID };
const noRetiredSubjects = { ...lastPage, items: [], totalCount: 0 };

function deferredPage() {
  let resolve!: (page: SubjectPage) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<SubjectPage>((yes, no) => { resolve = yes; reject = no; });
  // The old one-page implementation never observes this controlled second page.
  void promise.catch(() => undefined);
  return { promise, resolve, reject };
}

function surface(catalog: ParameterCatalogRepository, onAnchorChange = vi.fn(), search = "") {
  return <CatalogOrganizationSurface
    catalog={catalog} governance={createMockCatalogPorts({ scenario: "ready" }).governance}
    actor="org-admin" sessionPermissions={["catalog:author", "catalog:publish"]}
    search={search} onAnchorChange={onAnchorChange} currentPersonId="person-admin"
  />;
}

async function readSubjectOptions(paged = false) {
  await userEvent.click(await screen.findByRole("combobox", { name: "主体" }));
  const options = within(await screen.findByRole("listbox")).queryAllByRole("option");
  if (paged) {
    // The editor loads both server pages before allowing selection. The popup
    // renders one page at a time, without another catalog request.
    expect(options).toHaveLength(100);
    const popup = within(screen.getByRole("dialog", { name: "主体选项" }));
    await userEvent.click(popup.getByRole("button", { name: "下一页" }));
    expect(popup.getByRole("button", { name: "下一页" })).toBeDisabled();
    options.push(...popup.getAllByRole("option"));
    expect(new Set(options.map(option => option.dataset.value))).toEqual(
      new Set([...firstSubjects, laterSubject].map(subject => subject.id))
    );
  }
  await userEvent.keyboard("{Escape}");
  return options;
}

describe("CatalogOrganizationSurface editor subject collection", () => {
  it("shows Definition import only to a session with catalog:author", async () => {
    const ports = createMockCatalogPorts({ scenario: "ready" });
    const props = { catalog: ports.catalog, governance: ports.governance, actor: "user" as const,
      search: "", onAnchorChange: vi.fn(), currentPersonId: "person-admin", organizationId: CATALOG_ORGANIZATION_ID };
    const view = render(<CatalogOrganizationSurface {...props} sessionPermissions={["catalog:publish"]} />);
    await waitFor(() => expect(ports.catalog.getPublicationSurface).toBeDefined());
    expect(screen.queryByRole("button", { name: "批量导入定义" })).not.toBeInTheDocument();
    view.rerender(<CatalogOrganizationSurface {...props} sessionPermissions={["catalog:author", "catalog:publish"]} />);
    expect(await screen.findByRole("button", { name: "批量导入定义" })).toBeVisible();
  });
  it("advances the pinned catalog after creating a definition in a new release", async () => {
    const user = userEvent.setup();
    const { catalog, governance } = createMockCatalogPorts({ scenario: "ready", publicationOutcome: "active" });
    const latest = "crel_new_definition_active";
    const current = vi.spyOn(catalog, "getCatalog").mockResolvedValue({
      ...readyCatalogDocument, item: { ...readyCatalogDocument.item!, catalogReleaseId: latest }
    });
    const navigate = vi.fn();
    render(<CatalogOrganizationSurface catalog={catalog} governance={governance}
      actor="org-admin" sessionPermissions={["catalog:author", "catalog:publish"]}
      search={`?catalogReleaseId=${CATALOG_RELEASE_ID}`} onAnchorChange={navigate}
      organizationId={CATALOG_ORGANIZATION_ID} currentPersonId="person-admin" />);
    await user.click(screen.getByRole("button", { name: "新增定义" }));
    await selectControlOption(await screen.findByLabelText("已发布主体"), registeredSubject.id);
    await user.type(screen.getByLabelText("属性键"), "plim_para");
    await user.type(screen.getByLabelText("显示名称"), "限制功率参数");
    await user.type(screen.getByLabelText("变更说明"), "新增定义回归测试");
    await user.click(screen.getByRole("button", { name: "预览发布" }));
    const preview = await screen.findByRole("dialog", { name: /确认预览/ });
    await user.click(within(preview).getByRole("checkbox"));
    await user.click(within(preview).getByRole("button", { name: "确认预览" }));
    await user.click(await screen.findByRole("button", { name: "发布到目录" }));
    const confirmation = await screen.findByRole("dialog", { name: /确认发布/ });
    await user.click(within(confirmation).getByRole("checkbox"));
    await user.click(within(confirmation).getByRole("button", { name: "确认发布" }));
    await waitFor(() => expect(navigate).toHaveBeenCalledWith(
      expect.stringContaining(`catalogReleaseId=${latest}`), "replace"
    ));
    expect(current).toHaveBeenCalledWith({ catalogReleaseId: CATALOG_RELEASE_ID });
    expect(current).toHaveBeenCalledWith();
  });

  it("advances the reload anchor after a content publication activates while keeping its result visible", async () => {
    const user = userEvent.setup();
    const { catalog } = createMockCatalogPorts({ scenario: "ready", publicationOutcome: "queued" });
    const latest = "crel_content_revision_applied";
    const current = vi.spyOn(catalog, "getCatalog").mockResolvedValueOnce(readyCatalogDocument).mockResolvedValue({
      ...readyCatalogDocument, item: { ...readyCatalogDocument.item!, catalogReleaseId: latest }
    });
    vi.spyOn(catalog, "getPublication").mockImplementation(async id => ({ item: {
      ...catalogPublicationJob, id, status: "active", effective: true, isCurrent: true, currentness: "active"
    } }));
    const navigate = vi.fn();
    render(surface(catalog, navigate, "?definitionId=" + activeDefinition.id));
    await user.click(screen.getByRole("button", { name: "打开定义编辑器" }));
    await user.type(await screen.findByLabelText("显示名"), "更新");
    await user.type(screen.getByLabelText("修改原因"), "发布内容修订");
    await user.click(screen.getByRole("button", { name: "保存内容修订" }));
    expect(await screen.findByRole("region", { name: "内容修订结果" })).toHaveTextContent("发布已入队");
    expect(current).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(navigate).toHaveBeenCalledWith(expect.stringContaining(`catalogReleaseId=${latest}`), "replace"), { timeout: 4000 });
    expect(screen.getByRole("region", { name: "内容修订结果" })).toHaveTextContent("目录发布已生效");
  });

  it("does not reopen a dismissed editor when its activation read finishes late", async () => {
    const user = userEvent.setup();
    const ports = createMockCatalogPorts({ scenario: "ready", publicationOutcome: "queued" });
    const currentPersonId = "foreground-publication";
    let finish!: (response: Awaited<ReturnType<ParameterCatalogRepository["getCatalog"]>>) => void;
    vi.spyOn(ports.catalog, "getCatalog").mockImplementation(async query => query?.catalogReleaseId ? readyCatalogDocument
      : new Promise(resolve => { finish = resolve; }));
    vi.spyOn(ports.catalog, "getPublication").mockImplementation(async id => ({ item: {
      ...catalogPublicationJob, id, status: "active", effective: true, isCurrent: true, currentness: "active"
    } }));
    const navigate = vi.fn();
    const view = render(<CatalogOrganizationSurface {...ports} currentPersonId={currentPersonId}
      organizationId={CATALOG_ORGANIZATION_ID} actor="org-admin" sessionPermissions={["catalog:author", "catalog:publish"]}
      search={`?definitionId=${activeDefinition.id}&catalogReleaseId=${CATALOG_RELEASE_ID}`} onAnchorChange={navigate} />);
    await user.click(screen.getByRole("button", { name: "打开定义编辑器" }));
    await user.type(await screen.findByLabelText("显示名"), "更新");
    await user.type(screen.getByLabelText("修改原因"), "跟踪已提交的修订");
    await user.click(screen.getByRole("button", { name: "保存内容修订" }));
    await waitFor(() => expect(finish).toBeTypeOf("function"), { timeout: 4000 });
    view.unmount();
    await act(async () => finish({ item: { ...readyCatalogDocument.item, catalogReleaseId: "crel_late" } }));
    expect(navigate).not.toHaveBeenCalled();
    const [record] = listDefinitionPublications(currentPersonId, CATALOG_ORGANIZATION_ID);
    expect(record?.definitionId).toBe(activeDefinition.id);
    forgetDefinitionPublication(currentPersonId, CATALOG_ORGANIZATION_ID, activeDefinition.id, record!.job.id);
  });

  it("ignores an automatic evidence check that finishes after the organization changes", async () => {
    const oldPorts = createMockCatalogPorts({ scenario: "ready" });
    let finishOldRead!: (value: Awaited<ReturnType<ParameterCatalogRepository["getCatalog"]>>) => void;
    const oldRead = vi.spyOn(oldPorts.catalog, "getCatalog").mockImplementationOnce(async () => readyCatalogDocument).mockImplementation(() =>
      new Promise((resolve) => { finishOldRead = resolve; }));
    const props = { actor: "org-admin" as const, sessionPermissions: ["catalog:author", "catalog:publish"],
      search: "?review=open", onAnchorChange: vi.fn(), currentPersonId: "person-admin" };
    const view = render(<CatalogOrganizationSurface {...props} organizationId={CATALOG_ORGANIZATION_ID}
      catalog={oldPorts.catalog} governance={oldPorts.governance} />);
    await userEvent.click(await screen.findByRole("button", { name: "处理审核" }));
    await waitFor(() => expect(oldRead).toHaveBeenCalledTimes(2));
    const newPorts = createMockCatalogPorts({ scenario: "ready" });
    vi.spyOn(newPorts.catalog, "listSubjects").mockResolvedValue({ ...lastPage, items: [registeredSubject, laterSubject] });
    view.rerender(<CatalogOrganizationSurface {...props} organizationId="new-org"
      catalog={newPorts.catalog} governance={newPorts.governance} />);
    await userEvent.click(await screen.findByRole("button", { name: "关闭" }));
    await userEvent.click(screen.getByRole("button", { name: "打开定义编辑器" }));
    await waitFor(() => expect(screen.queryByRole("status", { name: "正在读取主体列表" })).not.toBeInTheDocument());
    expect((await readSubjectOptions()).find((option) => option.textContent === laterSubject.canonicalName)).toBeDefined();
    await act(async () => { finishOldRead(readyCatalogDocument); });
    const options = await readSubjectOptions();
    expect(options).toHaveLength(2);
    expect(options.find((option) => option.textContent === laterSubject.canonicalName)).toHaveAttribute("data-value", laterSubject.id);
  });

  it("supplies all 101 subjects to the real editor selection boundary", async () => {
    const ports = createMockCatalogPorts({ scenario: "ready" });
    const second = deferredPage();
    const read = vi.spyOn(ports.catalog, "listSubjects").mockImplementation(async query =>
      query?.lifecycle === "retired" ? noRetiredSubjects : query?.cursor ? second.promise : firstPage);
    render(surface(ports.catalog));
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "打开定义编辑器" }));
    expect(await screen.findByRole("status", { name: "正在读取主体列表" })).toBeVisible();
    expect(screen.queryByRole("combobox", { name: "主体" })).not.toBeInTheDocument();
    expect(screen.queryByRole("textbox", { name: "属性键" })).not.toBeInTheDocument();
    expect(screen.getByRole("region", { name: "定义详情" })).toHaveTextContent(activeDefinition.subject.canonicalName);
    await act(async () => second.resolve(lastPage));
    const select = await screen.findByRole("combobox", { name: "主体" });
    const options = await readSubjectOptions(true);
    expect(options.find((option) => option.textContent === laterSubject.canonicalName)).toHaveAttribute("data-value", laterSubject.id);
    expect(options).toHaveLength(101);
    await user.click(select);
    await user.type(screen.getByRole("searchbox", { name: "搜索主体" }), laterSubject.canonicalName);
    await user.click(screen.getByRole("option", { name: laterSubject.canonicalName }));
    expect(select).toHaveAttribute("data-value", laterSubject.id);
    expect(read.mock.calls.map(([query]) => query)).toEqual([
      { catalogReleaseId: CATALOG_RELEASE_ID, limit: 100 },
      { catalogReleaseId: CATALOG_RELEASE_ID, limit: 100, lifecycle: "retired" },
      { catalogReleaseId: CATALOG_RELEASE_ID, limit: 100, cursor: "page-2" }
    ]);
  });

  it("keeps an edited draft through a read-only reload, second-page failure and retry", async () => {
    const initialPorts = createMockCatalogPorts({ scenario: "ready" });
    vi.spyOn(initialPorts.catalog, "listSubjects").mockImplementation(async query =>
      query?.lifecycle === "retired" ? noRetiredSubjects : query?.cursor ? lastPage : firstPage);
    const view = render(surface(initialPorts.catalog));
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "打开定义编辑器" }));
    const property = await screen.findByRole("textbox", { name: "属性键" });
    await user.clear(property);
    await user.type(property, "preserved-draft");

    const ports = createMockCatalogPorts({ scenario: "ready" });
    const second = deferredPage();
    const retrySecond = deferredPage();
    let nextPage = second.promise;
    const read = vi.spyOn(ports.catalog, "listSubjects").mockImplementation(async query =>
      query?.lifecycle === "retired" ? noRetiredSubjects : query?.cursor ? nextPage : firstPage);
    const publicationRead = vi.spyOn(ports.catalog, "getPublicationSurface");
    // Replacing the port reloads its collection without remounting the editor.
    view.rerender(surface(ports.catalog));
    expect(screen.getByRole("status", { name: "正在读取主体列表" })).toBeVisible();
    expect(screen.queryByRole("combobox", { name: "主体" })).not.toBeInTheDocument();
    expect(screen.queryByRole("textbox", { name: "属性键" })).not.toBeInTheDocument();
    await act(async () => second.reject(new Error("private transport diagnostic")));
    const error = await screen.findByRole("alert");
    expect(error).toHaveTextContent("无法读取主体列表，请重试。");
    expect(error).not.toHaveTextContent("private transport diagnostic");
    expect(screen.queryByRole("combobox", { name: "主体" })).not.toBeInTheDocument();
    expect(screen.queryByRole("textbox", { name: "属性键" })).not.toBeInTheDocument();
    nextPage = retrySecond.promise;
    await user.click(within(error).getByRole("button", { name: "重试" }));
    expect(screen.getByRole("status", { name: "正在读取主体列表" })).toBeVisible();
    expect(screen.queryByRole("textbox", { name: "属性键" })).not.toBeInTheDocument();
    await act(async () => retrySecond.resolve(lastPage));
    await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
    expect(await readSubjectOptions(true)).toHaveLength(101);
    expect(screen.getByRole("textbox", { name: "属性键" })).toHaveValue("preserved-draft");
    const expectedRead = [
      { catalogReleaseId: CATALOG_RELEASE_ID, limit: 100 },
      { catalogReleaseId: CATALOG_RELEASE_ID, limit: 100, lifecycle: "retired" },
      { catalogReleaseId: CATALOG_RELEASE_ID, limit: 100, cursor: "page-2" }
    ];
    expect(read.mock.calls.map(([query]) => query)).toEqual([...expectedRead, ...expectedRead]);
    expect(publicationRead).toHaveBeenCalledTimes(1);
  });

  it("refreshes the complete subject collection when the catalog surface epoch changes", async () => {
    const ports = createMockCatalogPorts({ scenario: "ready" });
    let refreshed = false;
    const read = vi.spyOn(ports.catalog, "listSubjects").mockImplementation(async query =>
      query?.lifecycle === "retired" ? noRetiredSubjects : refreshed ? { ...lastPage, items: [firstSubjects[0]] }
        : query?.cursor ? lastPage : firstPage);
    render(surface(ports.catalog));
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "打开定义编辑器" }));
    await waitFor(() => expect(screen.queryByRole("status", { name: "正在读取主体列表" })).not.toBeInTheDocument());
    expect(await readSubjectOptions(true)).toHaveLength(101);
    await user.clear(screen.getByRole("textbox", { name: "显示名" }));
    await user.type(screen.getByRole("textbox", { name: "显示名" }), "刷新时保留浏览上下文");
    refreshed = true;
    await user.click(screen.getByRole("button", { name: "刷新目录" }));
    await waitFor(() => expect(read).toHaveBeenCalledTimes(5));
    await waitFor(() => expect(screen.queryByRole("status", { name: "正在读取主体列表" })).not.toBeInTheDocument());
    const options = await readSubjectOptions();
    expect(options).toHaveLength(1);
    expect(options.some((option) => option.textContent === laterSubject.canonicalName)).toBe(false);
    expect(read.mock.calls[3]).toEqual([{ catalogReleaseId: CATALOG_RELEASE_ID, limit: 100 }]);
    expect(screen.getByRole("textbox", { name: "显示名" })).toHaveValue("刷新时保留浏览上下文");
  });

  it.each(["success", "failure"] as const)("ignores stale %s after the catalog changes", async (outcome) => {
    const oldPorts = createMockCatalogPorts({ scenario: "ready" });
    const stale = deferredPage();
    const oldRead = vi.spyOn(oldPorts.catalog, "listSubjects").mockImplementation(async query =>
      query?.lifecycle === "retired" ? noRetiredSubjects : query?.cursor ? stale.promise : firstPage);
    const view = render(surface(oldPorts.catalog));
    await waitFor(() => expect(oldRead).toHaveBeenCalledTimes(3));
    const newPorts = createMockCatalogPorts({ scenario: "ready" });
    vi.spyOn(newPorts.catalog, "listSubjects").mockResolvedValue({ ...lastPage, items: [registeredSubject, laterSubject] });
    view.rerender(surface(newPorts.catalog));
    await userEvent.setup().click(screen.getByRole("button", { name: "打开定义编辑器" }));
    await waitFor(() => expect(screen.queryByRole("status", { name: "正在读取主体列表" })).not.toBeInTheDocument());
    expect((await readSubjectOptions()).find((option) => option.textContent === laterSubject.canonicalName)).toHaveAttribute("data-value", laterSubject.id);
    await act(async () => outcome === "success" ? stale.resolve({ ...lastPage, items: firstSubjects }) : stale.reject(new Error("stale")));
    const options = await readSubjectOptions();
    expect(options).toHaveLength(2);
    expect(options.find((option) => option.textContent === laterSubject.canonicalName)).toHaveAttribute("data-value", laterSubject.id);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
});

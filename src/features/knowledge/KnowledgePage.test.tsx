import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { createMockKnowledgeFixtures, createMockKnowledgeRepository } from "@/infrastructure/mock/mockKnowledgeRepository";
import type { KnowledgeEntry, KnowledgeSearchResponse } from "@/domain/knowledge/types";
import { KnowledgePage } from "./KnowledgePage";

const editorCapability = { userId: "u-xu-yun", canView: true, canEdit: true, canManage: false };
const viewerCapability = { userId: "u-viewer", canView: true, canEdit: false, canManage: false };

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

function renderPage(
  overrides: Partial<{ capability: typeof editorCapability; askXiaozeEnabled: boolean; initialEntryId: string | null }> = {}
) {
  const repository = createMockKnowledgeRepository();
  const utils = render(
    <KnowledgePage
      repository={repository}
      capability={overrides.capability ?? editorCapability}
      askXiaozeEnabled={overrides.askXiaozeEnabled ?? false}
      initialEntryId={overrides.initialEntryId ?? null}
    />
  );
  return { repository, ...utils };
}

describe("KnowledgePage", () => {
  it.each([
    ["编写条目", "新建 Markdown 条目", "创建草稿"],
    ["上传文件", "上传文件条目", "上传并创建草稿"]
  ])("retains a read-only draft on permission loss and clears it across organizations (%s)", async (item, title, submit) => {
    const { repository, rerender } = renderPage();
    const user = userEvent.setup();
    await screen.findByRole("table", { name: "知识条目列表" });
    const trigger = screen.getByRole("button", { name: "新建条目" });
    trigger.focus();
    await user.keyboard("{ArrowDown}");
    await user.click(screen.getByRole("menuitem", { name: item }));
    const dialog = within(screen.getByRole("dialog", { name: title }));
    await user.type(dialog.getByLabelText("条目标题"), "草稿");
    rerender(<KnowledgePage repository={repository} capability={{ ...editorCapability, canEdit: false }} />);
    expect(dialog.getByLabelText("条目标题")).toHaveValue("草稿");
    expect(dialog.getByLabelText("条目标题")).toHaveAttribute("readonly");
    expect(dialog.getByRole("button", { name: submit })).toBeDisabled();
    expect(dialog.getByRole("status")).toHaveTextContent("编辑权限已失效");
    rerender(<KnowledgePage repository={repository} capability={editorCapability} organizationId="other" />);
    expect(screen.queryByRole("dialog", { name: title })).toBeNull();
    await screen.findByRole("table", { name: "知识条目列表" });
  });

  it("offers creation once and returns focus to its menu trigger after cancelling", async () => {
    renderPage();
    const user = userEvent.setup();
    await screen.findByRole("table", { name: "知识条目列表" });
    const trigger = screen.getByRole("button", { name: "新建条目" });
    expect(screen.queryByRole("button", { name: "上传文件条目" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "批量导入" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "新建 Markdown 条目" })).not.toBeInTheDocument();
    await user.click(trigger);
    expect(screen.getAllByRole("menuitem").map((item) => item.textContent)).toEqual(["编写条目", "上传文件", "批量导入"]);
    await user.click(screen.getByRole("menuitem", { name: "编写条目" }));
    const editor = screen.getByRole("dialog", { name: "新建 Markdown 条目" });
    await user.click(within(editor).getByRole("button", { name: "取消" }));
    expect(trigger).toHaveFocus();
  });

  it("archives a draft from detail and corrects its title, tags and content without restoring it", async () => {
    const repository = createMockKnowledgeRepository({ canManage: false });
    const entry = await repository.createMarkdown({ title: "待归档草稿", tags: [], contentMarkdown: "旧正文" });
    render(<KnowledgePage repository={repository} capability={editorCapability} initialEntryId={entry.id} />);
    const user = userEvent.setup();
    const detail = await screen.findByRole("dialog", { name: new RegExp(entry.title) });
    await user.click(within(detail).getByRole("button", { name: "归档" }));
    await waitFor(() => expect(within(detail).getByRole("button", { name: "恢复为已发布" })).toBeEnabled());
    await user.click(within(detail).getByRole("button", { name: "编辑" }));
    const editor = await screen.findByRole("dialog", { name: /编辑知识条目/ });
    await user.clear(within(editor).getByLabelText("条目标题"));
    await user.type(within(editor).getByLabelText("条目标题"), "归档纠正");
    await user.type(within(editor).getByLabelText("标签（逗号分隔）"), "纠正");
    await user.clear(within(editor).getByLabelText("Markdown 内容"));
    await user.type(within(editor).getByLabelText("Markdown 内容"), "纠正正文");
    await user.click(within(editor).getByRole("button", { name: "保存为新修订" }));
    await screen.findByRole("dialog", { name: /归档纠正/ });
    expect(await repository.get(entry.id)).toMatchObject({ status: "archived", publishedAt: null, title: "归档纠正", tags: ["纠正"], contentMarkdown: "纠正正文", headRevisionNumber: 2 });
    expect((await repository.search("纠正正文")).items).toHaveLength(0);
    expect(await repository.listRevisions(entry.id)).toHaveLength(2);
    await user.click(screen.getByRole("button", { name: "恢复为已发布" }));
    await waitFor(async () => expect((await repository.get(entry.id))?.status).toBe("published"));
  });

  it.each(["draft", "archived"] as const)("saves %s file title and tags without selecting a replacement", async (status) => {
    const repository = createMockKnowledgeRepository();
    const entry = await repository.createFile({ title: "文件标题", tags: [], file: new File(["pdf"], "manual.pdf", { type: "application/pdf" }) });
    if (status === "archived") await repository.archive(entry.id);
    const update = vi.spyOn(repository, "update");
    render(<KnowledgePage repository={repository} capability={editorCapability} initialEntryId={entry.id} />);
    const user = userEvent.setup();
    const detail = await screen.findByRole("dialog", { name: new RegExp(entry.title) });
    await user.click(within(detail).getByRole("button", { name: "编辑" }));
    const editor = await screen.findByRole("dialog", { name: "编辑" });
    expect(within(editor).getByLabelText("替换文件（可选）")).toBeInTheDocument();
    await user.clear(within(editor).getByLabelText("条目标题"));
    await user.type(within(editor).getByLabelText("条目标题"), "新文件标题");
    await user.type(within(editor).getByLabelText("标签（逗号分隔）"), "修正");
    await user.click(within(editor).getByRole("button", { name: "保存" }));
    await screen.findByRole("dialog", { name: /新文件标题/ });
    expect(update).toHaveBeenCalledWith(entry.id, { expectedHeadRevisionNumber: 1, title: "新文件标题", tags: ["修正"] });
    expect(await repository.get(entry.id)).toMatchObject({ status, title: "新文件标题", tags: ["修正"], headRevisionNumber: 2, file: entry.file });
  });

  it("opens a historical PDF citation at its physical page and pins the file request", async () => {
    const repository = createMockKnowledgeRepository();
    const entry = (await repository.list()).items.find((item) => item.file?.contentType === "application/pdf")!;
    const revisionId = (await repository.listRevisions(entry.id))[0].id;
    await repository.update(entry.id, { expectedHeadRevisionNumber: entry.headRevisionNumber, title: "新修订" });
    const getFile = vi.spyOn(repository, "getFileObjectUrl").mockResolvedValue("blob:cited-pdf");
    const tab = { opener: window, location: { href: "" }, close: vi.fn() };
    const opened = vi.spyOn(window, "open").mockReturnValue(tab as unknown as Window);
    render(<KnowledgePage repository={repository} capability={viewerCapability} initialEntryId={entry.id} initialRevisionId={revisionId} initialPage="3" />);
    const detail = await screen.findByRole("dialog");
    expect(within(detail).getByText("引用位置：第 3 页")).toBeInTheDocument();
    expect(within(detail).getByText("引用的是历史修订")).toBeInTheDocument();
    await userEvent.setup().click(within(detail).getByRole("button", { name: "打开第 3 页" }));
    expect(getFile).toHaveBeenCalledWith(entry.id, revisionId);
    expect(opened).toHaveBeenCalledWith("", "_blank");
    expect(tab.location.href).toBe("blob:cited-pdf#page=3");
    expect(tab.opener).toBeNull();
    opened.mockRestore();
  });
  it("shows physical PDF pages beside snippets and leaves results without pages unchanged", async () => {
    const repository = createMockKnowledgeRepository();
    const base = (await repository.search("快充")).items[0];
    vi.spyOn(repository, "search").mockResolvedValue({
      items: [
        { ...base, entryId: "pdf-single", title: "单页 PDF", contentForm: "file", excerpt: "单页摘录", pageStart: 3, pageEnd: 3 },
        { ...base, entryId: "pdf-range", title: "跨页 PDF", contentForm: "file", excerpt: "跨页摘录", pageStart: 7, pageEnd: 9 },
        { ...base, entryId: "non-pdf", title: "其他格式", excerpt: "章节摘录" },
        { ...base, entryId: "legacy-pdf", title: "旧 PDF", contentForm: "file", excerpt: "旧摘录", pageStart: null, pageEnd: null }
      ],
      retrieval: { mode: "fts_only", vectorAvailable: false, embeddingConfigured: false }
    });
    render(<KnowledgePage repository={repository} capability={viewerCapability} />);
    const user = userEvent.setup();
    await screen.findByRole("table", { name: "知识条目列表" });
    await user.type(screen.getByRole("searchbox", { name: "检索知识库" }), "页码");
    await user.click(screen.getByRole("button", { name: "检索" }));
    const results = await screen.findByLabelText("检索结果");
    const single = within(results).getByRole("link", { name: /单页 PDF/ });
    const href = new URL(single.getAttribute("href")!, "http://localhost");
    expect(href.searchParams.get("entryId")).toBe("pdf-single");
    expect(href.searchParams.get("revisionId")).toBe(base.revisionId);
    expect(href.searchParams.get("page")).toBe("3");
    expect(within(single).getByText("第 3 页")).toBeInTheDocument();
    expect(within(single).getByText("单页摘录")).toBeInTheDocument();
    const range = within(results).getByRole("link", { name: /跨页 PDF/ });
    expect(within(range).getByText("第 7–9 页")).toBeInTheDocument();
    expect(within(range).getByText("跨页摘录")).toBeInTheDocument();
    expect(within(results).getByRole("link", { name: /其他格式/ })).toHaveTextContent("章节摘录");
    expect(within(results).getByRole("link", { name: /其他格式/ })).toHaveAttribute("href", "/knowledge?entryId=non-pdf");
    expect(within(results).getByRole("link", { name: /旧 PDF/ })).toHaveAttribute("href", "/knowledge?entryId=legacy-pdf");
    expect(within(results).getAllByText(/^第 .* 页$/)).toHaveLength(2);
  });

  it("refuses a missing cited revision rather than opening the head file", async () => {
    const repository = createMockKnowledgeRepository();
    const entry = (await repository.list()).items.find((item) => item.file?.contentType === "application/pdf")!;
    render(<KnowledgePage repository={repository} capability={viewerCapability} initialEntryId={entry.id} initialRevisionId="missing" initialPage="2" />);
    expect(await screen.findByText("引用的知识条目不存在或不可访问。")).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("can reopen the same search citation after closing its detail", async () => {
    const repository = createMockKnowledgeRepository();
    const entry = (await repository.list()).items.find((item) => item.file?.contentType === "application/pdf")!;
    const revision = (await repository.listRevisions(entry.id))[0];
    vi.spyOn(repository, "search").mockResolvedValue({ items: [{ entryId: entry.id, revisionId: revision.id, title: entry.title, tags: entry.tags, contentForm: "file", excerpt: "PDF 摘录", updatedAt: entry.updatedAt, pageStart: 2, pageEnd: 2 }], retrieval: { mode: "fts_only", vectorAvailable: false, embeddingConfigured: false } });
    render(<KnowledgePage repository={repository} capability={viewerCapability} />);
    const user = userEvent.setup();
    await user.type(screen.getByRole("searchbox", { name: "检索知识库" }), "PDF");
    await user.click(screen.getByRole("button", { name: "检索" }));
    const link = await within(await screen.findByLabelText("检索结果")).findByRole("link");
    await user.click(link);
    expect(await screen.findByText("引用位置：第 2 页")).toBeInTheDocument();
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "关闭" }));
    await user.click(link);
    expect(await screen.findByText("引用位置：第 2 页")).toBeInTheDocument();
  });

  it.each([
    ["文件不可访问", "文件不可访问"],
    ["File unavailable", "打开引用页失败，请稍后重试。"]
  ])("reports open-page failures (%s) without leaving a blank tab", async (message, copy) => {
    const repository = createMockKnowledgeRepository();
    const entry = (await repository.list()).items.find((item) => item.file?.contentType === "application/pdf")!;
    const revision = (await repository.listRevisions(entry.id))[0];
    vi.spyOn(repository, "getFileObjectUrl").mockRejectedValue(new Error(message));
    const tab = { opener: window, location: { href: "" }, close: vi.fn() };
    const opened = vi.spyOn(window, "open").mockReturnValue(tab as unknown as Window);
    render(<KnowledgePage repository={repository} capability={viewerCapability} initialEntryId={entry.id} initialRevisionId={revision.id} initialPage="2" />);
    const detail = await screen.findByRole("dialog");
    expect(within(detail).queryByText("引用的是历史修订")).not.toBeInTheDocument();
    await userEvent.setup().click(within(detail).getByRole("button", { name: "打开第 2 页" }));
    expect(await within(detail).findByText(copy)).toBeInTheDocument();
    expect(tab.close).toHaveBeenCalledOnce();
    opened.mockRestore();
  });

  it("opens non-PDF search results without loading revisions", async () => {
    const repository = createMockKnowledgeRepository();
    const result = (await repository.search("快充")).items[0];
    const revisions = vi.spyOn(repository, "listRevisions");
    vi.spyOn(repository, "search").mockResolvedValue({ items: [result], retrieval: { mode: "fts_only", vectorAvailable: false, embeddingConfigured: false } });
    render(<KnowledgePage repository={repository} capability={viewerCapability} />);
    const user = userEvent.setup();
    await user.type(screen.getByRole("searchbox", { name: "检索知识库" }), "快充");
    await user.click(screen.getByRole("button", { name: "检索" }));
    const link = within(await screen.findByLabelText("检索结果")).getByRole("link");
    expect(link).toHaveAttribute("href", `/knowledge?entryId=${result.entryId}`);
    await user.click(link);
    expect(await screen.findByRole("dialog")).toBeInTheDocument();
    expect(revisions).not.toHaveBeenCalled();
  });

  it.each(["0", "-1", "1.5", "NaN", "9007199254740992"])("ignores invalid physical page %s", async (page) => {
    const repository = createMockKnowledgeRepository();
    const entry = (await repository.list()).items.find((item) => item.file?.contentType === "application/pdf")!;
    render(<KnowledgePage repository={repository} capability={viewerCapability} initialEntryId={entry.id} initialPage={page} />);
    const detail = await screen.findByRole("dialog");
    expect(within(detail).queryByText(/引用位置/)).not.toBeInTheDocument();
    expect(within(detail).queryByRole("button", { name: /打开第/ })).not.toBeInTheDocument();
  });

  it("shows origin in the list and detail and filters by origin", async () => {
    const repository = createMockKnowledgeRepository();
    const uploadedMarkdown = await repository.createMarkdown({ title: "上传的 Markdown", tags: [], contentMarkdown: "文档内容", origin: "uploaded" });
    expect((await repository.list({ origin: "uploaded" })).items.map((entry) => entry.id)).toContain(uploadedMarkdown.id);
    expect((await repository.list({ origin: "authored" })).items.map((entry) => entry.id)).not.toContain(uploadedMarkdown.id);
    render(<KnowledgePage repository={repository} capability={editorCapability} />);
    const user = userEvent.setup();
    const table = await screen.findByRole("table", { name: "知识条目列表" });
    expect(within(table).getByRole("columnheader", { name: /来源/ })).toBeInTheDocument();
    const row = within(table).getByText("MT5788 无线充手册摘录").closest("tr")!;
    expect(within(row).getByText("上传")).toBeInTheDocument();
    await user.click(within(row).getByText("MT5788 无线充手册摘录"));
    const detail = await screen.findByRole("dialog", { name: /MT5788 无线充手册摘录/ });
    expect(within(detail).getByText("上传")).toHaveAttribute("data-origin", "uploaded");
    await user.keyboard("{Escape}");
    await user.click(screen.getByRole("button", { name: "筛选来源" }));
    for (const label of ["手动编写", "上传", "沉淀", "小泽草稿", "技能包导入"]) {
      expect(screen.getByRole("checkbox", { name: label })).toBeInTheDocument();
    }
    await user.click(screen.getByRole("checkbox", { name: "上传" }));
    await user.keyboard("{Escape}");
    expect(within(table).queryByText("快充温控调参经验")).not.toBeInTheDocument();
    expect(within(table).getByText("MT5788 无线充手册摘录")).toBeInTheDocument();
    expect(within(table).getByText("上传的 Markdown")).toBeInTheDocument();
    await user.type(screen.getByRole("searchbox", { name: "检索知识库" }), "快充温控");
    await user.click(screen.getByRole("button", { name: "检索" }));
    expect(await screen.findByText("快充温控调参经验")).toBeInTheDocument();
  });

  it.each([
    ["无可提取文本", "不可检索：无可提取文本"],
    ["ENOENT /srv/knowledge/extractor.js", "不可检索：服务暂时不可用，请稍后重试。"]
  ])("warns that a textless file is unsearchable and offers replacement from detail: %s", async (extractionError, expectedMessage) => {
    const fixtures = createMockKnowledgeFixtures();
    const entry = fixtures.entries.find((item) => item.id === "mock-kb-4")!;
    entry.file!.extractionError = extractionError;
    const repository = createMockKnowledgeRepository({}, fixtures);
    render(<KnowledgePage repository={repository} capability={editorCapability} />);
    const table = await screen.findByRole("table", { name: "知识条目列表" });
    const row = within(table).getByText(entry.title).closest("tr")!;
    expect(within(row).getByText("不可检索")).toBeInTheDocument();
    expect(within(table).getAllByText("不可检索")).toHaveLength(1);
    await userEvent.click(within(row).getByRole("button", { name: "查看" }));
    const detail = await screen.findByRole("dialog", { name: /旧版工艺规范/ });
    expect(within(detail).getByText((text) => text.startsWith(expectedMessage))).toBeInTheDocument();
    expect(detail).not.toHaveTextContent("ENOENT");
    expect(within(detail).getByText(/替换为包含可提取文本的文件/)).toBeInTheDocument();
    await userEvent.click(within(detail).getByRole("button", { name: "编辑" }));
    const replace = await screen.findByRole("dialog", { name: "编辑" });
    const user = userEvent.setup();
    await user.upload(within(replace).getByLabelText("替换文件（可选）"), new File(["Readable text"], "readable.txt", { type: "text/plain" }));
    await user.click(within(replace).getByRole("button", { name: "保存" }));
    const recovered = await screen.findByRole("dialog", { name: /旧版工艺规范/ });
    expect(within(recovered).getByText("提取成功")).toBeInTheDocument();
    expect(within(recovered).queryByText(/不可检索/)).not.toBeInTheDocument();
    await user.keyboard("{Escape}");
    expect(within(table).queryByText("不可检索")).not.toBeInTheDocument();
  });

  it("explains extraction failure to viewers without granting file replacement", async () => {
    renderPage({ capability: viewerCapability, initialEntryId: "mock-kb-4" });
    const detail = await screen.findByRole("dialog", { name: /旧版工艺规范/ });
    expect(within(detail).getByText(/不可检索/)).toBeInTheDocument();
    expect(within(detail).queryByRole("button", { name: "编辑" })).not.toBeInTheDocument();
  });

  it("shows unavailable statistics through cold failure and restores counts only after a successful list", async () => {
    const repository = createMockKnowledgeRepository();
    const entries = await repository.list();
    const cold = deferred<{ items: KnowledgeEntry[] }>();
    const retry = deferred<{ items: KnowledgeEntry[] }>();
    vi.spyOn(repository, "list").mockImplementationOnce(() => cold.promise)
      .mockImplementationOnce(() => retry.promise).mockResolvedValue(entries);
    render(<KnowledgePage repository={repository} capability={viewerCapability} />);
    const user = userEvent.setup();

    expect(screen.getByText("知识条目统计加载中…")).toBeInTheDocument();
    expect(screen.queryByText(/已发布 \d+ 条 · 草稿 \d+ 条/)).not.toBeInTheDocument();
    await act(async () => cold.reject(new Error("Request failed.")));
    expect(screen.getByText("知识条目统计暂不可用")).toBeInTheDocument();
    expect(screen.queryByText(/已发布 \d+ 条 · 草稿 \d+ 条/)).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "刷新" }));
    expect(screen.getByText("知识条目统计加载中…")).toBeInTheDocument();
    await act(async () => retry.resolve({ items: [] }));
    expect(screen.getByText("已发布 0 条 · 草稿 0 条")).toBeInTheDocument();
    expect(screen.getByText(/暂无知识条目/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "刷新" }));
    expect(await screen.findByText(`已发布 ${entries.items.filter((entry) => entry.status === "published").length} 条 · 草稿 ${entries.items.filter((entry) => entry.status === "draft").length} 条`)).toBeInTheDocument();
    expect(screen.queryByText("知识条目统计暂不可用")).not.toBeInTheDocument();
    expect(screen.queryByText("知识条目统计加载中…")).not.toBeInTheDocument();
  });

  it("recognizes a new citation completion even when get returns the same object", async () => {
    const repository = createMockKnowledgeRepository();
    const entry = (await repository.get("mock-kb-1"))!;
    vi.spyOn(repository, "get").mockResolvedValue(entry);
    const list = vi.spyOn(repository, "list");
    render(<KnowledgePage repository={repository} capability={viewerCapability} initialEntryId={entry.id} />);
    await screen.findByRole("dialog", { name: /快充温控调参经验/ });
    const pending = deferred<{ items: KnowledgeEntry[] }>();
    list.mockImplementationOnce(() => pending.promise);
    await userEvent.setup().click(screen.getByRole("button", { name: "刷新" }));
    await screen.findByRole("dialog", { name: /快充温控调参经验/ });
    await act(async () => pending.resolve({ items: [] }));
    expect(screen.getByRole("dialog", { name: /快充温控调参经验/ })).toBeInTheDocument();
  });

  it.each([
    { action: "publish", initial: "draft", button: "发布", expected: "已发布" },
    { action: "archive", initial: "published", button: "归档", expected: "已归档" },
    { action: "restore", initial: "archived", button: "恢复为已发布", expected: "已发布" },
  ] as const)("keeps a completed $action when the initial list returns its earlier snapshot, then accepts a later refresh", async ({ action, initial, button, expected }) => {
    const repository = createMockKnowledgeRepository();
    const entry = await repository.createMarkdown({ title: "并发状态条目", tags: [], contentMarkdown: "已审阅的知识内容" });
    if (initial === "published") await repository.publish(entry.id);
    if (initial === "archived") await repository.archive(entry.id);
    const staleRows = structuredClone(await repository.list());
    const pending = deferred<{ items: KnowledgeEntry[] }>();
    vi.spyOn(repository, "list").mockImplementationOnce(() => pending.promise);
    const mutation = vi.spyOn(repository, action);
    render(<KnowledgePage repository={repository} capability={editorCapability} initialEntryId={entry.id} />);
    const user = userEvent.setup();
    const detail = await screen.findByRole("dialog", { name: /并发状态条目/ });
    expect(screen.getByText("知识条目统计加载中…")).toBeInTheDocument();
    await user.click(within(detail).getByRole("button", { name: button }));
    await waitFor(() => expect(within(detail).getByText(expected, { exact: true })).toBeInTheDocument());
    expect(mutation).toHaveBeenCalledExactlyOnceWith(entry.id);

    await act(async () => pending.resolve(staleRows));
    expect(within(detail).getByText(expected, { exact: true })).toBeInTheDocument();
    expect(screen.queryByText("知识条目统计加载中…")).not.toBeInTheDocument();
    await user.click(within(detail).getByRole("button", { name: "关闭" }));
    const table = screen.getByRole("table", { name: "知识条目列表" });
    const row = within(table).getByText(entry.title).closest("tr")!;
    expect(within(row).getByText(expected, { exact: true })).toBeInTheDocument();

    if (action === "archive") await repository.restore(entry.id);
    else await repository.archive(entry.id);
    await user.click(screen.getByRole("button", { name: "刷新" }));
    await waitFor(() => expect(within(row).getByText(action === "archive" ? "已发布" : "已归档", { exact: true })).toBeInTheDocument());
  });

  it("suppresses the shared table fallback after a failed empty list", async () => {
    const repository = createMockKnowledgeRepository();
    vi.spyOn(repository, "list").mockRejectedValue(new Error("Request failed."));
    render(<KnowledgePage repository={repository} capability={viewerCapability} />);
    await screen.findByRole("alert");
    expect(screen.queryByText("当前筛选条件下没有数据。")).not.toBeInTheDocument();
    expect(screen.queryByText(/暂无知识条目/)).not.toBeInTheDocument();
  });

  it.each(["stale", "omitted", "retry-stale", "retry-omitted"])("keeps a fresh citation when the pending list is %s, and refreshes it later", async (snapshot) => {
    const repository = createMockKnowledgeRepository();
    const entry = (await repository.get("mock-kb-1"))!;
    const fresh = { ...entry, headRevisionNumber: 3, contentMarkdown: "当前引用修订三" };
    const later = { ...fresh, headRevisionNumber: 4, contentMarkdown: "稍后引用修订四" };
    const list = deferred<{ items: KnowledgeEntry[] }>();
    const listSpy = vi.spyOn(repository, "list");
    const get = vi.spyOn(repository, "get");
    const retry = snapshot.startsWith("retry-");
    if (retry) {
      listSpy.mockRejectedValueOnce(new Error("Request failed."));
      get.mockRejectedValueOnce(new Error("Request failed."));
    }
    listSpy.mockImplementationOnce(() => list.promise).mockResolvedValue({ items: [] });
    get.mockResolvedValueOnce(fresh).mockResolvedValueOnce(later);
    render(<KnowledgePage repository={repository} capability={viewerCapability} initialEntryId={entry.id} />);
    const user = userEvent.setup();
    if (retry) {
      await screen.findByRole("alert");
      await waitFor(() => expect(screen.getByRole("button", { name: "刷新" })).toBeEnabled());
      await user.click(screen.getByRole("button", { name: "刷新" }));
    }
    await screen.findByText("当前引用修订三");
    await act(async () => list.resolve({ items: snapshot.endsWith("stale") ? [entry] : [] }));
    expect(screen.getByText("当前引用修订三")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "刷新" }));
    await screen.findByText("稍后引用修订四");
    expect(get.mock.calls).toEqual(Array.from({ length: retry ? 3 : 2 }, () => [entry.id]));
    await user.keyboard("{Escape}");
    await user.click(screen.getByRole("button", { name: "刷新" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "刷新" })).toBeEnabled());
    expect(get).toHaveBeenCalledTimes(retry ? 3 : 2);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("keeps a failed search failed through list refresh until search is retried", async () => {
    const repository = createMockKnowledgeRepository();
    const search = vi.spyOn(repository, "search").mockRejectedValueOnce(new Error("Request failed."));
    render(<KnowledgePage repository={repository} capability={viewerCapability} />);
    const user = userEvent.setup();
    await screen.findByText("快充温控调参经验");
    await user.type(screen.getByRole("searchbox", { name: "检索知识库" }), "不存在");
    await user.click(screen.getByRole("button", { name: "检索" }));
    await screen.findByText("检索失败，请稍后重试。");
    const list = deferred<{ items: KnowledgeEntry[] }>();
    vi.spyOn(repository, "list").mockImplementationOnce(() => list.promise);
    await user.click(screen.getByRole("button", { name: "刷新" }));
    expect(screen.getByText("检索失败，请稍后重试。")).toBeInTheDocument();
    expect(screen.queryByText(/命中 0 条/)).not.toBeInTheDocument();
    expect(search).toHaveBeenCalledTimes(1);
    await act(async () => list.resolve({ items: [] }));
    expect(screen.getByText("检索失败，请稍后重试。")).toBeInTheDocument();
    expect(screen.queryByText("没有命中已发布的知识条目。")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "检索" }));
    await screen.findByText("没有命中已发布的知识条目。");
    expect(search).toHaveBeenCalledTimes(2);
  });

  it("retains list failure through successful empty search and clear", async () => {
    const repository = createMockKnowledgeRepository();
    vi.spyOn(repository, "list").mockRejectedValue(new Error("Request failed."));
    render(<KnowledgePage repository={repository} capability={viewerCapability} />);
    await screen.findByRole("alert");
    const user = userEvent.setup();
    await user.type(screen.getByRole("searchbox", { name: "检索知识库" }), "不存在");
    await user.click(screen.getByRole("button", { name: "检索" }));
    await screen.findByText("没有命中已发布的知识条目。");
    await user.click(screen.getByRole("button", { name: "清除检索" }));
    expect(screen.getByText("知识条目加载失败，请稍后重试。")).toBeInTheDocument();
    expect(screen.queryByText(/暂无知识条目/)).not.toBeInTheDocument();
    expect(screen.queryByText("当前筛选条件下没有数据。")).not.toBeInTheDocument();
  });

  it.each(["resolve", "reject"])("ignores an old repository list's late %s and finally", async (outcome) => {
    const old = createMockKnowledgeRepository();
    const current = createMockKnowledgeRepository();
    const oldEntry = (await old.get("mock-kb-1"))!;
    const entry = { ...oldEntry, id: "current-id", title: "当前库条目", contentMarkdown: "当前库内容" };
    const oldList = deferred<{ items: KnowledgeEntry[] }>();
    const newList = deferred<{ items: KnowledgeEntry[] }>();
    vi.spyOn(old, "list").mockImplementation(() => oldList.promise);
    vi.spyOn(current, "list").mockImplementation(() => newList.promise);
    vi.spyOn(current, "get").mockResolvedValue(entry);
    const { rerender } = render(<KnowledgePage repository={old} capability={viewerCapability} />);
    rerender(<KnowledgePage repository={current} capability={viewerCapability} initialEntryId={entry.id} />);
    await screen.findByText("当前库内容");
    await act(async () => { if (outcome === "resolve") oldList.resolve({ items: [oldEntry] }); else oldList.reject(new Error("旧列表错误")); });
    expect(screen.getByRole("button", { name: "刷新" })).toBeDisabled();
    expect(screen.getByText("当前库内容")).toBeInTheDocument();
    expect(screen.queryByText("旧列表错误")).not.toBeInTheDocument();
    expect(screen.queryByText("快充温控调参经验")).not.toBeInTheDocument();
    await act(async () => newList.resolve({ items: [entry] }));
    expect(screen.getByRole("button", { name: "刷新" })).toBeEnabled();
  });

  it.each(["resolve", "reject"])("clears old repository state and ignores its late search %s", async (outcome) => {
    const old = createMockKnowledgeRepository();
    const current = createMockKnowledgeRepository();
    const searchResult = await old.search("快充");
    const oldSearch = deferred<KnowledgeSearchResponse>();
    vi.spyOn(old, "search").mockImplementation(() => oldSearch.promise);
    vi.spyOn(current, "list").mockResolvedValue({ items: [] });
    const { rerender } = render(<KnowledgePage repository={old} capability={viewerCapability} />);
    const user = userEvent.setup();
    await screen.findByText("快充温控调参经验");
    await user.type(screen.getByRole("searchbox", { name: "检索知识库" }), "快充");
    await user.click(screen.getByRole("button", { name: "检索" }));
    rerender(<KnowledgePage repository={current} capability={viewerCapability} />);
    await act(async () => { if (outcome === "resolve") oldSearch.resolve(searchResult); else oldSearch.reject(new Error("旧检索错误")); });
    expect(screen.queryByLabelText("检索结果")).not.toBeInTheDocument();
    expect(screen.queryByText("快充温控调参经验")).not.toBeInTheDocument();
    expect(screen.queryByText("旧检索错误")).not.toBeInTheDocument();
    expect(screen.getByRole("searchbox", { name: "检索知识库" })).toHaveValue("");
    expect(screen.getByRole("button", { name: "检索" })).toBeEnabled();
    expect(screen.getByText(/暂无知识条目/)).toBeInTheDocument();
  });

  it("recovers the same failed citation on refresh without reopening a closed successful detail", async () => {
    const repository = createMockKnowledgeRepository();
    const get = vi.spyOn(repository, "get").mockRejectedValueOnce(new Error("Request failed."));
    vi.spyOn(repository, "list").mockRejectedValueOnce(new Error("Request failed."));
    render(<KnowledgePage repository={repository} capability={viewerCapability} initialEntryId="mock-kb-1" />);
    const user = userEvent.setup();

    expect(await screen.findByText("知识条目加载失败，请稍后重试。")).toBeInTheDocument();
    expect(screen.queryByText(/暂无知识条目/)).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "刷新" }));
    const detail = await screen.findByRole("dialog", { name: /快充温控调参经验/ });
    expect(within(detail).getByText(/当电池温度超过 45 度/)).toBeInTheDocument();
    expect(get.mock.calls).toEqual([["mock-kb-1"], ["mock-kb-1"]]);
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    await user.click(screen.getByRole("button", { name: "刷新" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "刷新" })).toBeEnabled());
    expect(get).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("does not describe failed search results as zero successful matches", async () => {
    const repository = createMockKnowledgeRepository();
    vi.spyOn(repository, "search").mockRejectedValue(new Error("Request failed."));
    render(<KnowledgePage repository={repository} capability={viewerCapability} />);
    const user = userEvent.setup();
    await screen.findByText("快充温控调参经验");
    await user.type(screen.getByRole("searchbox", { name: "检索知识库" }), "快充");
    await user.click(screen.getByRole("button", { name: "检索" }));
    expect(await screen.findByText("检索失败，请稍后重试。")).toBeInTheDocument();
    expect(screen.queryByText("没有命中已发布的知识条目。")).not.toBeInTheDocument();
    expect(screen.queryByText(/命中 0 条/)).not.toBeInTheDocument();
  });

  it.each([null, "different-id"])("shows an unavailable citation without opening a replacement (%s)", async (replacementId) => {
    const repository = createMockKnowledgeRepository();
    const entry = await repository.get("mock-kb-1");
    vi.spyOn(repository, "list").mockResolvedValue({ items: [] });
    vi.spyOn(repository, "get").mockResolvedValue(replacementId && entry ? { ...entry, id: replacementId } : null);
    render(<KnowledgePage repository={repository} capability={viewerCapability} initialEntryId="missing-id" />);
    expect(await screen.findByText("引用的知识条目不存在或不可访问。")).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.queryByText(/暂无知识条目/)).not.toBeInTheDocument();
    expect(screen.queryByText("当前筛选条件下没有数据。")).not.toBeInTheDocument();
  });

  it("keeps the selected row open when a pending citation resolves later", async () => {
    const repository = createMockKnowledgeRepository();
    const cited = await repository.get("mock-kb-2");
    const pending = deferred<KnowledgeEntry | null>();
    vi.spyOn(repository, "get").mockReturnValueOnce(pending.promise);
    render(<KnowledgePage repository={repository} capability={viewerCapability} initialEntryId="mock-kb-2" />);
    expect(repository.get).toHaveBeenCalledWith("mock-kb-2");
    const table = await screen.findByRole("table", { name: "知识条目列表" });
    await userEvent.setup().click(within(table).getByText("快充温控调参经验"));
    const selected = await screen.findByRole("dialog", { name: /快充温控调参经验/ });
    await act(async () => pending.resolve(cited));
    expect(selected).toHaveAccessibleName(/快充温控调参经验/);
    expect(selected).toBeVisible();
  });

  it.each(["resolve", "reject"])("ignores a superseded citation's late %s", async (outcome) => {
    const repository = createMockKnowledgeRepository();
    const oldEntry = await repository.get("mock-kb-1");
    let resolve!: (value: typeof oldEntry) => void;
    let reject!: (error: Error) => void;
    vi.spyOn(repository, "get").mockImplementationOnce(() => new Promise((yes, no) => { resolve = yes; reject = no; }));
    const { rerender, unmount } = render(<KnowledgePage repository={repository} capability={viewerCapability} initialEntryId="mock-kb-1" />);
    rerender(<KnowledgePage repository={repository} capability={viewerCapability} initialEntryId="mock-kb-2" />);
    await screen.findByRole("dialog", { name: /SC8562 充电泵比率切换草稿/ });
    await act(async () => { if (outcome === "resolve") resolve(oldEntry); else reject(new Error("旧引用错误")); });
    expect(screen.getByRole("dialog", { name: /SC8562 充电泵比率切换草稿/ })).toBeInTheDocument();
    expect(screen.queryByText("旧引用错误")).not.toBeInTheDocument();
    unmount();
  });

  it("handles a citation rejection after unmount", async () => {
    const repository = createMockKnowledgeRepository();
    let reject!: (error: Error) => void;
    vi.spyOn(repository, "get").mockImplementationOnce(() => new Promise((_, no) => { reject = no; }));
    const { unmount } = render(<KnowledgePage repository={repository} capability={viewerCapability} initialEntryId="mock-kb-1" />);
    unmount();
    await act(async () => reject(new Error("Request failed.")));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("presents citation permission errors while preserving rows after a failed refresh", async () => {
    const { WiseEffApiError } = await import("@/infrastructure/http/apiClient");
    const repository = createMockKnowledgeRepository();
    vi.spyOn(repository, "get").mockRejectedValue(new WiseEffApiError("FORBIDDEN", "Forbidden", {}, "req-kb-citation"));
    const list = vi.spyOn(repository, "list");
    render(<KnowledgePage repository={repository} capability={viewerCapability} initialEntryId="foreign-entry" />);
    expect(await screen.findByText("没有权限执行该操作。")).toBeInTheDocument();
    await screen.findByText("快充温控调参经验");
    list.mockRejectedValueOnce(new Error("Request failed."));
    await userEvent.setup().click(screen.getByRole("button", { name: "刷新" }));
    expect(await screen.findByText("知识条目加载失败，请稍后重试。")).toBeInTheDocument();
    expect(screen.getByText("快充温控调参经验")).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("shows empty-library guidance only after a successful empty list", async () => {
    const repository = createMockKnowledgeRepository();
    vi.spyOn(repository, "list").mockResolvedValue({ items: [] });
    render(<KnowledgePage repository={repository} capability={viewerCapability} />);
    expect(await screen.findByText(/暂无知识条目/)).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("lists knowledge entries with status badges and extraction status", async () => {
    renderPage();

    const table = await screen.findByRole("table", { name: "知识条目列表" });
    expect(within(table).getByText("快充温控调参经验")).toBeInTheDocument();
    expect(within(table).getAllByText("已发布").length).toBeGreaterThan(0);
    expect(within(table).getAllByText("草稿").length).toBeGreaterThan(0);
    expect(within(table).getByText("提取失败")).toBeInTheDocument();
  });

  it("hides create and upload actions from view-only users", async () => {
    renderPage({ capability: viewerCapability });

    await screen.findByRole("table", { name: "知识条目列表" });
    expect(screen.queryByRole("button", { name: /新建条目/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /上传文件条目/ })).not.toBeInTheDocument();
  });

  it("searches published entries only and states the retrieval mode honestly", async () => {
    renderPage();
    const user = userEvent.setup();

    await screen.findByRole("table", { name: "知识条目列表" });
    await user.type(screen.getByRole("searchbox", { name: "检索知识库" }), "快充");
    await user.click(screen.getByRole("button", { name: "检索" }));

    const results = await screen.findByLabelText("检索结果");
    expect(within(results).getByText("快充温控调参经验")).toBeInTheDocument();
    expect(within(results).getByText(/检索模式：仅全文检索/)).toBeInTheDocument();
    // The draft entry mentions sc8562 but drafts stay out of retrieval.
    await user.clear(screen.getByRole("searchbox", { name: "检索知识库" }));
    await user.type(screen.getByRole("searchbox", { name: "检索知识库" }), "充电泵比率切换");
    await user.click(screen.getByRole("button", { name: "检索" }));
    expect(await screen.findByText("没有命中已发布的知识条目。")).toBeInTheDocument();
  });

  it("shows the ask-the-knowledge-base entry in API mode only and dispatches the Xiaoze handoff", async () => {
    renderPage({ askXiaozeEnabled: true });
    const user = userEvent.setup();
    const handoff = new Promise<Event>((resolve) => {
      window.addEventListener("wiseeff:xiaoze-open-handoff", resolve, { once: true });
    });

    await screen.findByRole("table", { name: "知识条目列表" });
    await user.click(screen.getByRole("button", { name: /问小泽/ }));
    const event = (await handoff) as CustomEvent<{ preset: string }>;
    expect(event.detail.preset).toBe("knowledge-ask");
  });

  it("hides the ask entry when Xiaoze is unavailable (mock mode)", async () => {
    renderPage({ askXiaozeEnabled: false });
    await screen.findByRole("table", { name: "知识条目列表" });
    expect(screen.queryByRole("button", { name: /问小泽/ })).not.toBeInTheDocument();
  });

  it("opens the entry detail from a citation deep link (?entryId=…)", async () => {
    renderPage({ initialEntryId: "mock-kb-1" });
    const detail = await screen.findByRole("dialog", { name: /快充温控调参经验/ });
    expect(within(detail).getByText(/当电池温度超过 45 度/)).toBeInTheDocument();
  });

  it("creates a markdown draft through the split editor", async () => {
    renderPage();
    const user = userEvent.setup();

    await screen.findByRole("table", { name: "知识条目列表" });
    await user.click(screen.getByRole("button", { name: "新建条目" }));
    await user.click(screen.getByRole("menuitem", { name: "编写条目" }));

    const dialog = await screen.findByRole("dialog", { name: "新建 Markdown 条目" });
    await user.type(within(dialog).getByLabelText("条目标题"), "全新调参笔记");
    await user.type(within(dialog).getByLabelText("标签（逗号分隔）"), "tuning, project-aurora");
    await user.type(within(dialog).getByLabelText("Markdown 内容"), "# 摘要");
    expect(within(dialog).getByLabelText("预览").innerHTML).toContain("<h1>摘要</h1>");
    await user.click(within(dialog).getByRole("button", { name: "创建草稿" }));

    await waitFor(() => expect(screen.queryByRole("dialog", { name: "新建 Markdown 条目" })).not.toBeInTheDocument());
    // The new entry opens in the detail dialog as a draft.
    const detail = await screen.findByRole("dialog", { name: /全新调参笔记/ });
    expect(within(detail).getByText("草稿")).toBeInTheDocument();
  });

  it("publishes a draft from the detail dialog", async () => {
    const { repository } = renderPage();
    const user = userEvent.setup();

    const table = await screen.findByRole("table", { name: "知识条目列表" });
    await user.click(within(table).getByText("SC8562 充电泵比率切换草稿"));

    const detail = await screen.findByRole("dialog", { name: /SC8562 充电泵比率切换草稿/ });
    await user.click(within(detail).getByRole("button", { name: "发布" }));

    await waitFor(async () => {
      const entry = await repository.get("mock-kb-2");
      expect(entry?.status).toBe("published");
    });
  });

  it("invalidates an open restore confirmation even when edit permissions return", async () => {
    const { repository, rerender } = renderPage();
    const restore = vi.spyOn(repository, "restoreRevision");
    const user = userEvent.setup();
    const row = (await screen.findByText("快充温控调参经验")).closest("tr")!;
    await user.click(within(row).getByRole("button", { name: /：更多$/ }));
    await user.click(screen.getByRole("menuitem", { name: "修订历史" }));
    const revisions = await screen.findByRole("dialog", { name: /修订历史/ });
    await user.click(await within(revisions).findByRole("button", { name: "查看修订 #1" }));
    await user.click(within(revisions).getByRole("button", { name: "恢复此版本" }));
    const confirm = await screen.findByRole("dialog", { name: "恢复修订 #1" });
    rerender(<KnowledgePage repository={repository} capability={{ ...editorCapability, canEdit: false }} />);
    expect(confirm).not.toBeInTheDocument();
    expect(within(revisions).queryByRole("button", { name: "恢复此版本" })).not.toBeInTheDocument();
    rerender(<KnowledgePage repository={repository} capability={editorCapability} />);
    expect(within(revisions).getByRole("button", { name: "恢复此版本" })).toBeEnabled();
    expect(screen.queryByRole("dialog", { name: "恢复修订 #1" })).not.toBeInTheDocument();
    expect(restore).not.toHaveBeenCalled();
  });

  it("ignores an old deep-link deletion when a different organization has taken over", async () => {
    const repository = createMockKnowledgeRepository();
    const onNavigate = vi.fn();
    const pending = deferred<void>();
    const remove = vi.spyOn(repository, "hardDelete").mockImplementationOnce(() => pending.promise);
    const capability = { ...editorCapability, canManage: true };
    const { rerender } = render(<KnowledgePage repository={repository} capability={capability}
      organizationId="old" initialEntryId="mock-kb-1" onNavigate={onNavigate} />);
    const user = userEvent.setup();
    const detail = await screen.findByRole("dialog", { name: /快充温控调参经验/ });
    await user.click(within(detail).getByRole("button", { name: "彻底删除" }));
    const confirm = await screen.findByRole("dialog", { name: /彻底删除/ });
    await user.click(within(confirm).getByRole("button", { name: "彻底删除" }));
    expect(remove).toHaveBeenCalledWith("mock-kb-1");
    rerender(<KnowledgePage repository={repository} capability={capability}
      organizationId="new" initialEntryId="mock-kb-2" onNavigate={onNavigate} />);
    const current = await screen.findByRole("dialog", { name: /SC8562 充电泵比率切换草稿/ });
    await act(async () => pending.resolve());
    expect(onNavigate).not.toHaveBeenCalled();
    expect(current).toBeVisible();
  });

  it("shows revision history and restores a prior revision as a new one", async () => {
    const { repository } = renderPage();
    const user = userEvent.setup();

    const table = await screen.findByRole("table", { name: "知识条目列表" });
    const row = within(table).getByText("快充温控调参经验").closest("tr")!;
    await user.click(within(row).getByRole("button", { name: /：更多$/ }));
    await user.click(screen.getByRole("menuitem", { name: "修订历史" }));

    const revisions = await screen.findByRole("dialog", { name: /修订历史/ });
    expect(within(revisions).getByText("修订 #2")).toBeInTheDocument();
    expect(within(revisions).getByText("修订 #1")).toBeInTheDocument();

    expect(within(revisions).queryByRole("button", { name: "恢复此版本" })).not.toBeInTheDocument();
    await user.click(within(revisions).getByRole("button", { name: "查看修订 #1" }));
    expect(within(revisions).getByLabelText("修订 #1 完整内容")).toHaveTextContent("初版");
    await user.click(within(revisions).getByRole("button", { name: "恢复此版本" }));
    const confirm = await screen.findByRole("dialog", { name: /恢复修订 #1/ });
    await user.click(within(confirm).getByRole("button", { name: "恢复为新修订" }));

    await waitFor(async () => {
      const entry = await repository.get("mock-kb-1");
      expect(entry?.headRevisionNumber).toBe(3);
      expect(entry?.contentMarkdown).toContain("初版");
    });
  });

  it("keeps restore confirmation open when the post-edit list refresh finishes late", async () => {
    const { repository } = renderPage({ initialEntryId: "mock-kb-1" });
    const user = userEvent.setup();
    const detail = await screen.findByRole("dialog", { name: /快充温控调参经验/ });
    const listEntries = repository.list.bind(repository);
    const refresh = deferred<{ items: KnowledgeEntry[] }>();
    const list = vi.spyOn(repository, "list").mockImplementationOnce(() => refresh.promise);
    const restore = vi.spyOn(repository, "restoreRevision");

    await user.click(within(detail).getByRole("button", { name: "编辑" }));
    const editor = await screen.findByRole("dialog", { name: "编辑知识条目" });
    await user.clear(within(editor).getByLabelText("Markdown 内容"));
    await user.type(within(editor).getByLabelText("Markdown 内容"), "新的修订正文");
    await user.click(within(editor).getByRole("button", { name: "保存为新修订" }));
    await waitFor(() => expect(editor).not.toBeInTheDocument());
    expect(list).toHaveBeenCalledTimes(1);

    await user.click(within(detail).getByRole("button", { name: "修订历史" }));
    const revisions = await screen.findByRole("dialog", { name: /修订历史/ });
    await user.click(await within(revisions).findByRole("button", { name: "查看修订 #1" }));
    await user.click(within(revisions).getByRole("button", { name: "恢复此版本" }));
    const confirm = await screen.findByRole("dialog", { name: "恢复修订 #1" });

    await act(async () => refresh.resolve(await listEntries()));
    expect(confirm).toBeInTheDocument();
    expect(within(revisions).getByLabelText("修订 #1 完整内容")).toHaveTextContent("初版");
    await user.click(within(confirm).getByRole("button", { name: "恢复为新修订" }));
    expect(restore).toHaveBeenCalledWith("mock-kb-1", expect.any(String), 3);
    await waitFor(async () => {
      expect(await repository.get("mock-kb-1")).toMatchObject({ headRevisionNumber: 4, contentMarkdown: expect.stringContaining("初版") });
      expect(revisions).not.toBeInTheDocument();
    });
  });

  it("keeps a restored revision when the post-edit list returns stale rows, then accepts a later refresh", async () => {
    const { repository } = renderPage();
    const user = userEvent.setup();
    const table = await screen.findByRole("table", { name: "知识条目列表" });
    await user.click(within(table).getByText("快充温控调参经验"));
    const detail = await screen.findByRole("dialog", { name: /快充温控调参经验/ });
    const listEntries = repository.list.bind(repository);
    const refresh = deferred<{ items: KnowledgeEntry[] }>();
    vi.spyOn(repository, "list").mockImplementationOnce(() => refresh.promise);

    await user.click(within(detail).getByRole("button", { name: "编辑" }));
    const editor = await screen.findByRole("dialog", { name: "编辑知识条目" });
    await user.clear(within(editor).getByLabelText("Markdown 内容"));
    await user.type(within(editor).getByLabelText("Markdown 内容"), "恢复前的新修订正文");
    await user.click(within(editor).getByRole("button", { name: "保存为新修订" }));
    await waitFor(() => expect(editor).not.toBeInTheDocument());
    const staleRows = await listEntries();
    expect(screen.getByText("知识条目统计加载中…")).toBeInTheDocument();

    await user.click(within(detail).getByRole("button", { name: "修订历史" }));
    const revisions = await screen.findByRole("dialog", { name: /修订历史/ });
    await user.click(await within(revisions).findByRole("button", { name: "查看修订 #1" }));
    await user.click(within(revisions).getByRole("button", { name: "恢复此版本" }));
    const confirm = await screen.findByRole("dialog", { name: "恢复修订 #1" });
    await user.click(within(confirm).getByRole("button", { name: "恢复为新修订" }));
    await waitFor(() => expect(revisions).not.toBeInTheDocument());
    expect(within(detail).getByText(/修订 #4/)).toBeInTheDocument();
    expect(within(detail).getByRole("region", { name: "条目内容" })).toHaveTextContent("初版:超温后直接降到 2A。");

    await act(async () => refresh.resolve(staleRows));
    expect(within(detail).getByText(/修订 #4/)).toBeInTheDocument();
    expect(within(detail).getByRole("region", { name: "条目内容" })).toHaveTextContent("初版:超温后直接降到 2A。");
    expect(screen.queryByText("知识条目统计加载中…")).not.toBeInTheDocument();
    await user.click(within(detail).getByRole("button", { name: "关闭" }));
    const restoredRow = within(table).getByText("快充温控调参经验").closest("tr")!;
    expect(within(restoredRow).getByText("修订 #4")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "刷新" })).toBeEnabled();

    await repository.update("mock-kb-1", { expectedHeadRevisionNumber: 4, contentMarkdown: "稍后修订的新正文" });
    await user.click(screen.getByRole("button", { name: "刷新" }));
    await within(table).findByText("修订 #5");
    await user.click(within(table).getByText("快充温控调参经验"));
    const refreshedDetail = await screen.findByRole("dialog", { name: /快充温控调参经验/ });
    expect(within(refreshedDetail).getByText(/修订 #5/)).toBeInTheDocument();
    expect(within(refreshedDetail).getByRole("region", { name: "条目内容" })).toHaveTextContent("稍后修订的新正文");
  });

  it("labels a retained revision whose author account was deleted", async () => {
    const repository = createMockKnowledgeRepository();
    const listRevisions = repository.listRevisions.bind(repository);
    vi.spyOn(repository, "listRevisions").mockImplementation(async (entryId) =>
      (await listRevisions(entryId)).map((revision, index) =>
        index === 0 ? { ...revision, authorUserId: null, historicalAttribution: {
          organization: { id: "original-org", name: "原组织", source: "recorded" as const },
          actors: { author_user_id: { id: "original-author", name: "注销前作者", source: "recorded" as const } }
        } } : revision
      )
    );
    render(
      <KnowledgePage
        repository={repository}
        capability={editorCapability}
        askXiaozeEnabled={false}
        initialEntryId={null}
      />
    );
    const user = userEvent.setup();

    const table = await screen.findByRole("table", { name: "知识条目列表" });
    await user.click(within(table).getByText("快充温控调参经验"));
    const detail = await screen.findByRole("dialog", { name: /快充温控调参经验/ });
    await user.click(within(detail).getByRole("button", { name: "修订历史" }));

    expect(await within(screen.getByRole("dialog", { name: /修订历史/ })).findByText(/注销前作者/)).toBeInTheDocument();
  });

  it("uploads a file entry and shows its extraction status", async () => {
    renderPage();
    const user = userEvent.setup();

    await screen.findByRole("table", { name: "知识条目列表" });
    await user.click(screen.getByRole("button", { name: "新建条目" }));
    await user.click(screen.getByRole("menuitem", { name: "上传文件" }));

    const dialog = await screen.findByRole("dialog", { name: "上传文件条目" });
    await user.type(within(dialog).getByLabelText("条目标题"), "上传的调参笔记");
    await user.upload(within(dialog).getByLabelText("选择文件"), new File(["hello"], "notes.pdf", { type: "application/pdf" }));
    await user.click(within(dialog).getByRole("button", { name: "上传并创建草稿" }));

    const detail = await screen.findByRole("dialog", { name: /上传的调参笔记/ });
    expect(within(detail).getByText("提取成功")).toBeInTheDocument();
    expect(within(detail).getByText("notes.pdf")).toBeInTheDocument();
  });

  it.each(["notes.md", "notes.txt"])("uploads %s as an editable draft with the document text", async (name) => {
    const { repository } = renderPage();
    const user = userEvent.setup();
    await screen.findByRole("table", { name: "知识条目列表" });
    await user.click(screen.getByRole("button", { name: "新建条目" }));
    await user.click(screen.getByRole("menuitem", { name: "上传文件" }));
    const dialog = await screen.findByRole("dialog", { name: "上传文件条目" });
    await user.type(within(dialog).getByLabelText("条目标题"), "上传正文");
    await user.upload(within(dialog).getByLabelText("选择文件"), new File(["# 上传\n正文"], name, { type: "text/plain" }));
    await user.click(within(dialog).getByRole("button", { name: "上传并创建草稿" }));
    const detail = await screen.findByRole("dialog", { name: /上传正文/ });
    expect(within(detail).getByText("上传", { selector: "[data-origin]" })).toBeInTheDocument();
    const uploaded = (await repository.list()).items.find((entry) => entry.title === "上传正文");
    expect(uploaded).toMatchObject({ contentForm: "markdown", status: "draft", origin: "uploaded", headRevisionNumber: 1, contentMarkdown: "# 上传\n正文", file: null });
    await user.click(within(detail).getByRole("button", { name: "编辑" }));
    const editor = await screen.findByRole("dialog", { name: "编辑知识条目" });
    expect(within(editor).getByLabelText("Markdown 内容")).toHaveValue("# 上传\n正文");
  });

  it.each([
    { content: new Uint8Array([0xc3, 0x28]), message: "文本文件必须使用有效的 UTF-8 编码，请转换编码后重新上传。" },
    { content: "a".repeat(200_001), message: "正文超过知识库 200,000 字符上限，请精简后重新上传。" }
  ])("keeps the upload dialog open with a clear error: $message", async ({ content, message }) => {
    const { repository } = renderPage();
    const user = userEvent.setup();
    await screen.findByRole("table", { name: "知识条目列表" });
    await user.click(screen.getByRole("button", { name: "新建条目" }));
    await user.click(screen.getByRole("menuitem", { name: "上传文件" }));
    const dialog = await screen.findByRole("dialog", { name: "上传文件条目" });
    await user.type(within(dialog).getByLabelText("条目标题"), "无效正文");
    await user.upload(within(dialog).getByLabelText("选择文件"), new File([content], "invalid.md", { type: "text/markdown" }));
    await user.click(within(dialog).getByRole("button", { name: "上传并创建草稿" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(message);
    expect(within(dialog).getByLabelText("条目标题")).toHaveValue("无效正文");
    expect((await repository.list()).items.some((entry) => entry.title === "无效正文")).toBe(false);
  });

  it("surfaces a readable conflict when a save is stale", async () => {
    const { repository } = renderPage();
    const user = userEvent.setup();

    const table = await screen.findByRole("table", { name: "知识条目列表" });
    await user.click(within(table).getByText("快充温控调参经验"));
    const detail = await screen.findByRole("dialog", { name: /快充温控调参经验/ });
    await user.click(within(detail).getByRole("button", { name: "编辑" }));

    const editor = await screen.findByRole("dialog", { name: "编辑知识条目" });
    // A concurrent save moves the head revision while the editor is open.
    await repository.update("mock-kb-1", { expectedHeadRevisionNumber: 2, contentMarkdown: "并发修改" });

    await user.type(within(editor).getByLabelText("Markdown 内容"), " 追加");
    await user.click(within(editor).getByRole("button", { name: "保存为新修订" }));

    expect(await within(editor).findByRole("alert")).toHaveTextContent("保存冲突");
  });

  it("maps API failures to product-language copy when entry list load fails", async () => {
    const { WiseEffApiError } = await import("@/infrastructure/http/apiClient");
    const repository = createMockKnowledgeRepository();
    vi.spyOn(repository, "list").mockRejectedValue(
      new WiseEffApiError("FORBIDDEN", "Forbidden", {}, "req-kb-page-list")
    );
    render(
      <KnowledgePage
        repository={repository}
        capability={editorCapability}
        askXiaozeEnabled={false}
        initialEntryId={null}
      />
    );

    expect(await screen.findByText("没有权限执行该操作。")).toBeInTheDocument();
  });
});

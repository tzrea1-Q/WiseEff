import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { StrictMode, useState } from "react";
import { SkillWorkspace } from "./SkillWorkspace";
// Load the real lazy module during suite collection, outside the interaction under test.
import "./DecodingSection";
import { mockSkillWorkspace, mockSkillSample } from "@/infrastructure/mock/logSkills";
import { WiseEffApiError } from "@/infrastructure/http/apiClient";
import { requestSettingsLeave } from "@/application/settingsFormNavigation";
import type { SkillWorkspaceRepository, SkillRevision, SkillSpec, ParseTestRun, AnalysisCase, AnalysisCaseRun } from "./types";
import type { KnowledgeRepository } from "@/application/ports/KnowledgeRepository";
import type { KnowledgeEntry } from "@/domain/knowledge/types";

afterEach(() => { cleanup(); vi.restoreAllMocks(); });
const conflictError = () => new WiseEffApiError("LOG_SKILL_DRAFT_CONFLICT", "stale", {}, "request");
const parseTest = { id: "parse-test", name: "故障字段", lines: ["ERROR fault=1"], expect: { fields: { fault: 2 } } };
const failedParseRun: ParseTestRun = { passed: 0, total: 1, failed: 1, truncated: false, results: [{ id: parseTest.id, name: parseTest.name, passed: false,
  diffs: [{ path: "fault", expected: 2, actual: 1 }], missingSignals: [], unexpectedSignals: [], events: [], signals: [] }] };
const analysisCase: AnalysisCase = { id: "case", name: "Case", expectations: { domain: "generic", summary: "Case", realLog: false,
  rootCauseCategory: "software-fault", rootCausePoints: ["fault"], keyEvidenceLines: [1], expectedActions: ["inspect"], expectRefusal: false },
  files: [], createdAt: "2026-10-19", updatedAt: "2026-10-19" };
const completeCaseRun: AnalysisCaseRun = { id: "case-run", skillRevisionId: "draft", publishedRevisionId: "current", status: "complete", progress: 100,
  results: [{ caseId: "case", name: "Case", draft: { score: 100, passed: true, traceReference: "trace", report: { confidence: 0.9, conclusion: "fault", impact: "fault",
    severity: "Warning", evidence: [], suggestedActions: ["inspect"], reportContext: { lineCount: 1, entryCount: 1 } } }, published: null, delta: 10 }], error: null, createdAt: "2026-10-19" };
function setup(options: { section?: string; tab?: string; draft?: boolean; draftOnly?: boolean; deletion?: boolean; singleVersion?: boolean; noSample?: boolean; apiMode?: boolean; canEdit?: boolean; legacyDescription?: boolean; procedure?: string;
  spec?: Partial<SkillSpec>; runParseTests?: NonNullable<SkillWorkspaceRepository["runSkillParseTests"]>; knowledgeRepository?: KnowledgeRepository; knowledgeCanEdit?: boolean; canOpenKnowledge?: boolean } = {}) {
  const skill = structuredClone(mockSkillWorkspace("skill-charging")!);
  const old: SkillRevision = { ...skill.currentRevision, id: "old", number: 1, status: "superseded", spec: { schemaVersion: "skill/v1", description: "旧描述" } };
  skill.currentRevision = { ...skill.currentRevision, id: "current", number: 2 };
  Object.assign(skill.currentRevision.spec, options.spec);
  if (options.procedure !== undefined) skill.currentRevision.spec.procedure = options.procedure;
  if (options.legacyDescription) delete skill.currentRevision.spec.description;
  if (options.draft) skill.draft = { ...skill.currentRevision, id: "draft", number: 3, status: "draft", spec: { ...skill.currentRevision.spec, description: "草稿描述" } };
  if (options.draftOnly) { skill.currentRevision = { ...skill.currentRevision, status: "draft", publishedAt: null }; skill.draft = skill.currentRevision; }
  const repository = {
    ...(options.deletion ? { previewSkillDeletion: vi.fn<NonNullable<SkillWorkspaceRepository["previewSkillDeletion"]>>(async () => ({
      skillId: skill.id, name: skill.name, skillKey: skill.skillKey, status: skill.status, version: "a".repeat(64),
      generatedAt: "2026-10-20T12:00:00Z", canDelete: true, inventory: [], objects: { total: 0, shared: 0, exclusive: 0 }, blockers: [], notes: [] })),
    purgeSkill: vi.fn<NonNullable<SkillWorkspaceRepository["purgeSkill"]>>(async (_id, version) => ({ skillId: skill.id, name: skill.name,
      skillKey: skill.skillKey, version, database: "deleted", objects: "complete", pendingObjects: 0, retainedObjects: 0 })) } : {}),
    exportSkillPackage: vi.fn(async () => new Blob(["zip"])),
    getSkillSample: vi.fn(async () => options.noSample ? null : mockSkillSample),
    getSkillSampleText: vi.fn(async () => null),
    replaceSkillSample: vi.fn(async (_id: string, _file: File) => undefined),
    deleteSkillSample: vi.fn(async () => undefined),
    parsePreview: vi.fn<NonNullable<SkillWorkspaceRepository["parsePreview"]>>(async () => ({ valid: true, truncated: false, issues: [], events: [],
      counts: { total: 0, byExtractor: {}, errors: {} }, unmatchedLineCount: 0 })),
    getLogSkill: vi.fn(async () => structuredClone(skill)),
    ...(options.runParseTests ? { runSkillParseTests: vi.fn(options.runParseTests) } : {}),
    listSkillRevisions: vi.fn(async () => [...(skill.draft ? [skill.draft] : []), skill.currentRevision, ...(options.singleVersion ? [] : [old])]),
    saveSkillDraft: vi.fn<SkillWorkspaceRepository["saveSkillDraft"]>(async (_id, spec) => {
      const draft: SkillRevision = { ...skill.currentRevision, id: "saved", number: skill.currentRevision.number + 1, status: "draft", spec };
      skill.draft = draft; return draft;
    }),
    discardSkillDraft: vi.fn(async () => { skill.draft = null; }),
    publishSkill: vi.fn<SkillWorkspaceRepository["publishSkill"]>(async () => {
      skill.currentRevision = { ...skill.draft!, status: "published" }; skill.draft = null; return structuredClone(skill);
    }),
    restoreSkillRevision: vi.fn<SkillWorkspaceRepository["restoreSkillRevision"]>(async () => {
      skill.currentRevision = { ...old, id: "restored", number: 3, status: "published" }; return structuredClone(skill);
    }),
    listLogSkills: vi.fn(async () => [{ ...skill, currentRevision: { id: "current", number: 2, publishedAt: skill.currentRevision.publishedAt }, analyses7d: 7, helpfulRate7d: 0.5 }]),
    updateLogDomain: vi.fn(async () => skill),
    setLogDomainWebhook: vi.fn(async () => skill),
    listLogDomainWebhookDeliveries: vi.fn(async () => []),
    sendLogDomainWebhookTest: vi.fn(async () => ({ status: "skipped" as const, attempts: 0 })),
    startSkillDryRun: vi.fn(async () => ({ id: "dry-run", skillRevisionId: skill.draft!.id, status: "processing" as const,
      progress: 0, report: null, error: null, createdAt: skill.createdAt })),
    getSkillDryRun: vi.fn<NonNullable<SkillWorkspaceRepository["getSkillDryRun"]>>(async () => ({ run: { id: "dry-run", skillRevisionId: skill.draft!.id, status: "complete" as const,
      progress: 100, report: null, error: null, createdAt: skill.createdAt }, steps: [] })),
    listAnalysisCases: vi.fn<NonNullable<SkillWorkspaceRepository["listAnalysisCases"]>>(async () => ({ items: [], latestRun: null, current: false })),
    startAnalysisCaseRun: vi.fn<NonNullable<SkillWorkspaceRepository["startAnalysisCaseRun"]>>(async () => ({ id: "case-run", skillRevisionId: skill.draft!.id,
      publishedRevisionId: "current", status: "processing", progress: 0, results: [], error: null, createdAt: skill.createdAt })),
    getAnalysisCaseRun: vi.fn<NonNullable<SkillWorkspaceRepository["getAnalysisCaseRun"]>>(async () => ({ ...completeCaseRun, skillRevisionId: skill.draft!.id })),
    listSourceSnapshots: vi.fn(async () => [{ id: "source-default", skillId: skill.id, versionLabel: "source-v1", status: "ready" as const,
      fileCount: 1, filesProcessed: 1, filesTotal: 1, skippedCount: 0, skippedFiles: [], error: null, createdAt: skill.createdAt }]),
    setDefaultSourceSnapshot: vi.fn<SkillWorkspaceRepository["setDefaultSourceSnapshot"]>(async (_id, snapshotId) => {
      skill.draft = { ...skill.currentRevision, id: "source-draft", number: 3, status: "draft",
        spec: { ...(skill.draft ?? skill.currentRevision).spec, defaultSourceSnapshotId: snapshotId } };
      return structuredClone(skill);
    })
  };
  const onPublished = vi.fn();
  const onNavigate = vi.fn();
  function Harness({ source = repository, editable = options.canEdit ?? true }: { source?: typeof repository; editable?: boolean }) {
    const [search, setSearch] = useState(`?section=${options.section ?? "overview"}${options.tab ? `&tab=${options.tab}` : ""}`);
    return <SkillWorkspace skillId="skill-charging" search={search} repository={source} apiMode={options.apiMode ?? true} canEdit={editable}
      knowledgeRepository={options.knowledgeRepository} knowledgeCapability={{ userId: "user", canView: true, canEdit: options.knowledgeCanEdit ?? false, canManage: false }}
      canOpenKnowledge={options.canOpenKnowledge}
      onPublished={onPublished} onNavigate={(path) => {
        const apply = () => { onNavigate(path); if (path.includes("?section=")) setSearch(path.slice(path.indexOf("?"))); };
        const decision = requestSettingsLeave();
        if (decision instanceof Promise) void decision.then((allowed) => { if (allowed) apply(); });
        else if (decision) apply();
      }} />;
  }
  const { rerender } = render(<Harness />);
  return { skill, repository, onPublished, onNavigate,
    changeContext: (source: typeof repository, editable: boolean) => rerender(<Harness source={source} editable={editable} />) };
}

describe("skill workspace", () => {
  it("deletes a never-published clean draft directly and keeps confirmation after failure", async () => {
    const { repository, onNavigate } = setup({ draftOnly: true, deletion: true });
    repository.purgeSkill!.mockRejectedValueOnce(new Error("offline"));
    await userEvent.click(await screen.findByRole("button", { name: "彻底删除…" }));
    const dialog = await screen.findByRole("dialog", { name: "彻底删除技能" });
    const purge = await within(dialog).findByRole("button", { name: "彻底删除" });
    expect(within(dialog).queryByRole("checkbox")).not.toBeInTheDocument();
    expect(within(dialog).queryByRole("button", { name: /归档/ })).not.toBeInTheDocument();
    await userEvent.click(purge);
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("请重试");
    await userEvent.click(purge);
    await userEvent.click(await screen.findByRole("button", { name: "关闭" }));
    expect(await screen.findByText("实验技能已删除")).toBeVisible();
    expect(repository.purgeSkill).toHaveBeenNthCalledWith(2, "skill-charging", "a".repeat(64));
    expect(onNavigate).not.toHaveBeenCalled();
  });
  it("saves unsaved changes before retrying a failed dry run", async () => {
    const { repository } = setup({ draft: true });
    repository.getSkillDryRun.mockImplementation(async () => ({ run: { id: "dry-run", skillRevisionId: "draft", status: "failed", progress: 100, report: null, error: null, createdAt: "2026-10-19" }, steps: [] }));
    const description = await screen.findByRole("textbox", { name: "描述" });
    await userEvent.click(await screen.findByRole("button", { name: "试运行" }));
    const drawer = await screen.findByRole("dialog", { name: "试运行" });
    await within(drawer).findByText("试运行失败");
    fireEvent.change(description, { target: { value: "重试前的新描述" } });
    await userEvent.click(within(drawer).getByRole("button", { name: "重试" }));
    await waitFor(() => expect(repository.startSkillDryRun).toHaveBeenCalledTimes(2));
    expect(repository.saveSkillDraft.mock.lastCall?.[1]).toMatchObject({ description: "重试前的新描述" });
  });
  it("retains webhook edits across sections and guards leaving the workspace", async () => {
    setup({ section: "integration" });
    const url = await screen.findByLabelText("回调地址");
    fireEvent.change(url, { target: { value: "https://hooks.example.com/new" } });
    await userEvent.click(screen.getByRole("button", { name: "概览" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "集成" }));
    expect(screen.getByLabelText("回调地址")).toHaveValue("https://hooks.example.com/new");
    await userEvent.click(screen.getByRole("link", { name: "← 分析技能" }));
    expect(screen.getByRole("dialog", { name: "放弃未保存的更改？" })).toBeVisible();
  });
  it("preserves unsaved spec when updating identity", async () => {
    const { repository } = setup();
    fireEvent.change(await screen.findByRole("textbox", { name: "描述" }), { target: { value: "保留未保存描述" } });
    await userEvent.click(screen.getByRole("button", { name: "集成" }));
    await userEvent.click(screen.getByRole("button", { name: "编辑技能标识" }));
    fireEvent.change(screen.getByLabelText("技能标识"), { target: { value: "new-key" } });
    await userEvent.click(screen.getByRole("button", { name: "保存标识" }));
    await waitFor(() => expect(repository.updateLogDomain).toHaveBeenCalled());
    await userEvent.click(screen.getByRole("button", { name: "概览" }));
    expect(screen.getByRole("textbox", { name: "描述" })).toHaveValue("保留未保存描述");
  });
  it("keeps workspace identity and draft actions in one stable header", async () => {
    setup();
    const heading = await screen.findByRole("heading", { level: 1, name: "充电诊断" });
    const header = heading.closest("header")!;
    expect(within(header).getByRole("link", { name: "← 分析技能" })).toHaveAttribute("href", "/log-admin?tab=skills");
    expect(within(header).getByRole("status")).toHaveTextContent("已发布 v2");
    const slot = header.querySelector(".skill-draft-actions-slot");
    for (const name of ["保存草稿", "发布", "放弃草稿"]) expect(within(header).queryByRole("button", { name })).not.toBeInTheDocument();
    fireEvent.change(screen.getByRole("textbox", { name: "描述" }), { target: { value: "调整描述" } });
    expect(heading.closest("header")).toBe(header);
    expect(header.querySelector(".skill-draft-actions-slot")).toBe(slot);
    const actions = within(header).getByRole("group", { name: "未发布更改" });
    expect(within(actions).getAllByRole("button").map((button) => button.textContent)).toEqual(["放弃草稿", "保存草稿", "发布"]);
    expect(within(actions).getByRole("button", { name: "放弃草稿" })).toHaveAttribute("data-variant", "ghost");
    expect(within(actions).getByRole("button", { name: "保存草稿" })).toHaveAttribute("data-variant", "outline");
    expect(within(actions).getByRole("button", { name: "发布" })).toHaveAttribute("data-variant", "default");
    expect(within(header).getByRole("status")).toHaveTextContent("有未发布更改");
    for (const name of ["保存草稿", "发布", "放弃草稿"]) expect(within(actions).getByRole("button", { name })).toBeEnabled();
  });

  it("explains the disabled dry run through its description and keyboard tooltip", async () => {
    setup({ noSample: true });
    const button = await screen.findByRole("button", { name: "试运行" });
    expect(button).toBeDisabled();
    expect(button).toHaveAccessibleDescription("先上传样例日志");
    expect(button.previousElementSibling).toHaveClass("sr-only");
    expect(button.parentElement).toHaveAttribute("tabindex", "0");
    button.parentElement!.focus();
    expect(await screen.findByRole("tooltip")).toHaveTextContent("先上传样例日志");
  });

  it("hides version comparisons until two revisions exist", async () => {
    setup({ section: "versions", singleVersion: true });
    await screen.findByRole("table", { name: "技能版本历史" });
    expect(screen.queryByRole("combobox", { name: "变更前版本" })).not.toBeInTheDocument();
    expect(screen.queryByRole("combobox", { name: "变更后版本" })).not.toBeInTheDocument();
    expect(screen.queryByText("两个版本内容相同")).not.toBeInTheDocument();
  });

  it("treats a saved untouched outline as empty without changing stored data", async () => {
    const outline = ["适用场景", "先检查什么", "根因判定", "常见误判", "建议动作"].map((heading) => `## ${heading}\n请补充${heading}。`).join("\n\n");
    const { repository } = setup({ section: "procedure", procedure: outline });
    const editor = await screen.findByRole("textbox", { name: "诊断流程内容" });
    expect(editor).toHaveValue("");
    expect(editor).toHaveAccessibleDescription("0 / 20000 字符");
    expect(screen.queryByRole("button", { name: "保存草稿" })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "概览" }));
    fireEvent.change(screen.getByRole("textbox", { name: "描述" }), { target: { value: "仅修改描述" } });
    await userEvent.click(screen.getByRole("button", { name: "保存草稿" }));
    await waitFor(() => expect(repository.saveSkillDraft).toHaveBeenCalledWith("skill-charging", expect.objectContaining({ procedure: outline }), null, "current"));
  });

  it("previews the checks recognized in the current Markdown draft", async () => {
    setup({ section: "procedure" });
    fireEvent.change(await screen.findByRole("textbox", { name: "诊断流程内容" }), { target: { value: [
      "## 检查项", "- [ ] `cooling` 核对散热（必查）", "```md", "- [ ] `example` 围栏示例", "```",
      "## Checks", "- [ ] `power` Check power (required)", "- [ ] `ambient` Check ambient", "## Notes", "1. [x] `other` Outside checklist"
    ].join("\n") } });
    await userEvent.click(screen.getByRole("tab", { name: "预览" }));
    const summary = screen.getByRole("region", { name: "识别出的检查项" });
    const checklist = within(summary);
    expect(checklist.getAllByRole("listitem")).toHaveLength(3);
    expect(checklist.getByText("核对散热")).toBeVisible();
    expect(checklist.getByText("Check power")).toBeVisible();
    expect(checklist.getAllByText("必查")).toHaveLength(2);
    expect(checklist.getByText("Check ambient")).toBeVisible();

    const preview = within(screen.getByRole("tabpanel", { name: "预览" }));
    const items = preview.getAllByRole("listitem").filter((item) => !summary.contains(item));
    expect(items.map((item) => item.textContent)).toEqual([
      "cooling 核对散热（必查）", "power Check power (required)", "ambient Check ambient", "other Outside checklist"
    ]);
    expect(within(items[0]).getByText("cooling", { selector: "code" })).toBeVisible();
    expect(preview.queryByRole("checkbox")).not.toBeInTheDocument();
    expect(preview.getByText("- [ ] `example` 围栏示例", { selector: "pre > code" })).toBeVisible();
  });

  it("links each prepublication check to its section and invalidates stale results", async () => {
    const { repository, onNavigate } = setup({ draft: true, spec: { parseTests: [parseTest] }, runParseTests: async () => failedParseRun });
    repository.listAnalysisCases.mockResolvedValue({ items: [analysisCase], latestRun: completeCaseRun, current: true });
    const checks = await screen.findByRole("region", { name: "发布前检查" });
    await waitFor(() => expect(within(checks).getByText("已上传")).toBeVisible());
    expect(within(checks).getAllByRole("button")).toHaveLength(4);
    expect(within(checks).queryByRole("button", { name: "未发布更改" })).not.toBeInTheDocument();
    await waitFor(() => expect(within(checks).getByText("通过 1/1")).toBeVisible());
    await userEvent.click(within(checks).getByRole("button", { name: "解析测试" }));
    expect(onNavigate).toHaveBeenLastCalledWith("/log-admin/skills/skill-charging?section=tests&tab=parse");
    await userEvent.click(screen.getByRole("button", { name: "运行测试" }));
    await screen.findByText("通过 0 / 1");
    await userEvent.click(screen.getByRole("button", { name: "概览" }));
    const current = screen.getByRole("region", { name: "发布前检查" });
    expect(within(current).getByText("通过 0/1")).toBeVisible();
    fireEvent.change(screen.getByRole("textbox", { name: "描述" }), { target: { value: "新的草稿内容" } });
    await waitFor(() => expect(within(current).getAllByText("未运行")).toHaveLength(2));
    await userEvent.click(within(current).getByRole("button", { name: "默认源码快照（可选）" }));
    expect(onNavigate).toHaveBeenLastCalledWith("/log-admin/skills/skill-charging?section=source");
  });

  it("keeps file applicability beside parsing and saves its ordered roles across sections", async () => {
    const { repository } = setup({ section: "parsing" });
    fireEvent.click(await screen.findByRole("button", { name: "添加文件规则" }));
    expect(screen.getByRole("button", { name: "保存草稿" })).toBeDisabled();
    fireEvent.change(screen.getByRole("textbox", { name: "通配模式 1" }), { target: { value: "charger/**" } });
    fireEvent.click(screen.getByRole("button", { name: "文件规则 1 使用角色充电" }));
    fireEvent.click(screen.getByRole("button", { name: "概览" }));
    expect(screen.getByRole("status")).toHaveTextContent("有未发布更改");
    fireEvent.click(screen.getByRole("button", { name: "样例与解析" }));
    expect(screen.getByRole("textbox", { name: "通配模式 1" })).toHaveValue("charger/**");
    expect(screen.getByRole("textbox", { name: "文件角色 1" })).toHaveValue("充电");
    fireEvent.click(screen.getByRole("button", { name: "保存草稿" }));
    await waitFor(() => expect(repository.saveSkillDraft).toHaveBeenCalledWith("skill-charging", expect.objectContaining({ files: [{ glob: "charger/**", role: "充电" }] }), null, "current"));
  });

  it("uses the latest first-draft revision token for consecutive saves and publishing", async () => {
    const { skill, repository, onPublished } = setup({ draftOnly: true });
    await screen.findByRole("heading", { name: "概览" });
    let saveCount = 0;
    let expectedHeadId = skill.currentRevision.id;
    repository.saveSkillDraft.mockImplementation(async (_id, spec, baseDraftId, basePublishedId) => {
      if (baseDraftId !== expectedHeadId || basePublishedId !== expectedHeadId) throw conflictError();
      const draft: SkillRevision = { ...skill.currentRevision, id: `saved-${++saveCount}`, number: skill.currentRevision.number + saveCount, spec };
      expectedHeadId = draft.id;
      return draft;
    });
    const description = screen.getByRole("textbox", { name: "描述" });
    for (const [index, text] of ["first edit", "second edit"].entries()) {
      fireEvent.change(description, { target: { value: text } });
      await userEvent.click(screen.getByRole("button", { name: "保存草稿" }));
      await waitFor(() => expect(screen.getByRole("button", { name: "保存草稿" })).toBeDisabled());
      const token = index === 0 ? "current" : "saved-1";
      expect(repository.saveSkillDraft).toHaveBeenNthCalledWith(index + 1, "skill-charging", expect.objectContaining({ description: text }), token, token);
    }
    fireEvent.change(description, { target: { value: "publish edit" } });
    await userEvent.click(screen.getByRole("button", { name: /^发布$/ }));
    const dialog = screen.getByRole("dialog", { name: "发布技能" });
    await userEvent.click(within(dialog).getByRole("button", { name: /^发布$/ }));
    await waitFor(() => expect(onPublished).toHaveBeenCalled());
    expect(repository.saveSkillDraft).toHaveBeenNthCalledWith(3, "skill-charging", expect.objectContaining({ description: "publish edit" }), "saved-2", "saved-2");
    expect(repository.publishSkill).toHaveBeenCalledWith("skill-charging", "saved-3");
  });
  it("shows a first imported draft as unpublished and retains it when discarding local changes", async () => {
    const { repository } = setup({ draftOnly: true });
    await screen.findByRole("heading", { name: "概览" });
    expect(screen.getAllByText("尚未发布")).toHaveLength(1);
    expect(screen.getByRole("button", { name: "放弃草稿" })).toBeDisabled();
    await userEvent.type(screen.getByRole("textbox", { name: "描述" }), " local");
    await userEvent.click(screen.getByRole("button", { name: "放弃草稿" }));
    await userEvent.click(within(screen.getByRole("dialog", { name: "放弃草稿？" })).getByRole("button", { name: "放弃草稿" }));
    expect(repository.discardSkillDraft).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "放弃草稿" })).toBeDisabled();
  });
  it("opens package export from versions with the published revision selected", async () => {
    setup({ section: "versions", draft: true });
    const exportButton = await screen.findByRole("button", { name: "导出技能包" });
    expect(exportButton).toHaveAttribute("data-variant", "outline");
    expect(exportButton).toHaveAttribute("data-size", "default");
    const header = exportButton.closest("header")!;
    expect(header).toHaveClass("flex", "items-center", "justify-between");
    expect(within(header).getByRole("heading", { name: "版本" })).toBeInTheDocument();
    await userEvent.click(exportButton);
    const dialog = screen.getByRole("dialog", { name: "导出技能包" });
    expect(within(dialog).getByRole("combobox", { name: "导出版本" })).toHaveTextContent("当前发布版本（默认）");
    expect(within(dialog).getByText(/源码快照需单独上传/)).toBeInTheDocument();
  });
  it.each(["parse", "cases"])("drops the test tab from other section URLs and restores the remembered tab (%s)", async (tab) => {
    const { onNavigate } = setup({ section: "tests", tab });
    expect(await screen.findByRole("tab", { name: tab === "cases" ? /分析用例/ : /解析测试/ })).toHaveAttribute("aria-selected", "true");
    await userEvent.click(screen.getByRole("button", { name: "版本" }));
    expect(onNavigate).toHaveBeenLastCalledWith("/log-admin/skills/skill-charging?section=versions");
    await userEvent.click(screen.getByRole("button", { name: "测试" }));
    expect(onNavigate).toHaveBeenLastCalledWith(`/log-admin/skills/skill-charging?section=tests&tab=${tab}`);
    expect(screen.getByRole("tab", { name: tab === "cases" ? /分析用例/ : /解析测试/ })).toHaveAttribute("aria-selected", "true");
    const next = tab === "cases" ? "parse" : "cases";
    await userEvent.click(screen.getByRole("tab", { name: next === "cases" ? /分析用例/ : /解析测试/ }));
    await userEvent.click(screen.getByRole("button", { name: "概览" }));
    expect(onNavigate).toHaveBeenLastCalledWith("/log-admin/skills/skill-charging?section=overview");
    await userEvent.click(screen.getByRole("button", { name: "测试" }));
    expect(onNavigate).toHaveBeenLastCalledWith(`/log-admin/skills/skill-charging?section=tests&tab=${next}`);
    expect(screen.getByRole("tab", { name: next === "cases" ? /分析用例/ : /解析测试/ })).toHaveAttribute("aria-selected", "true");
  });

  it("uses the shared manual keyboard tabs and preserves their URL selection across sections", async () => {
    const { onNavigate } = setup({ section: "tests" });
    const parse = await screen.findByRole("tab", { name: /解析测试.*未运行/ });
    const cases = screen.getByRole("tab", { name: /分析用例.*未运行/ });
    expect(parse).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("tabpanel", { name: /解析测试/ })).toBeVisible();
    parse.focus();
    await userEvent.keyboard("{ArrowRight}");
    expect(cases).toHaveFocus();
    expect(parse).toHaveAttribute("aria-selected", "true");
    await userEvent.keyboard("{Enter}");
    expect(onNavigate).toHaveBeenLastCalledWith("/log-admin/skills/skill-charging?section=tests&tab=cases");
    expect(screen.getByRole("tabpanel", { name: /分析用例/ })).toBeVisible();
    expect(screen.queryByRole("tabpanel", { name: /解析测试/ })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "概览" }));
    await userEvent.click(screen.getByRole("button", { name: "测试" }));
    expect(await screen.findByRole("tab", { name: /分析用例/ })).toHaveAttribute("aria-selected", "true");
    await userEvent.click(screen.getByRole("tab", { name: /解析测试/ }));
    expect(onNavigate).toHaveBeenLastCalledWith("/log-admin/skills/skill-charging?section=tests&tab=parse");
  });

  it("shows compact running/pass labels and invalidates results after draft edits", async () => {
    let finish!: (run: ParseTestRun) => void;
    const { repository } = setup({ section: "tests", draft: true, spec: { parseTests: [parseTest] },
      runParseTests: () => new Promise((resolve) => { finish = resolve; }) });
    repository.listAnalysisCases.mockResolvedValue({ items: [analysisCase], latestRun: completeCaseRun, current: true });
    expect(await screen.findByRole("tab", { name: /分析用例.*通过 1 \/ 1/ })).toHaveAttribute("aria-selected", "false");
    fireEvent.click(screen.getByRole("button", { name: "运行测试" }));
    expect(screen.getByRole("tab", { name: /解析测试.*运行中/ })).toBeVisible();
    await act(async () => { finish(failedParseRun); });
    expect(screen.getByRole("tab", { name: /解析测试.*通过 0 \/ 1/ })).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "概览" }));
    fireEvent.change(screen.getByRole("textbox", { name: "描述" }), { target: { value: "New draft content" } });
    await userEvent.click(screen.getByRole("button", { name: "测试" }));
    expect(await screen.findByRole("tab", { name: /解析测试.*未运行/ })).toBeVisible();
    expect(screen.getByRole("tab", { name: /分析用例.*未运行/ })).toBeVisible();
  });

  it.each([false, true])("does not label stale case runs as current (case set current=%s)", async (current) => {
    const { repository } = setup({ section: "tests", draft: true });
    repository.listAnalysisCases.mockResolvedValue({ items: [analysisCase], latestRun: { ...completeCaseRun, skillRevisionId: current ? "old-draft" : "draft" }, current });
    await screen.findByRole("table", { name: "解析测试列表" });
    await waitFor(() => expect(repository.listAnalysisCases).toHaveBeenCalled());
    expect(screen.getByRole("tab", { name: /分析用例.*未运行/ })).toBeVisible();
  });

  it("groups both publication summaries before the diff and deep-links to each tab", async () => {
    const { repository, onNavigate } = setup({ section: "tests", tab: "cases", draft: true,
      spec: { parseTests: [parseTest] }, runParseTests: async () => failedParseRun });
    repository.listAnalysisCases.mockResolvedValue({ items: [analysisCase], latestRun: completeCaseRun, current: true });
    await screen.findByRole("tab", { name: /分析用例.*通过/ });
    fireEvent.click(screen.getByRole("button", { name: "发布" }));
    const dialog = screen.getByRole("dialog", { name: "发布技能" });
    const block = within(dialog).getByRole("region", { name: "发布前测试" });
    expect(await within(block).findByText("解析测试：通过 0 / 1")).toBeVisible();
    expect(await within(block).findByText("分析用例：通过 1 / 1（较已发布 +1 / −0）")).toBeVisible();
    expect(within(block).getByText("失败测试：故障字段")).toBeVisible();
    expect(within(dialog).getAllByText("测试结果仅供参考，不阻止发布。")).toHaveLength(1);
    expect(block.compareDocumentPosition(within(dialog).getByLabelText("变更摘要")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(dialog).queryByLabelText("发布提醒")).not.toBeInTheDocument();
    await userEvent.click(within(block).getByRole("button", { name: "查看失败测试" }));
    expect(onNavigate).toHaveBeenLastCalledWith("/log-admin/skills/skill-charging?section=tests&tab=parse");
    expect(screen.getByRole("tab", { name: /解析测试/ })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("table", { name: "解析测试差异" })).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "发布" }));
    const again = screen.getByRole("dialog", { name: "发布技能" });
    await userEvent.click(await within(again).findByRole("button", { name: "查看分析用例" }));
    expect(onNavigate).toHaveBeenLastCalledWith("/log-admin/skills/skill-charging?section=tests&tab=cases");
    expect(screen.getByRole("tab", { name: /分析用例/ })).toHaveAttribute("aria-selected", "true");
  });

  it("opens the cases tab from an unrun publication summary", async () => {
    const { onNavigate } = setup({ draft: true });
    fireEvent.click(await screen.findByRole("button", { name: "发布" }));
    await userEvent.click(within(screen.getByRole("dialog", { name: "发布技能" })).getByRole("button", { name: "运行分析用例" }));
    expect(onNavigate).toHaveBeenLastCalledWith("/log-admin/skills/skill-charging?section=tests&tab=cases");
    expect(screen.getByRole("tab", { name: /分析用例/ })).toHaveAttribute("aria-selected", "true");
  });

  it("adds a selected sample line, runs its parse test and retains the diff across tabs", async () => {
    const { repository } = setup({ section: "tests", spec: { parsing: { schemaVersion: "parsing/v1", extractors: [] } },
      runParseTests: async (_id, spec) => ({ ...failedParseRun, results: [{ ...failedParseRun.results[0], id: spec.parseTests![0].id, name: spec.parseTests![0].name }] }) });
    repository.parsePreview.mockResolvedValue({ valid: true, truncated: false, issues: [], counts: { total: 1, byExtractor: { fault: 1 }, errors: {} }, unmatchedLineCount: 0,
      events: [{ v: 1, source: "declarative", file: "charging.log", line: 1, extractor: "fault", fields: { fault: 1 } }] });
    await userEvent.click(await screen.findByRole("button", { name: /选择样例第 2 行/ }));
    await userEvent.click(screen.getByRole("button", { name: "新增测试" }));
    expect(await screen.findByRole("textbox", { name: "测试样例行" })).toHaveValue("ERROR charging timeout code=E_TIMEOUT");
    expect(screen.getByRole("textbox", { name: "期望字段 1 值" })).toHaveValue("1");
    fireEvent.change(screen.getByRole("textbox", { name: "期望字段 1 值" }), { target: { value: "2" } });
    await userEvent.click(screen.getByRole("button", { name: "运行测试" }));
    const diff = await screen.findByRole("table", { name: "解析测试差异" });
    expect(diff).toHaveTextContent("fault"); expect(diff).toHaveTextContent("2"); expect(diff).toHaveTextContent("1");
    await userEvent.click(screen.getByRole("tab", { name: /分析用例/ }));
    await userEvent.click(screen.getByRole("tab", { name: /解析测试/ }));
    expect(screen.getByRole("table", { name: "解析测试差异" })).toBeVisible();
    expect(screen.getByRole("textbox", { name: "期望字段 1 值" })).toHaveValue("2");
  });

  it("preserves invalid register inputs across sections and blocks saving or publishing an older value", async () => {
    setup({ section: "decoding" });
    const nav = within(await screen.findByRole("navigation", { name: "技能分区导航" }));
    fireEvent.click(await screen.findByRole("button", { name: "新增寄存器" }));
    fireEvent.click(screen.getByRole("button", { name: "新增字段" }));
    const bits = screen.getByLabelText("字段 1 位范围");
    fireEvent.change(bits, { target: { value: "7:" } });
    const actions = within(screen.getByRole("group", { name: "未发布更改" }));
    expect(actions.getByRole("button", { name: "保存草稿" })).toBeDisabled();
    expect(actions.getByRole("button", { name: "发布" })).toBeDisabled();
    fireEvent.click(nav.getByRole("button", { name: "概览" }));
    fireEvent.click(nav.getByRole("button", { name: "解码" }));
    const restoredBits = screen.getByLabelText("字段 1 位范围");
    expect(restoredBits).toBeVisible();
    expect(restoredBits).toHaveValue("7:");
    fireEvent.change(restoredBits, { target: { value: "7:0" } });
    fireEvent.blur(restoredBits);
    expect(actions.getByRole("button", { name: "保存草稿" })).toBeEnabled();
    expect(actions.getByRole("button", { name: "发布" })).toBeEnabled();
  });

  it("preserves invalid register enum JSON across sections and blocks publishing stale edits", async () => {
    setup({ section: "decoding", spec: { parsing: { schemaVersion: "parsing/v1", extractors: [],
      registers: { register1: { width: 8, fields: [{ bits: [7, 0], name: "FIELD1" }] } } } } });
    const nav = within(await screen.findByRole("navigation", { name: "技能分区导航" }));
    const enumField = await screen.findByLabelText("字段 1 枚举");
    fireEvent.change(enumField, { target: { value: '{"0":' } });
    const actions = within(screen.getByRole("group", { name: "未发布更改" }));
    expect(actions.getByRole("button", { name: "保存草稿" })).toBeDisabled();
    expect(actions.getByRole("button", { name: "发布" })).toBeDisabled();
    fireEvent.click(nav.getByRole("button", { name: "概览" }));
    fireEvent.click(nav.getByRole("button", { name: "解码" }));
    const restoredEnum = screen.getByLabelText("字段 1 枚举");
    expect(restoredEnum).toBeVisible();
    expect(restoredEnum).toHaveValue('{"0":');
    fireEvent.change(restoredEnum, { target: { value: '{"0":"normal"}' } });
    expect(actions.getByRole("button", { name: "保存草稿" })).toBeEnabled();
    expect(actions.getByRole("button", { name: "发布" })).toBeEnabled();
  });

  it.each(["publish", "dry run"])("stops %s when the editor loses access during a pending save", async (operation) => {
    const { repository, skill, changeContext, onPublished } = setup({ procedure: "Original procedure" });
    let finish!: (draft: SkillRevision) => void;
    const pending = new Promise<SkillRevision>((resolve) => { finish = resolve; });
    repository.saveSkillDraft.mockReturnValueOnce(pending);
    fireEvent.change(await screen.findByRole("textbox", { name: "描述" }), { target: { value: "等待保存" } });
    if (operation === "publish") {
      fireEvent.click(screen.getByRole("button", { name: "发布" }));
      fireEvent.click(within(screen.getByRole("dialog", { name: "发布技能" })).getByRole("button", { name: "发布" }));
    } else {
      const start = screen.getByRole("button", { name: "试运行" });
      await waitFor(() => expect(start).toBeEnabled());
      fireEvent.click(start);
    }
    expect(repository.saveSkillDraft).toHaveBeenCalledOnce();
    changeContext(operation === "publish" ? repository : { ...repository }, operation !== "publish");
    expect(screen.queryByRole("dialog", { name: "发布技能" })).not.toBeInTheDocument();
    await act(async () => finish({ ...skill.currentRevision, id: "old-draft", status: "draft" }));
    expect(repository.publishSkill).not.toHaveBeenCalled();
    expect(repository.startSkillDryRun).not.toHaveBeenCalled();
    expect(onPublished).not.toHaveBeenCalled();
  });

  it("saves current edits before running the draft against the stored sample", async () => {
    const { repository, skill } = setup({ procedure: "Original procedure" });
    const description = await screen.findByRole("textbox", { name: "描述" });
    fireEvent.change(description, { target: { value: "Draft for dry run" } });
    const start = screen.getByRole("button", { name: "试运行" });
    await waitFor(() => expect(start).toBeEnabled());
    fireEvent.click(start);
    await screen.findByRole("dialog", { name: "试运行" });
    expect(repository.saveSkillDraft).toHaveBeenCalledWith(skill.id, expect.objectContaining({ description: "Draft for dry run" }), null, "current");
    expect(repository.saveSkillDraft.mock.invocationCallOrder[0]).toBeLessThan(repository.startSkillDryRun.mock.invocationCallOrder[0]);
    expect(repository.startSkillDryRun).toHaveBeenCalledWith(skill.id);
    expect(repository.publishSkill).not.toHaveBeenCalled();
  });

  it("runs an existing draft without publishing or saving it again", async () => {
    const { repository } = setup({ draft: true });
    const start = await screen.findByRole("button", { name: "试运行" });
    await waitFor(() => expect(start).toBeEnabled());
    fireEvent.click(start);
    await screen.findByRole("dialog", { name: "试运行" });
    expect(repository.saveSkillDraft).not.toHaveBeenCalled();
    expect(repository.startSkillDryRun).toHaveBeenCalledOnce();
  });

  it.each(["success", "conflict"])("locks workspace editing and navigation while the case run saves the draft (%s)", async (outcome) => {
    const { repository, skill } = setup();
    repository.listAnalysisCases.mockResolvedValue({ items: [analysisCase], latestRun: null, current: false });
    let finishSave!: (revision: SkillRevision) => void;
    let rejectSave!: (error: Error) => void;
    repository.saveSkillDraft.mockImplementationOnce(() => new Promise((resolve, reject) => { finishSave = resolve; rejectSave = reject; }));
    fireEvent.change(await screen.findByRole("textbox", { name: "描述" }), { target: { value: "Draft to run" } });
    await userEvent.click(screen.getByRole("button", { name: "测试" }));
    await userEvent.click(await screen.findByRole("tab", { name: /分析用例/ }));
    fireEvent.click(await screen.findByRole("button", { name: "运行全部用例" }));
    await waitFor(() => expect(repository.saveSkillDraft).toHaveBeenCalledOnce());
    expect(screen.getByRole("button", { name: "概览" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "保存草稿" })).toBeDisabled();
    expect(requestSettingsLeave()).toBe(false);
    expect(repository.startAnalysisCaseRun).not.toHaveBeenCalled();
    if (outcome === "conflict") {
      await act(async () => { rejectSave(conflictError()); });
      expect(await screen.findByText("草稿已被其他人更新")).toBeVisible();
      expect(repository.startAnalysisCaseRun).not.toHaveBeenCalled();
      await userEvent.click(screen.getByRole("button", { name: "概览" }));
      expect(await screen.findByRole("textbox", { name: "描述" })).toHaveValue("Draft to run");
      return;
    }
    await act(async () => {
      skill.draft = { ...skill.currentRevision, id: "saved", number: 3, status: "draft", spec: { ...skill.currentRevision.spec, description: "Draft to run" } };
      finishSave(skill.draft);
    });
    await waitFor(() => expect(repository.startAnalysisCaseRun).toHaveBeenCalledOnce());
    expect(await screen.findByRole("progressbar", { name: "分析用例运行进度" })).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "概览" }));
    expect(await screen.findByRole("textbox", { name: "描述" })).toHaveValue("Draft to run");
  });

  it("hides dry run from users without skill administration permission", async () => {
    const { repository } = setup({ canEdit: false });
    await screen.findByRole("textbox", { name: "描述" });
    expect(screen.queryByRole("button", { name: "试运行" })).not.toBeInTheDocument();
    expect(repository.startSkillDryRun).not.toHaveBeenCalled();
  });

  it("keeps a model override editable and publishable when a superseded initial load finishes late", async () => {
    const skill = structuredClone(mockSkillWorkspace("skill-charging")!);
    let finishFirst!: (history: SkillRevision[]) => void;
    const firstHistory = new Promise<SkillRevision[]>((resolve) => { finishFirst = resolve; });
    const repository = {
      getLogSkill: vi.fn(async () => structuredClone(skill)),
      listSkillRevisions: vi.fn().mockReturnValueOnce(firstHistory).mockResolvedValue([skill.currentRevision]),
      saveSkillDraft: vi.fn<SkillWorkspaceRepository["saveSkillDraft"]>(async (_id, spec) => {
        skill.draft = { ...skill.currentRevision, id: "model-draft", status: "draft", spec };
        return skill.draft;
      }),
      publishSkill: vi.fn<SkillWorkspaceRepository["publishSkill"]>(async () => {
        skill.currentRevision = { ...skill.draft!, status: "published" }; skill.draft = null;
        return structuredClone(skill);
      })
    };
    render(<StrictMode><SkillWorkspace skillId={skill.id} search="?section=overview" repository={repository} apiMode canEdit
      onNavigate={() => undefined} onPublished={() => undefined} /></StrictMode>);
    const override = await screen.findByRole("textbox", { name: "模型覆盖" });
    fireEvent.change(override, { target: { value: "acceptance-domain-model-x" } });
    expect(screen.getByRole("group", { name: "未发布更改" })).toBeVisible();
    await act(async () => { finishFirst([skill.currentRevision]); });
    expect(override).toHaveValue("acceptance-domain-model-x");
    fireEvent.click(within(screen.getByRole("group", { name: "未发布更改" })).getByRole("button", { name: "发布" }));
    fireEvent.click(within(screen.getByRole("dialog", { name: "发布技能" })).getByRole("button", { name: "发布" }));
    await waitFor(() => expect(repository.publishSkill).toHaveBeenCalledWith(skill.id, "model-draft"));
    expect(repository.saveSkillDraft).toHaveBeenCalledWith(skill.id, expect.objectContaining({ modelOverride: "acceptance-domain-model-x" }), null, expect.any(String));
  });

  it("saves a protocol override and can restore the platform default", async () => {
    const { repository } = setup({ section: "overview" });
    const protocol = await screen.findByRole("combobox", { name: "协议覆盖" });
    expect(protocol).toHaveTextContent("使用平台默认协议");
    await userEvent.click(protocol);
    await userEvent.click(await screen.findByRole("option", { name: "原生工具调用" }));
    await userEvent.click(screen.getByRole("button", { name: "保存草稿" }));
    await waitFor(() => expect(repository.saveSkillDraft).toHaveBeenCalledWith(expect.any(String),
      expect.objectContaining({ protocolOverride: "tools" }), null, "current"));
    await userEvent.click(protocol);
    await userEvent.click(await screen.findByRole("option", { name: "使用平台默认协议" }));
    await userEvent.click(screen.getByRole("button", { name: "保存草稿" }));
    await waitFor(() => expect(repository.saveSkillDraft).toHaveBeenCalledTimes(2));
    expect(repository.saveSkillDraft.mock.calls[1][1]).not.toHaveProperty("protocolOverride");
  });

  it("keeps signal edits across sections, blocks invalid fields and saves the exact skill representation", async () => {
    const { repository } = setup({ section: "signals" });
    fireEvent.click(await screen.findByRole("button", { name: "添加信号规则" }));
    const nav = within(screen.getByRole("navigation", { name: "技能分区导航" }));
    fireEvent.change(screen.getByRole("textbox", { name: "规则 1名称" }), { target: { value: "Timeout" } });
    fireEvent.change(screen.getByRole("textbox", { name: "规则 1 条件 1消息正则" }), { target: { value: "(?=invalid)" } });
    const actions = within(screen.getByRole("group", { name: "未发布更改" }));
    expect(actions.getByRole("button", { name: "保存草稿" })).toBeDisabled();
    expect(actions.getByRole("button", { name: "发布" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "试运行" })).toBeDisabled();
    fireEvent.change(screen.getByRole("textbox", { name: "规则 1 条件 1消息正则" }), { target: { value: "timeout" } });
    fireEvent.click(nav.getByRole("button", { name: "概览" }));
    fireEvent.click(nav.getByRole("button", { name: "信号" }));
    fireEvent.click(screen.getByRole("button", { name: "展开规则 1" }));
    expect(screen.getByRole("textbox", { name: "规则 1名称" })).toHaveValue("Timeout");
    expect(screen.getByRole("textbox", { name: "规则 1 条件 1消息正则" })).toHaveValue("timeout");
    fireEvent.click(actions.getByRole("button", { name: "保存草稿" }));
    await waitFor(() => expect(repository.saveSkillDraft).toHaveBeenCalledWith("skill-charging", expect.objectContaining({ signalRules: expect.objectContaining({ rules: [expect.objectContaining({ name: "Timeout", anyOf: [{ type: "text", pattern: "timeout" }] })] }) }), null, "current"));
  });
  it("keeps linked knowledge readable without entry, creation or association controls when unpublished", async () => {
    const entry: KnowledgeEntry = {
      id: "knowledge-1", title: "只读热管理知识", contentForm: "markdown", status: "published", tags: [], origin: "authored", sourceType: "human",
      sourceSessionId: null, sourceLogId: null, sourceReloadRunId: null, createdByUserId: "user", headRevisionNumber: 3,
      createdAt: "2026-10-19T10:00:00Z", updatedAt: "2026-10-19T10:00:00Z", publishedAt: "2026-10-19T10:00:00Z", archivedAt: null,
      contentMarkdown: "# 检查步骤", file: null, parameterReferences: []
    };
    const knowledgeRepository = { getBinding: vi.fn(async () => ({ entry, deleted: false })), createFile: vi.fn() };
    setup({ section: "knowledge", spec: { knowledgeEntryIds: [entry.id] }, canOpenKnowledge: false, knowledgeCanEdit: true,
      knowledgeRepository: knowledgeRepository as unknown as KnowledgeRepository });
    expect(await screen.findByText("只读热管理知识")).toBeVisible();
    const table = within(screen.getByRole("table", { name: "已链接知识条目" }));
    expect(table.getByText("v3")).toBeVisible();
    expect(table.getByText("已发布")).toBeVisible();
    expect(table.queryByRole("link")).not.toBeInTheDocument();
    expect(table.queryByRole("button")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "链接已有条目" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "上传 Markdown / 文本" })).not.toBeInTheDocument();
    expect(knowledgeRepository.createFile).not.toHaveBeenCalled();
  });

  it("opens the knowledge section and saves selected links through the skill draft", async () => {
    const knowledgeRepository = { list: vi.fn(async () => ({ items: [{ id: "00000000-0000-4000-8000-000000000001", title: "热管理知识", status: "published", headRevisionNumber: 1 }] })),
      get: vi.fn(async () => null) } as unknown as KnowledgeRepository;
    const { repository } = setup({ section: "knowledge", knowledgeRepository });
    await userEvent.click(await screen.findByRole("button", { name: "链接已有条目" }));
    const dialog = screen.getByRole("dialog", { name: "链接已有条目" });
    await userEvent.click(await within(dialog).findByRole("button", { name: "链接 热管理知识" }));
    await userEvent.click(within(dialog).getByRole("button", { name: "完成" }));
    await userEvent.click(screen.getByRole("button", { name: "保存草稿" }));
    await waitFor(() => expect(repository.saveSkillDraft).toHaveBeenCalledWith("skill-charging", expect.objectContaining({ knowledgeEntryIds: ["00000000-0000-4000-8000-000000000001"] }), null, "current"));
  });
  it("saves knowledge links and Markdown drafts separately before unlinking", async () => {
    const entries: KnowledgeEntry[] = ["热管理知识", "散热", "协议"].map((title, index) => ({
      id: `00000000-0000-4000-8000-00000000000${index + 1}`, title, contentForm: "markdown", status: index ? "draft" : "published",
      tags: [], origin: "authored", sourceType: "human", sourceSessionId: null, sourceLogId: null, sourceReloadRunId: null, createdByUserId: "user", headRevisionNumber: 1,
      createdAt: "2026-10-19T10:00:00Z", updatedAt: "2026-10-19T10:00:00Z", publishedAt: index ? null : "2026-10-19T10:00:00Z", archivedAt: null,
      contentMarkdown: "# 检查步骤", file: null, parameterReferences: []
    }));
    const knowledgeRepository = {
      list: vi.fn(async () => ({ items: [entries[0]] })),
      getBinding: vi.fn(async (id: string) => ({ entry: entries.find((entry) => entry.id === id) ?? null, deleted: false })),
      createFile: vi.fn(async ({ title }: { title: string }) => entries.find((entry) => entry.title === title)!)
    };
    const { repository } = setup({ section: "knowledge", knowledgeCanEdit: true, knowledgeRepository: knowledgeRepository as unknown as KnowledgeRepository });
    fireEvent.click(await screen.findByRole("button", { name: "链接已有条目" }));
    const picker = screen.getByRole("dialog", { name: "链接已有条目" });
    fireEvent.click(await within(picker).findByRole("button", { name: "链接 热管理知识" }));
    fireEvent.click(within(picker).getByRole("button", { name: "完成" }));
    const save = screen.getByRole("button", { name: "保存草稿" });
    expect(save).toBeEnabled();
    expect(repository.saveSkillDraft).not.toHaveBeenCalled();
    fireEvent.click(save);
    await waitFor(() => expect(save).toBeDisabled());
    expect(repository.saveSkillDraft.mock.calls[0][1].knowledgeEntryIds).toEqual([entries[0].id]);

    fireEvent.click(screen.getByRole("button", { name: "上传 Markdown / 文本" }));
    const upload = screen.getByRole("dialog", { name: "上传 Markdown / 文本" });
    const files = entries.slice(1).map((entry) => {
      const file = new File([entry.contentMarkdown!], `${entry.title}.md`, { type: "text/markdown" });
      Object.defineProperty(file, "text", { value: async () => entry.contentMarkdown });
      return file;
    });
    fireEvent.drop(within(upload).getByRole("region", { name: "拖放 Markdown / 文本文件" }), { dataTransfer: { files } });
    const create = within(upload).getByRole("button", { name: "创建并链接" });
    await waitFor(() => expect(create).toBeEnabled());
    fireEvent.click(create);
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(save).toBeEnabled();
    expect(repository.saveSkillDraft).toHaveBeenCalledTimes(1);
    fireEvent.click(save);
    await waitFor(() => expect(save).toBeDisabled());
    expect(repository.saveSkillDraft.mock.calls[1][1].knowledgeEntryIds).toEqual(entries.map((entry) => entry.id));
    expect(repository.saveSkillDraft.mock.calls[0][1].knowledgeEntryIds).toEqual([entries[0].id]);

    fireEvent.click(await screen.findByRole("button", { name: "取消链接 热管理知识" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(save).toBeEnabled();
    expect(repository.saveSkillDraft).toHaveBeenCalledTimes(2);
    fireEvent.click(save);
    await waitFor(() => expect(save).toBeDisabled());
    expect(repository.saveSkillDraft).toHaveBeenCalledTimes(3);
    expect(repository.saveSkillDraft.mock.calls[2][1].knowledgeEntryIds).toEqual(entries.slice(1).map((entry) => entry.id));
  });
  it("keeps the outline as a placeholder until explicitly inserted", async () => {
    setup({ section: "procedure" });
    const editor = await screen.findByRole("textbox", { name: "诊断流程内容" });
    const outline = ["适用场景", "先检查什么", "根因判定", "常见误判", "建议动作"];
    expect(editor).toHaveValue("");
    for (const heading of outline) expect(editor.getAttribute("placeholder")).toContain(`## ${heading}`);
    expect(editor).toHaveAttribute("maxlength", "20000");
    expect(editor).toHaveAccessibleDescription(`${(editor as HTMLTextAreaElement).value.length} / 20000 字符`);
    expect(screen.queryByRole("button", { name: "保存草稿" })).not.toBeInTheDocument();
    expect(editor).toHaveAccessibleDescription("0 / 20000 字符");
    const insert = screen.getByRole("button", { name: "插入提纲" });
    expect(insert).toHaveAttribute("data-size", "sm");
    expect(insert).toHaveAttribute("data-variant", "secondary");
    expect(insert.closest(".skill-section-toolbar")).toContainElement(screen.getByRole("tablist", { name: "诊断流程视图" }));
    await userEvent.click(insert);
    expect(screen.getByRole("button", { name: "保存草稿" })).toBeEnabled();
    expect(editor).toHaveValue(outline.map((heading) => `## ${heading}\n请补充${heading}。`).join("\n\n"));
    await userEvent.click(screen.getByRole("tab", { name: "预览" }));
    const preview = screen.getByRole("tabpanel", { name: "预览" });
    for (const heading of outline) expect(within(preview).getByRole("heading", { name: heading })).toBeVisible();
    expect(preview).toHaveAttribute("tabindex", "0");
    await userEvent.click(screen.getByRole("tab", { name: "编辑" }));
    expect(editor).toBeVisible();
    expect(screen.getByRole("tabpanel", { name: "编辑" })).not.toHaveAttribute("tabindex");
    await userEvent.click(screen.getByRole("button", { name: "概览" }));
    await userEvent.click(screen.getByRole("button", { name: "诊断流程" }));
    expect(screen.getByRole("textbox", { name: "诊断流程内容" })).toHaveValue(outline.map((heading) => `## ${heading}\n请补充${heading}。`).join("\n\n"));
  });
  it("saves procedure edits, preserves them across sections, and publishes a readable field diff", async () => {
    const { repository, onPublished } = setup({ section: "procedure", procedure: "## 先检查什么\n旧流程" });
    const procedure = "## 先检查什么\n核对 **工具证据**。\n<script>alert(1)</script>";
    fireEvent.change(await screen.findByRole("textbox", { name: "诊断流程内容" }), { target: { value: procedure } });
    await userEvent.click(screen.getByRole("tab", { name: "预览" }));
    const preview = screen.getByRole("tabpanel", { name: "预览" });
    expect(within(preview).getByText("工具证据").tagName).toBe("STRONG");
    expect(preview).toHaveTextContent("<script>alert(1)</script>");
    expect(preview.querySelector("script")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "概览" }));
    await userEvent.click(screen.getByRole("button", { name: "诊断流程" }));
    expect(screen.getByRole("textbox", { name: "诊断流程内容" })).toHaveValue(procedure);
    await userEvent.click(screen.getByRole("button", { name: "保存草稿" }));
    await waitFor(() => expect(repository.saveSkillDraft).toHaveBeenCalledWith("skill-charging", expect.objectContaining({ procedure }), null, "current"));
    await waitFor(() => expect(screen.getByRole("button", { name: "保存草稿" })).toBeDisabled());
    await userEvent.click(screen.getByRole("button", { name: "发布" }));
    const dialog = screen.getByRole("dialog", { name: "发布技能" });
    expect(within(dialog).getByText("诊断流程 1 项")).toBeVisible();
    expect(within(dialog).queryByLabelText("概览差异")).not.toBeInTheDocument();
    const procedureDiff = within(dialog).getByLabelText("诊断流程差异");
    const row = within(procedureDiff).getByRole("rowheader", { name: "诊断流程" }).closest("tr")!;
    expect(within(row).getAllByRole("cell").map((cell) => cell.textContent)).toEqual(["## 先检查什么\n旧流程", procedure]);
    await userEvent.click(within(dialog).getByRole("button", { name: "发布" }));
    await waitFor(() => expect(onPublished).toHaveBeenCalledWith("已发布 v3"));
    expect(repository.publishSkill).toHaveBeenCalledWith("skill-charging", "saved");
    expect(screen.getByRole("textbox", { name: "诊断流程内容" })).toHaveValue(procedure);
  });
  it("discards a procedure edit and preserves an explicitly cleared procedure when saved", async () => {
    const { repository } = setup({ section: "procedure", procedure: "已发布流程" });
    let editor = await screen.findByRole("textbox", { name: "诊断流程内容" });
    fireEvent.change(editor, { target: { value: "本地流程" } });
    await userEvent.click(screen.getByRole("button", { name: "放弃草稿" }));
    await userEvent.click(within(screen.getByRole("dialog", { name: "放弃草稿？" })).getByRole("button", { name: "放弃草稿" }));
    editor = screen.getByRole("textbox", { name: "诊断流程内容" });
    expect(editor).toHaveValue("已发布流程");
    fireEvent.change(editor, { target: { value: "x".repeat(20000) } });
    expect(screen.getByText("20000 / 20000 字符")).toBeVisible();
    fireEvent.change(editor, { target: { value: "" } });
    await userEvent.click(screen.getByRole("button", { name: "保存草稿" }));
    await waitFor(() => expect(repository.saveSkillDraft).toHaveBeenCalledWith("skill-charging", expect.objectContaining({ procedure: "" }), null, "current"));
    expect(editor).toHaveValue("");
  });
  it.each([{ apiMode: false }, { canEdit: false }])("keeps procedure authoring disabled and its preview available: %j", async (options) => {
    setup({ ...options, section: "procedure" });
    expect(await screen.findByRole("textbox", { name: "诊断流程内容" })).toBeDisabled();
    await userEvent.click(screen.getByRole("tab", { name: "预览" }));
    expect(screen.getByRole("tabpanel", { name: "预览" })).toBeVisible();
  });
  it("previews the mounted shared sample and keeps sample scroll across sections", async () => {
    const { repository } = setup({ section: "parsing" });
    const sample = await screen.findByRole("region", { name: "样例内容" });
    const nav = within(screen.getByRole("navigation", { name: "技能分区导航" }));
    sample.scrollTop = 120;
    await waitFor(() => expect(repository.parsePreview).toHaveBeenCalledWith("skill-charging", expect.objectContaining({ sampleText: mockSkillSample.content, fileName: mockSkillSample.fileName })));
    expect(repository.getSkillSample).toHaveBeenCalledTimes(1);
    expect(repository.getSkillSampleText).not.toHaveBeenCalled();
    fireEvent.click(nav.getByRole("button", { name: "版本" }));
    fireEvent.click(nav.getByRole("button", { name: "样例与解析" }));
    expect(screen.getByRole("region", { name: "样例内容" })).toBe(sample);
    expect(sample.scrollTop).toBe(120);
    expect(repository.getSkillSample).toHaveBeenCalledTimes(1);
  });

  it("follows replacements/deletion of the mounted sample in the parse preview", async () => {
    const { repository } = setup({ section: "parsing" });
    await screen.findByRole("region", { name: "样例内容" });
    const pane = within(screen.getByRole("region", { name: "样例日志" }));
    await waitFor(() => expect(repository.parsePreview).toHaveBeenCalledWith("skill-charging", expect.objectContaining({ sampleText: mockSkillSample.content })));
    repository.getSkillSample.mockResolvedValueOnce({ ...mockSkillSample, fileName: "replacement.log", content: "replacement sample" });
    fireEvent.change(pane.getByTestId("file-drop-zone-input"), { target: { files: [new File(["replacement sample"], "replacement.log")] } });
    await pane.findByText("replacement.log", { selector: "strong" });
    expect(pane.getByRole("region", { name: "样例内容" })).toHaveTextContent("replacement sample");
    await waitFor(() => expect(repository.parsePreview).toHaveBeenLastCalledWith("skill-charging", expect.objectContaining({ sampleText: "replacement sample", fileName: "replacement.log" })));
    fireEvent.click(pane.getByRole("button", { name: "删除样例" }));
    const dialog = screen.getByRole("dialog", { name: "删除样例日志？" });
    fireEvent.click(within(dialog).getByRole("button", { name: "删除样例" }));
    await pane.findByRole("button", { name: "上传样例日志" });
    expect(screen.queryByRole("textbox", { name: "样例文本" })).not.toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole("button", { name: "试运行" })).toBeDisabled());
  });
  it("hides the mounted sample on full-width sections and preserves its scroll when returning", async () => {
    const { repository } = setup({ section: "parsing" });
    const sample = await screen.findByRole("region", { name: "样例内容" });
    const nav = within(screen.getByRole("navigation", { name: "技能分区导航" }));
    const inspector = screen.getByRole("region", { name: "样例日志" });
    expect(sample).toHaveAttribute("data-sample-scroll");
    expect(screen.getByRole("separator", { name: "调整技能分区宽度" })).toBeVisible();
    sample.scrollTop = 120;
    fireEvent.click(nav.getByRole("button", { name: "版本" }));
    expect(inspector).toHaveAttribute("hidden");
    expect(sample).not.toBeVisible();
    fireEvent.click(nav.getByRole("button", { name: "源码" }));
    expect(inspector).toHaveAttribute("hidden");
    expect(sample).not.toBeVisible();
    fireEvent.click(nav.getByRole("button", { name: "诊断流程" }));
    expect(inspector).toHaveAttribute("hidden");
    expect(sample).not.toBeVisible();
    fireEvent.click(nav.getByRole("button", { name: "样例与解析" }));
    expect(screen.getByRole("region", { name: "样例内容" })).toBe(sample);
    expect(sample).toBeVisible();
    expect(sample.scrollTop).toBe(120);
    fireEvent.click(nav.getByRole("button", { name: "概览" }));
    expect(screen.queryByRole("region", { name: "样例内容" })).not.toBeInTheDocument();
    expect(sample).not.toBeVisible();
    expect(sample.scrollTop).toBe(120);
    for (const section of ["知识", "集成"]) {
      fireEvent.click(nav.getByRole("button", { name: section }));
      expect(inspector).toHaveAttribute("hidden");
      expect(sample).not.toBeVisible();
    }
    expect(repository.getSkillSample).toHaveBeenCalledTimes(1);
  });

  it("shares the mounted sample across decoding, signals, tests and parsing", async () => {
    const { repository } = setup({ section: "parsing" });
    const sample = await screen.findByRole("region", { name: "样例内容" });
    const nav = within(screen.getByRole("navigation", { name: "技能分区导航" }));
    const inspector = screen.getByRole("region", { name: "样例日志" });
    for (const section of ["解码", "信号", "测试", "样例与解析"]) {
      fireEvent.click(nav.getByRole("button", { name: section }));
      expect(inspector).toBeVisible();
      expect(sample).toBeVisible();
    }
    expect(repository.getSkillSample).toHaveBeenCalledTimes(1);
  });
  it("edits parsing in the shared draft, saves and publishes it, and blocks invalid YAML", async () => {
    const { repository } = setup({ section: "parsing" });
    await userEvent.click(await screen.findByRole("tab", { name: "抽取规则" }));
    await userEvent.click(await screen.findByRole("tab", { name: "代码视图" }));
    const editor = await screen.findByRole("textbox", { name: "代码视图 · YAML" });
    fireEvent.change(editor, { target: { value: "schemaVersion: parsing/v1\nextractors: [" } });
    expect(screen.getByRole("group", { name: "未发布更改" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "保存草稿" })).toBeDisabled();
    fireEvent.change(editor, { target: { value: "schemaVersion: parsing/v1\nextractors:\n  - id: current\n    pattern: '(?P<value>.+)'\n    fields:\n      value: {type: string}\n" } });
    fireEvent.click(screen.getByRole("button", { name: "保存草稿" }));
    await waitFor(() => expect(repository.saveSkillDraft).toHaveBeenCalledWith("skill-charging", expect.objectContaining({ parsing: expect.objectContaining({ schemaVersion: "parsing/v1", extractors: [expect.objectContaining({ id: "current" })] }) }), null, "current"));
    await waitFor(() => expect(screen.getByRole("button", { name: "发布" })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "发布" }));
    const dialog = screen.getByRole("dialog", { name: "发布技能" });
    expect(within(dialog).getByLabelText("解析规则差异")).toHaveTextContent("current · 新增");
    fireEvent.click(within(dialog).getByRole("button", { name: "发布" }));
    await waitFor(() => expect(repository.publishSkill).toHaveBeenCalledWith("skill-charging", "saved"));
  });
  it("allows section changes while retaining invalid format drafts and blocking writes", async () => {
    const { repository } = setup({ section: "parsing" });
    await userEvent.click(await screen.findByRole("tab", { name: "基础格式" }));
    const nav = within(screen.getByRole("navigation", { name: "技能分区导航" }));
    fireEvent.change(screen.getByRole("textbox", { name: "时间戳模式" }), { target: { value: "(?=bad)" } });
    const actions = within(screen.getByRole("group", { name: "未发布更改" }));
    expect(actions.getByRole("button", { name: "保存草稿" })).toBeDisabled();
    expect(actions.getByRole("button", { name: "发布" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "试运行" })).toBeDisabled();
    fireEvent.click(nav.getByRole("button", { name: "概览" }));
    expect(screen.queryByRole("textbox", { name: "时间戳模式" })).not.toBeInTheDocument();
    expect(actions.getByRole("button", { name: "发布" })).toBeDisabled();
    fireEvent.click(nav.getByRole("button", { name: "样例与解析" }));
    expect(screen.getByRole("textbox", { name: "时间戳模式" })).toHaveValue("(?=bad)");
    fireEvent.click(actions.getByRole("button", { name: "放弃草稿" }));
    fireEvent.click(within(screen.getByRole("dialog", { name: "放弃草稿？" })).getByRole("button", { name: "放弃草稿" }));
    await userEvent.click(screen.getByRole("tab", { name: "基础格式" }));
    expect(screen.getByRole("textbox", { name: "时间戳模式" })).toHaveValue("");
    expect(screen.queryByRole("button", { name: "保存草稿" })).not.toBeInTheDocument();
    expect(repository.saveSkillDraft).not.toHaveBeenCalled();
  });
  it("opens the source section and includes its default draft in publication review", async () => {
    const { repository } = setup();
    await screen.findByRole("textbox", { name: "描述" });
    await userEvent.click(screen.getByRole("button", { name: "源码" }));
    await userEvent.click(await screen.findByRole("button", { name: "设为默认" }));
    expect(repository.setDefaultSourceSnapshot).toHaveBeenCalledWith("skill-charging", "source-default");
    expect(await screen.findByText("草稿默认")).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "发布" }));
    const review = within(screen.getByRole("dialog", { name: "发布技能" }));
    expect(review.getByLabelText("源码差异")).toHaveTextContent("默认源码快照");
    expect(review.getByLabelText("变更摘要")).toHaveTextContent("源码 1 项");
    await userEvent.click(review.getByRole("button", { name: "发布" }));
    await waitFor(() => expect(repository.publishSkill).toHaveBeenCalledWith("skill-charging", "source-draft"));
  });
  it("shows compact overview facts without leaking the internal skill id", async () => {
    setup();
    await screen.findByRole("textbox", { name: "描述" });
    expect(screen.queryByText("技能标识")).not.toBeInTheDocument();
    expect(screen.queryByText("skill-charging")).not.toBeInTheDocument();
    const overview = screen.getByRole("heading", { name: "概览" }).closest("section")!;
    expect(within(overview).queryByText("名称")).not.toBeInTheDocument();
    expect(within(overview).queryByText("当前版本")).not.toBeInTheDocument();
    expect(within(overview).queryByText("草稿状态")).not.toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "已配置内容" })).not.toBeInTheDocument();
    expect(within(overview).getByText(/^v2 · 历史署名未记录 发布于 \d{4}\/\d{2}\/\d{2} \d{2}:\d{2}$/)).toBeVisible();
    expect(within(overview).getByText("有帮助率")).toBeVisible();
    expect(within(overview).getByText("最小 4096，上限 8000")).toBeVisible();
    await userEvent.hover(screen.getByRole("button", { name: "令牌预算说明" }));
    expect(await screen.findByRole("tooltip")).toHaveTextContent("每次模型调用前检查累计令牌用量，单次调用可能超出预算");
  });
  it("shows the legacy identity description without marking dirty and preserves an explicit clear", async () => {
    const { repository } = setup({ legacyDescription: true });
    const description = await screen.findByRole("textbox", { name: "描述" });
    expect(description).toHaveValue("充电链路日志分析");
    expect(screen.queryByRole("button", { name: "保存草稿" })).not.toBeInTheDocument();
    fireEvent.change(description, { target: { value: "" } });
    expect(description).toHaveValue("");
    await userEvent.click(screen.getByRole("button", { name: "保存草稿" }));
    await waitFor(() => expect(repository.saveSkillDraft).toHaveBeenCalledWith("skill-charging", expect.objectContaining({ description: "" }), null, "current"));
    expect(description).toHaveValue("");
  });
  it("shows draft bar after editing and publishes the displayed summary with the saved draft id", async () => {
    const { repository, onPublished } = setup();
    const description = await screen.findByRole("textbox", { name: "描述" });
    expect(screen.queryByRole("button", { name: "保存草稿" })).not.toBeInTheDocument();
    fireEvent.change(description, { target: { value: "新描述" } });
    await userEvent.click(screen.getByRole("button", { name: "诊断流程" }));
    fireEvent.change(screen.getByRole("textbox", { name: "诊断流程内容" }), { target: { value: "新流程" } });
    const bar = screen.getByRole("group", { name: "未发布更改" });
    await userEvent.click(within(bar).getByRole("button", { name: "发布" }));
    const dialog = screen.getByRole("dialog", { name: "发布技能" });
    expect(within(dialog).getByLabelText("概览差异")).toHaveTextContent("新描述");
    expect(within(dialog).getByText("概览 1 项 · 诊断流程 1 项")).toBeVisible();
    expect(within(dialog).getAllByRole("heading", { level: 3 }).map((heading) => heading.textContent)).toEqual(["发布前测试", "概览", "诊断流程"]);
    await userEvent.click(within(dialog).getByRole("button", { name: "发布" }));
    await waitFor(() => expect(onPublished).toHaveBeenCalledWith("已发布 v3"));
    expect(repository.saveSkillDraft).toHaveBeenCalledWith("skill-charging", expect.objectContaining({ description: "新描述" }), null, "current");
    expect(repository.publishSkill).toHaveBeenCalledWith("skill-charging", "saved");
    await waitFor(() => expect(screen.queryByRole("button", { name: "保存草稿" })).not.toBeInTheDocument());
  });
  it("uses the loaded draft base, then the fresh id on a subsequent save", async () => {
    const { repository } = setup({ draft: true });
    fireEvent.change(await screen.findByRole("textbox", { name: "描述" }), { target: { value: "修改一次" } });
    await userEvent.click(screen.getByRole("button", { name: "保存草稿" }));
    await waitFor(() => expect(repository.saveSkillDraft).toHaveBeenCalledWith("skill-charging", expect.objectContaining({ description: "修改一次" }), "draft", "current"));
    await waitFor(() => expect(screen.getByRole("button", { name: "保存草稿" })).toBeDisabled());
    fireEvent.change(screen.getByRole("textbox", { name: "描述" }), { target: { value: "修改两次" } });
    await userEvent.click(screen.getByRole("button", { name: "保存草稿" }));
    await waitFor(() => expect(repository.saveSkillDraft).toHaveBeenLastCalledWith("skill-charging", expect.objectContaining({ description: "修改两次" }), "saved", "current"));
  });
  it("shows conflict and reloads only after confirming loss of local edits", async () => {
    const { skill, repository } = setup();
    repository.saveSkillDraft.mockRejectedValueOnce(conflictError());
    fireEvent.change(await screen.findByRole("textbox", { name: "描述" }), { target: { value: "本地修改" } });
    await userEvent.click(screen.getByRole("button", { name: "保存草稿" }));
    const warning = await screen.findByRole("alert");
    expect(warning).toHaveTextContent("草稿已被其他人更新");
    expect(warning).toHaveClass("status-banner");
    expect(warning).toHaveAttribute("data-tone", "warning");
    skill.currentRevision = { ...skill.currentRevision, id: "other-current", number: 3, spec: { schemaVersion: "skill/v1", description: "新发布的描述" } };
    skill.draft = { ...skill.currentRevision, id: "other", number: 4, status: "draft", spec: { schemaVersion: "skill/v1", description: "其他作者" } };
    await userEvent.click(screen.getByRole("button", { name: "重新加载" }));
    expect(repository.getLogSkill).toHaveBeenCalledTimes(1);
    await userEvent.click(within(screen.getByRole("dialog", { name: "重新加载草稿？" })).getByRole("button", { name: "重新加载" }));
    await waitFor(() => expect(screen.getByRole("textbox", { name: "描述" })).toHaveValue("其他作者"));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "发布" }));
    const dialog = screen.getByRole("dialog", { name: "发布技能" });
    const descriptionRow = within(dialog).getByRole("rowheader", { name: "描述" }).closest("tr")!;
    expect(within(descriptionRow).getAllByRole("cell").map((cell) => cell.textContent)).toEqual(["新发布的描述", "其他作者"]);
    await userEvent.click(within(dialog).getByRole("button", { name: "取消" }));
    fireEvent.change(screen.getByRole("textbox", { name: "描述" }), { target: { value: "新编辑" } });
    await userEvent.click(screen.getByRole("button", { name: "保存草稿" }));
    await waitFor(() => expect(repository.saveSkillDraft).toHaveBeenLastCalledWith("skill-charging", expect.objectContaining({ description: "新编辑" }), "other", "other-current"));
  });
  it("handles stale publication through the same conflict banner", async () => {
    const { repository } = setup({ draft: true });
    repository.publishSkill.mockRejectedValueOnce(conflictError());
    await userEvent.click(await screen.findByRole("button", { name: "发布" }));
    await userEvent.click(within(screen.getByRole("dialog", { name: "发布技能" })).getByRole("button", { name: "发布" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("草稿已被其他人更新");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });
  it("confirms discard and resets to the publication", async () => {
    const { repository } = setup({ draft: true });
    await userEvent.click(await screen.findByRole("button", { name: "放弃草稿" }));
    expect(repository.discardSkillDraft).not.toHaveBeenCalled();
    expect(within(screen.getByRole("dialog", { name: "放弃草稿？" })).getByRole("button", { name: "放弃草稿" })).toHaveClass("danger");
    await userEvent.click(within(screen.getByRole("dialog", { name: "放弃草稿？" })).getByRole("button", { name: "放弃草稿" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: "保存草稿" })).not.toBeInTheDocument());
    expect(repository.discardSkillDraft).toHaveBeenCalledWith("skill-charging", "draft");
    expect(screen.getByRole("textbox", { name: "描述" })).toHaveValue("充电链路日志分析");
  });
  it("discards local-only edits without calling the server even when another author has since saved a draft", async () => {
    const { skill, repository } = setup();
    fireEvent.change(await screen.findByRole("textbox", { name: "描述" }), { target: { value: "本地修改" } });
    skill.draft = { ...skill.currentRevision, id: "other", status: "draft", spec: { ...skill.currentRevision.spec, description: "其他作者" } };
    await userEvent.click(screen.getByRole("button", { name: "放弃草稿" }));
    await userEvent.click(within(screen.getByRole("dialog", { name: "放弃草稿？" })).getByRole("button", { name: "放弃草稿" }));
    expect(screen.getByRole("textbox", { name: "描述" })).toHaveValue("充电链路日志分析");
    expect(screen.queryByRole("button", { name: "保存草稿" })).not.toBeInTheDocument();
    expect(repository.discardSkillDraft).not.toHaveBeenCalled();
    expect(repository.getLogSkill).toHaveBeenCalledTimes(1);
    expect(skill.draft.id).toBe("other");
  });
  it("shows the conflict banner when discarding the observed draft loses a race", async () => {
    const { skill, repository } = setup({ draft: true });
    fireEvent.change(await screen.findByRole("textbox", { name: "描述" }), { target: { value: "本地修改" } });
    skill.draft = { ...skill.draft!, id: "other", spec: { schemaVersion: "skill/v1", description: "其他作者" } };
    repository.discardSkillDraft.mockRejectedValueOnce(conflictError());
    await userEvent.click(screen.getByRole("button", { name: "放弃草稿" }));
    await userEvent.click(within(screen.getByRole("dialog", { name: "放弃草稿？" })).getByRole("button", { name: "放弃草稿" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("草稿已被其他人更新");
    expect(repository.discardSkillDraft).toHaveBeenCalledWith("skill-charging", "draft");
    expect(repository.getLogSkill).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("textbox", { name: "描述" })).toHaveValue("本地修改");
    expect(skill.draft.id).toBe("other");
  });
  it("does not send the selected sample to a replacement repository", async () => {
    const { repository, changeContext } = setup({ section: "decoding" });
    fireEvent.click(await screen.findByRole("button", { name: /^选择样例第 1 行/ }));
    await waitFor(() => expect(repository.parsePreview).toHaveBeenCalled());
    const next = { ...repository, getSkillSample: vi.fn(async () => null), parsePreview: vi.fn() };
    changeContext(next, true);
    await screen.findByRole("button", { name: "上传样例日志" });
    expect(next.parsePreview).not.toHaveBeenCalled();
  });
  it("drops an open rollback confirmation when editing access is withdrawn", async () => {
    const { repository, changeContext } = setup({ section: "versions" });
    fireEvent.click(await screen.findByRole("button", { name: "回滚到此版本" }));
    expect(screen.getByRole("dialog", { name: "回滚到 v1？" })).toBeVisible();
    changeContext(repository, false);
    expect(screen.queryByRole("dialog", { name: "回滚到 v1？" })).not.toBeInTheDocument();
    changeContext(repository, true);
    expect(screen.queryByRole("dialog", { name: "回滚到 v1？" })).not.toBeInTheDocument();
    expect(repository.restoreSkillRevision).not.toHaveBeenCalled();
  });
  it("follows the first draft saved while the version panel is already open", async () => {
    setup({ singleVersion: true });
    fireEvent.change(await screen.findByRole("textbox", { name: "描述" }), { target: { value: "草稿改动" } });
    fireEvent.click(screen.getByRole("button", { name: "版本" }));
    await screen.findByRole("table", { name: "技能版本历史" });
    fireEvent.click(screen.getByRole("button", { name: "保存草稿" }));
    expect(await screen.findByRole("combobox", { name: "变更后版本" })).toHaveAttribute("data-value", "saved");
    expect(screen.getByLabelText("概览差异")).toHaveTextContent("草稿改动");
  });
  it("compares a first saved draft against its release and swaps directions without a write", async () => {
    const { repository } = setup({ section: "versions", singleVersion: true, draft: true, canEdit: false });
    const before = await screen.findByRole("combobox", { name: "变更前版本" });
    const after = screen.getByRole("combobox", { name: "变更后版本" });
    expect(before).toHaveAttribute("data-value", "current");
    expect(after).toHaveAttribute("data-value", "draft");
    await userEvent.click(screen.getByRole("button", { name: "交换版本" }));
    expect(before).toHaveAttribute("data-value", "draft");
    expect(after).toHaveAttribute("data-value", "current");
    const row = within(screen.getByLabelText("概览差异")).getByRole("rowheader", { name: "描述" }).closest("tr")!;
    expect(within(row).getAllByRole("cell").map((cell) => cell.textContent)).toEqual(["草稿描述", "充电链路日志分析"]);
    expect(repository.restoreSkillRevision).not.toHaveBeenCalled();
    expect(repository.saveSkillDraft).not.toHaveBeenCalled();
  });
  it("compares the previous revision to current, selects the before version from history, and confirms rollback", async () => {
    const { repository, onPublished } = setup({ section: "versions" });
    expect(await screen.findByRole("combobox", { name: "变更前版本" })).toHaveAttribute("data-value", "old");
    expect(screen.getByRole("combobox", { name: "变更后版本" })).toHaveAttribute("data-value", "current");
    const history = screen.getByRole("table", { name: "技能版本历史" });
    const descriptionRow = within(screen.getByLabelText("概览差异")).getByRole("rowheader", { name: "描述" }).closest("tr")!;
    expect(within(descriptionRow).getAllByRole("cell").map((cell) => cell.textContent)).toEqual(["旧描述", "充电链路日志分析"]);
    await userEvent.click(within(history).getByRole("button", { name: "v2" }));
    expect(screen.getByRole("combobox", { name: "变更前版本" })).toHaveAttribute("data-value", "current");
    expect(screen.getByText("两个版本内容相同")).toBeVisible();
    expect(screen.getByRole("button", { name: "交换版本" })).toBeDisabled();
    await userEvent.click(within(history).getByRole("button", { name: "v1" }));
    expect(screen.getByRole("combobox", { name: "变更前版本" })).toHaveAttribute("data-value", "old");
    expect(screen.getByRole("combobox", { name: "变更后版本" })).toHaveAttribute("data-value", "current");
    await userEvent.click(screen.getByRole("button", { name: "回滚到此版本" }));
    expect(repository.restoreSkillRevision).not.toHaveBeenCalled();
    expect(within(screen.getByRole("dialog", { name: "回滚到 v1？" })).getByRole("button", { name: "确认" })).toHaveClass("primary");
    await userEvent.click(within(screen.getByRole("dialog", { name: "回滚到 v1？" })).getByRole("button", { name: "确认" }));
    await waitFor(() => expect(repository.restoreSkillRevision).toHaveBeenCalledWith("skill-charging", "old"));
    expect(onPublished).toHaveBeenCalledWith("已发布 v3");
  });
  it("reports a server-side restore failure", async () => {
    const { repository } = setup({ section: "versions" });
    repository.restoreSkillRevision.mockRejectedValueOnce(new Error("restore failed"));
    await userEvent.click(await screen.findByRole("button", { name: "回滚到此版本" }));
    await userEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "确认" }));
    const error = await screen.findByRole("alert");
    expect(error).toHaveTextContent("操作失败，请重试。");
    expect(error).toHaveClass("status-banner");
    expect(error).toHaveAttribute("data-tone", "danger");
  });
  it("confirms replacement and rolls back directly when a draft exists", async () => {
    const { repository } = setup({ section: "versions", draft: true });
    await userEvent.click(await screen.findByRole("button", { name: "回滚到此版本" }));
    expect(screen.getByRole("dialog")).toHaveTextContent("回滚将替换当前未发布的草稿");
    expect(repository.restoreSkillRevision).not.toHaveBeenCalled();
    await userEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "确认" }));
    await waitFor(() => expect(repository.restoreSkillRevision).toHaveBeenCalledWith("skill-charging", "old"));
  });
  it("enables every section and switches freely without dropping local edits", async () => {
    const { onNavigate } = setup();
    fireEvent.change(await screen.findByRole("textbox", { name: "描述" }), { target: { value: "未保存" } });
    expect(screen.getByRole("button", { name: "解码" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "信号" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "测试" })).toBeEnabled();
    expect(screen.getByRole("button", { name: /集成/ })).toBeEnabled();
    await userEvent.click(screen.getByRole("button", { name: "测试" }));
    expect(screen.getByRole("table", { name: "解析测试列表" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "版本" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(onNavigate).toHaveBeenCalledWith("/log-admin/skills/skill-charging?section=versions");
    expect(screen.getByRole("group", { name: "未发布更改" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "概览" }));
    expect(screen.getByRole("textbox", { name: "描述" })).toHaveValue("未保存");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });
  it("uses the app leave guard and beforeunload for unsaved edits", async () => {
    setup();
    fireEvent.change(await screen.findByRole("textbox", { name: "描述" }), { target: { value: "未保存" } });
    const unload = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(unload); expect(unload.defaultPrevented).toBe(true);
    let decision: boolean | Promise<boolean> = false;
    // requestSettingsLeave is the same event used by the app router.
    act(() => { decision = requestSettingsLeave(); });
    await userEvent.click(within(screen.getByRole("dialog", { name: "放弃未保存的更改？" })).getByRole("button", { name: "取消" }));
    await expect(decision).resolves.toBe(false);
  });
  it.each([{ apiMode: false }, { canEdit: false }])("keeps mock and viewer authoring disabled: %j", async (options) => {
    const { repository } = setup(options);
    expect(await screen.findByRole("textbox", { name: "描述" })).toBeDisabled();
    expect(screen.getByText(/仅供查看；/)).toBeInTheDocument();
    expect(repository.saveSkillDraft).not.toHaveBeenCalled();
  });
  it("renders the standard missing state for an inaccessible id", async () => {
    render(<SkillWorkspace skillId="missing" search="" apiMode={false} canEdit={false} onNavigate={vi.fn()} onPublished={vi.fn()} />);
    expect(await screen.findByText("未找到分析技能")).toBeVisible();
    expect(screen.getByRole("button", { name: "返回分析技能" })).toBeEnabled();
  });
});

import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { EditorView } from "@codemirror/view";
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { ComponentProps } from "react";
import type { DtsPlatformDraft, DtsPlatformVersion, DtsPlatformDraftInput } from "@wiseeff/dto-schemas";
import { requestSettingsLeave } from "@/application/settingsFormNavigation";
import { createApiClient, WiseEffApiError } from "@/infrastructure/http/apiClient";
import { createDtsPlatformVersionClient } from "@/infrastructure/http/dtsPlatformVersionClient";
import { createSharedDtsiClient } from "@/infrastructure/http/sharedDtsiClient";
import { PlatformConfigEditor } from "./PlatformConfigEditor";

beforeAll(() => {
  Range.prototype.getClientRects ??= () => [] as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect ??= () => new DOMRect();
});

const stamp = "2026-12-03T00:00:00Z";
const inputs = {includeSearchPaths: [], defines: {}};
const version: DtsPlatformVersion = {
  id: "11111111-1111-4111-8111-111111111111", version: 1, createdAt: stamp,
  name: "nanchang", configSource: "/ { published; };", buildInputs: inputs, pins: [],
};
const draft: DtsPlatformDraft = {
  id: "22222222-2222-4222-8222-222222222222", revision: 3, updatedAt: stamp, name: version.name,
  baseVersionId: version.id, configSource: "/ { server; };", buildInputs: inputs, pins: [],
};
function setup(overrides: Partial<ComponentProps<typeof PlatformConfigEditor>> = {}) {
  const registry = {
    ...createDtsPlatformVersionClient(), history: vi.fn().mockResolvedValue({items: [version], total: 1}),
    get: vi.fn().mockResolvedValue(version), draft: vi.fn().mockResolvedValue(draft),
    saveDraft: vi.fn(async (input: DtsPlatformDraftInput) => ({...draft, name: input.name.trim(), pins: input.pins,
      configSource: input.configSource, buildInputs: input.buildInputs ?? inputs, baseVersionId: input.expectedBaseVersionId,
      revision: (input.expectedDraft?.revision ?? 0) + 1})),
    check: vi.fn().mockResolvedValue({complete:true,sources:[],diagnostics:[]}),
    publishDraft: vi.fn().mockResolvedValue(version), discardDraft: vi.fn().mockResolvedValue(undefined),
  };
  const shared = {...createSharedDtsiClient(createApiClient({baseUrl: "/"})), detail: vi.fn(async (resourceId: string) => ({
    resourceId, name: resourceId, state: "active" as const, updatedAt: stamp, lifecycleRevision: 1, draftRevision: null,
    currentVersion: {resourceId, name: resourceId, id: resourceId + "-version", version: 1,
      digest: "fixed", createdAt: stamp, createdByUserId: "author", changeDescription: "首次发布"},
  }))};
  const onPublished = vi.fn(() => requestSettingsLeave()), onSaved = vi.fn(() => requestSettingsLeave());
  const onBack = vi.fn(() => requestSettingsLeave()), onDiscarded = vi.fn(() => requestSettingsLeave());
  const view = render(<PlatformConfigEditor registry={registry} shared={shared} initialDraft={null} sourceVersion={null} headVersion={null}
    onPublished={onPublished} onSaved={onSaved} onBack={onBack} onDiscarded={onDiscarded} {...overrides} />);
  return {registry, onPublished, onSaved, onBack, onDiscarded, ...view};
}
function source() {
  return EditorView.findFromDOM(screen.getByRole("textbox", {name: "config.dts 源码"}))!;
}
function typeSource(text: string) {
  const editor = source();
  act(() => editor.dispatch({changes: {from: 0, to: editor.state.doc.length, insert: text}}));
}
function file(bytes: Uint8Array) {
  const upload = new File([new Uint8Array(bytes)], "config.dts");
  Object.defineProperty(upload, "arrayBuffer", {value: async () => bytes.buffer});
  fireEvent.change(screen.getByLabelText("导入 config.dts 文件"), {target: {files: [upload]}});
}
const click = (name: string) => fireEvent.click(screen.getByRole("button", {name}));

describe("organization platform config editor", () => {
  it("saves original uploaded bytes and validated preprocessing before publishing the reviewed exact draft", async () => {
    const {registry, onSaved, onPublished} = setup();
    fireEvent.change(screen.getByLabelText("平台名称"), {target: {value: "nanchang"}});
    const text = '\ufeff/dts-v1/;\r\n#include "nanchang_vdec.dtsi"\r\n';
    file(new TextEncoder().encode(text));
    await waitFor(() => expect(source().state.doc.toString()).toContain("nanchang_vdec.dtsi"));
    fireEvent.change(screen.getByLabelText("包含文件搜索目录"), {target: {value: "inc\ncommon/inc"}});
    fireEvent.change(screen.getByLabelText("预处理宏"), {target: {value: "BROKEN"}});
    expect(screen.getByRole("button", {name: "复核并发布"})).toBeDisabled();
    click("保存草稿");
    expect(await screen.findByRole("alert")).toHaveTextContent("NAME=value");
    expect(registry.saveDraft).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText("预处理宏"), {target: {value: "SOC_ID=42"}});
    click("保存草稿");
    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
    expect(onSaved.mock.results[0].value).toBe(true);
    expect(registry.saveDraft).toHaveBeenCalledWith({name: "nanchang", configSource: text, pins: [],projectProvidedPaths:[],
      buildInputs: {includeSearchPaths: ["inc", "common/inc"], defines: {SOC_ID: "42"}}, expectedDraft: null, expectedBaseVersionId: null});
    expect(screen.getByRole("button", {name: "保存草稿"})).toBeDisabled();
    click("复核并发布");
    expect(await screen.findByRole("dialog", {name: "发布平台版本？"})).toHaveTextContent("草稿修订 1");
    expect(registry.publishDraft).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.getByRole("button", {name:"发布版本"})).toBeEnabled());
    click("发布版本");
    await waitFor(() => expect(onPublished).toHaveBeenCalledWith(version));
    expect(onPublished.mock.results[0].value).toBe(true);
    expect(registry.publishDraft).toHaveBeenCalledWith({id: draft.id, revision: 1});
  });

  it("stages ordered shared mounts without project context and saves against the selected platform head", async () => {
    const pins = ["common", "nanchang"].map(name => ({resourceId: name, versionId: name + "-version", mountPath: name}));
    const head = {...version, pins};
    const {registry} = setup({platformName: "nanchang", headVersion: head, sourceVersion: head});
    click("配置共享包");
    const dialog = await screen.findByRole("dialog", {name: "平台共享包和顺序"});
    const rows = await within(dialog).findAllByRole("listitem");
    fireEvent.click(within(rows[0]).getByRole("button", {name: "下移"}));
    fireEvent.click(within(dialog).getByRole("button", {name: "使用此顺序"}));
    click("保存草稿");
    await waitFor(() => expect(registry.saveDraft).toHaveBeenCalledWith(expect.objectContaining({
      pins: [pins[1], pins[0]], expectedBaseVersionId: head.id, expectedDraft: null,
    })));
  });

  it("keeps local source on conflict, observes a changed base before explicitly rebasing, and refuses to overwrite a newer draft", async () => {
    const {registry} = setup({platformName: version.name, sourceVersion: version, headVersion: version, initialDraft: draft});
    typeSource("/ { local; };");
    const next = {...version, id: "33333333-3333-4333-8333-333333333333", version: 2};
    registry.saveDraft.mockRejectedValueOnce(new WiseEffApiError("CONFLICT", "", {reason: "platform-base-changed"}, ""));
    registry.history.mockResolvedValue({items: [next], total: 2}); registry.get.mockResolvedValue(next);
    click("保存草稿");
    await screen.findByText(/本地输入已保留/);
    expect(source().state.doc.toString()).toContain("local");
    expect(screen.getByRole("button", {name: "保存草稿"})).toBeDisabled();
    click("核对最新内容");
    const inspect = await screen.findByRole("dialog", {name: "核对最新平台配置"});
    fireEvent.click(within(inspect).getByRole("button", {name: "保留本地编辑，以 v2 为基线"}));
    registry.saveDraft.mockRejectedValueOnce(new WiseEffApiError("CONFLICT", "", {reason: "platform-draft-changed"}, ""));
    click("保存草稿");
    expect(registry.saveDraft).toHaveBeenLastCalledWith(expect.objectContaining({
      configSource: "/ { local; };", expectedBaseVersionId: next.id, expectedDraft: {id: draft.id, revision: 3},
    }));
    await screen.findByText(/本地输入已保留/);
    registry.draft.mockResolvedValue({...draft, revision: 4, baseVersionId: next.id, configSource: "/ { colleague; };"});
    click("核对最新内容");
    const latest = await screen.findByRole("dialog", {name: "核对最新平台配置"});
    expect(within(latest).queryByRole("button", {name: /保留本地编辑，以/})).not.toBeInTheDocument();
    fireEvent.click(within(latest).getByRole("button", {name: "放弃本地编辑并载入最新内容"}));
    expect(source().state.doc.toString()).toContain("colleague");
    expect(screen.getByRole("button", {name: "保存草稿"})).toBeDisabled();
  });

  it("guards dirty navigation and file replacement, keeps typing after invalid UTF-8, and confirms exact draft deletion", async () => {
    const {registry, onBack, onDiscarded} = setup({platformName: version.name, sourceVersion: version, headVersion: version, initialDraft: draft});
    typeSource("/ { local; };");
    file(Uint8Array.from([255]));
    expect(await screen.findByRole("alert")).toHaveTextContent("UTF-8");
    expect(source().state.doc.toString()).toContain("local");
    file(new TextEncoder().encode("/ { uploaded; };"));
    await screen.findByRole("dialog", {name: "替换当前 config.dts？"});
    click("保留当前源码");
    click("返回平台配置");
    await screen.findByRole("dialog", {name: "放弃未保存的更改？"});
    click("继续编辑");
    expect(onBack).not.toHaveBeenCalled();
    expect(source().state.doc.toString()).toContain("local");
    click("丢弃草稿");
    expect(registry.discardDraft).not.toHaveBeenCalled();
    click("确认丢弃");
    await waitFor(() => expect(onDiscarded).toHaveBeenCalledTimes(1));
    expect(onDiscarded.mock.results[0].value).toBe(true);
    expect(registry.discardDraft).toHaveBeenCalledWith({id: draft.id, revision: 3});
  });

  it("blocks duplicate writes and ignores completion after the organization editor unmounts", async () => {
    const {registry, onSaved, unmount} = setup({platformName: version.name, sourceVersion: version, headVersion: version});
    let finish!: (value: DtsPlatformDraft) => void;
    registry.saveDraft.mockImplementationOnce(() => new Promise(resolve => {finish = resolve;}));
    typeSource("/ { edit; };");
    click("保存草稿");
    expect(screen.getByRole("button", {name: "保存中…"})).toBeDisabled();
    expect(requestSettingsLeave()).toBe(false);
    unmount();
    await act(async () => finish(draft));
    expect(onSaved).not.toHaveBeenCalled();
    expect(requestSettingsLeave()).toBe(true);
  });
});

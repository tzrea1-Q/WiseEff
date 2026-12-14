import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WiseEffApiError } from "@/infrastructure/http/apiClient";
import type { createProjectSourceDraftClient, ProjectSourceDraft, ProjectSourceDraftSave } from "@/infrastructure/http/projectSourceDraftClient";
import { WorkbenchProjectSourcesDialog } from "./WorkbenchProjectSourcesDialog";
import * as downloads from "./workbenchShellHelpers";

const overlay = '/dts-v1/;\n/plugin/;\n/include/ "pin.dtsi"\n';
const base: ProjectSourceDraft = {
  digest:"c".repeat(64), baseRevisionId:null, members:[], requiredPrivatePaths:[], hasChanges:false,
};
function api(draft = base) {
  return {
    get: vi.fn(async () => draft),
    save: vi.fn(async (_project: string, _set: string, input: ProjectSourceDraftSave) => ({
      ...base, digest:"d".repeat(64), hasChanges:true, requiredPrivatePaths:input.requiredPrivatePaths,
      members: input.members.map((row, i) => ({...row, id:row.id ?? "new-file-" + i})),
    })),
    discard: vi.fn(async () => {}),
    readRevisionIncludes: vi.fn(async () => null),
    inspectArchive: vi.fn<ReturnType<typeof createProjectSourceDraftClient>["inspectArchive"]>(),
  };
}
function setup(client = api(), initialArchive?: File) {
  const onReview = vi.fn(), onDismiss = vi.fn();
  render(<WorkbenchProjectSourcesDialog projectId="CMM" configSetId="board" configName="AL10" client={client} initialArchive={initialArchive} onReview={onReview} onDismiss={onDismiss}/>);
  return {onReview, onDismiss};
}
function file(path: string, content: string, directory = true) {
  const source = new File([content], path.split("/").at(-1)!);
  Object.defineProperties(source, {
    webkitRelativePath:{value:directory ? path : ""},
    arrayBuffer:{value:async () => new TextEncoder().encode(content).buffer},
  });
  return source;
}
afterEach(() => {cleanup(); vi.restoreAllMocks();});

describe("project source drafts", () => {
  it("imports a board directory with both LCD files, saves a missing required path and then opens platform review", async () => {
    const client = api(), {onReview} = setup(client);
    const inputs = [
      file("CMM/overlay.dts", overlay), file("CMM/lcdkit3.0/default/devkit_lcd_kit.dtsi", "/ {};"),
      file("CMM/lcdkit3.0/cmm/devkit_lcd_kit.dtsi", "\uFEFF/ { value = <2>; };\r\n"), file("CMM/readme.txt", "ignore"),
    ];
    fireEvent.change(await screen.findByLabelText("选择项目源码目录"), {target:{files:inputs}});
    fireEvent.click(await screen.findByLabelText("仅导入目录内容"));
    fireEvent.click(screen.getByRole("button",{name:"确认导入"}));
    expect(await screen.findByText(/已忽略 1 项/)).toBeVisible();
    expect(screen.getByRole("combobox", {name:"产品入口"})).toHaveTextContent("overlay.dts");
    fireEvent.click(screen.getByText(/由本项目提供的必备文件/));
    fireEvent.change(screen.getByLabelText("必备相对路径（每行一个）"), {target:{value:"pin.dtsi"}});
    expect(screen.getByRole("button", {name:"前往平台预览"})).toBeDisabled();
    fireEvent.click(screen.getByRole("button", {name:"保存草稿"}));
    expect(await screen.findByText("项目源码草稿已保存。")).toBeVisible();
    expect(client.save).toHaveBeenCalledWith("CMM", "board", {baseDigest:base.digest, requiredPrivatePaths:["pin.dtsi"], members:[
      {sourceName:"overlay.dts", role:"overlay", content:overlay},
      {sourceName:"lcdkit3.0/default/devkit_lcd_kit.dtsi", role:"include", content:"/ {};"},
      {sourceName:"lcdkit3.0/cmm/devkit_lcd_kit.dtsi", role:"include", content:"\uFEFF/ { value = <2>; };\r\n"},
    ]});
    fireEvent.click(screen.getByRole("button", {name:"前往平台预览"}));
    expect(onReview).toHaveBeenCalledWith(expect.objectContaining({digest:"d".repeat(64), hasChanges:true}), undefined);
  });

  it("updates an existing identity, preserves flat-file collisions for rename and lets a missing plugin draft save", async () => {
    const client = api({...base, members:[{id:"stable", sourceName:"pin.dtsi", content:"before", role:"include"}]});
    setup(client);
    const input = await screen.findByLabelText("选择项目源码文件");
    const sources = [file("pin.dtsi","new",false), file("dup.h","left",false), file("dup.h","right",false)];
    fireEvent.change(input, {target:{files:sources}});
    expect(await screen.findByText(/其中替换 1 个/)).toBeVisible();
    expect(screen.getByRole("alert")).toHaveTextContent("项目文件路径重复");
    expect(screen.getByRole("button", {name:"保存草稿"})).toBeDisabled();
    fireEvent.click(within(screen.getByRole("region",{name:"项目文件清单"})).getAllByRole("button",{name:"dup.h"})[1]!);
    fireEvent.change(screen.getByLabelText("相对路径"), {target:{value:"secondary/dup.h"}});
    fireEvent.click(screen.getByRole("button", {name:"保存草稿"}));
    expect(await screen.findByText("项目源码草稿已保存。")).toBeVisible();
    expect(client.save.mock.calls[0]?.[2].members).toEqual([
      {id:"stable", sourceName:"pin.dtsi", content:"new", role:"include"},
      {sourceName:"dup.h", content:"left", role:"include"},
      {sourceName:"secondary/dup.h", content:"right", role:"include"},
    ]);
    expect(screen.getByRole("button", {name:"前往平台预览"})).toBeDisabled();
  });

  it("keeps a conflicted edit visible until explicit reload, and preserves an accepted archive's platform for review", async () => {
    const client = api(), {onReview} = setup(client);
    client.inspectArchive.mockResolvedValue({members:[{sourceName:"overlay.dts", content:overlay, role:"overlay"}], ignored:[],
      requiredPrivatePaths:["pin.dtsi"],platformVersionId:"original-platform"});
    client.save.mockRejectedValueOnce(new WiseEffApiError("CONFLICT", "配置已变更。", {}, "r", 409));
    fireEvent.change(await screen.findByLabelText("选择项目源码 ZIP"), {target:{files:[new File(["sample"], "board.zip")]}});
    expect(await screen.findByText(/已读取 1 个源码文件/)).toBeVisible();
    expect(client.inspectArchive).toHaveBeenCalledWith("CMM", "board", {name:"board.zip", contentBase64:btoa("sample")});
    fireEvent.click(screen.getByRole("button", {name:"保存草稿"}));
    expect(await screen.findByText(/请先?重新核对|请重新核对/)).toBeVisible();
    expect(screen.getByLabelText("源码")).toHaveValue(overlay);
    fireEvent.click(screen.getByRole("button", {name:"重新读取"}));
    const confirm = screen.getByRole("dialog", {name:"放弃未保存的修改？"});
    fireEvent.click(within(confirm).getByRole("button", {name:"放弃修改"}));
    await waitFor(() => expect(client.get).toHaveBeenCalledTimes(2));
    fireEvent.change(await screen.findByLabelText("选择项目源码 ZIP"), {target:{files:[new File(["sample"], "board.zip")]}});
    await screen.findByText(/已读取 1 个源码文件/);
    fireEvent.click(screen.getByRole("button", {name:"保存草稿"}));
    await screen.findByText("项目源码草稿已保存。");
    fireEvent.click(screen.getByRole("button", {name:"前往平台预览"}));
    expect(onReview).toHaveBeenCalledWith(expect.objectContaining({requiredPrivatePaths:["pin.dtsi"]}), "original-platform");
  });

  it("retains an archive supplied by complete-config import through the scoped draft load and saves it once", async () => {
    const client = api();
    client.inspectArchive.mockResolvedValue({members:[{sourceName:"overlay.dts", content:overlay, role:"overlay"}], ignored:[],
      requiredPrivatePaths:["pin.dtsi"], platformVersionId:"original-platform"});
    const {onReview} = setup(client, new File(["archive-contents"], "complete-board.zip"));
    await screen.findByText(/已读取 1 个源码文件/);
    expect(client.inspectArchive).toHaveBeenCalledTimes(1);
    expect(client.inspectArchive).toHaveBeenCalledWith("CMM", "board", {name:"complete-board.zip",contentBase64:btoa("archive-contents")});
    fireEvent.click(screen.getByRole("button",{name:"保存草稿"}));
    await screen.findByText("项目源码草稿已保存。");
    expect(client.inspectArchive).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button",{name:"前往平台预览"}));
    expect(onReview).toHaveBeenCalledWith(expect.objectContaining({requiredPrivatePaths:["pin.dtsi"]}), "original-platform");
  });

  it("previews the retained directory, cancels safely, then replaces only exact paths", async () => {
    const path = "lcdkit3.0/sky/sky_310_h03_v4_6p54.dtsi";
    const client = api({...base, members:[{id:"panel", sourceName:path, role:"include", content:"before"}]});
    setup(client);
    const picker = await screen.findByLabelText("选择项目源码目录");
    const inputs = [file(path, "after"), file("lcdkit3.0/default/panel.dtsi", "other")];
    fireEvent.change(picker,{target:{files:inputs}});
    const preview = within(await screen.findByRole("dialog",{name:"预览目录导入"}));
    expect(preview.getByLabelText("保留所选目录")).toBeChecked();
    expect(preview.getByRole("status")).toHaveTextContent("新增 1 个，覆盖 1 个");
    expect(preview.getByText(path)).toBeVisible();
    fireEvent.click(preview.getByLabelText("仅导入目录内容"));
    expect(preview.getByRole("status")).toHaveTextContent("新增 2 个，覆盖 0 个");
    fireEvent.click(preview.getByText("取消"));
    expect(screen.getByLabelText("源码")).toHaveValue("before");
    expect(screen.getByRole("button", {name:"保存草稿"})).toBeDisabled();
    fireEvent.change(picker,{target:{files:inputs}});
    fireEvent.click(await screen.findByText("确认导入并覆盖 1 个文件"));
    fireEvent.click(screen.getByText("保存草稿"));
    await screen.findByText("项目源码草稿已保存。");
    expect(client.save.mock.calls[0]![2].members).toEqual([
      {id:"panel", sourceName:path, role:"include", content:"after"},
      {sourceName:"lcdkit3.0/default/panel.dtsi", role:"include", content:"other"},
    ]);
  });

  it("pages directory previews without dropping hidden import paths or losing an appended selection", async () => {
    const client = api({...base, members: Array.from({length:30}, (_, i) => ({
      id:"pin-" + i, sourceName:"pin-" + i + ".h", role:"include" as const, content:"original"
    }))});
    setup(client);
    const files = Array.from({length:31}, (_, i) => file("lcdkit3.0/sky/" + i + ".dtsi", "body-" + i));
    fireEvent.change(await screen.findByLabelText("选择项目源码目录"), {target:{files}});
    const paths = within(await screen.findByRole("dialog", {name:"预览目录导入"}));
    expect(paths.getByLabelText("导入路径").children).toHaveLength(30);
    fireEvent.click(within(paths.getByLabelText("导入路径分页")).getByRole("button", {name:"下一页"}));
    expect(paths.getByLabelText("导入路径").children).toHaveLength(1);
    expect(paths.getByText("lcdkit3.0/sky/30.dtsi")).toBeVisible();
    fireEvent.click(paths.getByLabelText("仅导入目录内容"));
    expect(paths.getByText("sky/0.dtsi")).toBeVisible();
    fireEvent.click(paths.getByLabelText("保留所选目录"));
    fireEvent.click(paths.getByRole("button", {name:"确认导入"}));
    const selected = screen.getByText("lcdkit3.0/sky/0.dtsi").closest("button");
    expect(selected).toHaveAttribute("aria-current", "true");
    expect(screen.getByLabelText("源码")).toHaveValue("body-0");
    fireEvent.click(screen.getByText("保存草稿"));
    await screen.findByText("项目源码草稿已保存。");
    const saved = client.save.mock.calls[0]![2];
    expect(saved.members).toHaveLength(61);
    expect(saved.members.at(-1)).toMatchObject({sourceName:"lcdkit3.0/sky/30.dtsi", content:"body-30"});
  });

  it("keeps a prefix selection across pages and applies select-all to every matching path only", async () => {
    const client = api({...base, requiredPrivatePaths:["pin.h", "sky/30.dtsi"], members:[
      {id:"pin", sourceName:"pin.h", role:"include", content:"pin"},
      ...Array.from({length:31}, (_, i) => ({
        id:"sky-" + i, sourceName:"sky/" + i + ".dtsi", role:"include" as const, content:"text"
      }))
    ]});
    setup(client);
    fireEvent.click(await screen.findByText("批量添加前缀"));
    const paths = within(screen.getByRole("dialog",{name:"批量添加前缀"}));
    fireEvent.click(paths.getByLabelText("sky/0.dtsi"));
    fireEvent.click(within(paths.getByLabelText("待移动文件分页")).getByRole("button", {name:"下一页"}));
    fireEvent.click(paths.getByLabelText("sky/30.dtsi"));
    expect(paths.getByText("已选 2 个文件")).toBeVisible();
    fireEvent.change(paths.getByLabelText("筛选待移动文件"), {target:{value:"sky/"}});
    expect(paths.getByLabelText("sky/0.dtsi")).toBeChecked();
    fireEvent.click(paths.getByLabelText("全选筛选结果（31）"));
    expect(paths.getByText("已选 31 个文件")).toBeVisible();
    fireEvent.change(paths.getByLabelText("目录前缀"), {target:{value:"lcdkit3.0"}});
    fireEvent.click(paths.getByText("应用前缀"));
    fireEvent.click(screen.getByText("保存草稿"));
    await screen.findByText("项目源码草稿已保存。");
    const saved = client.save.mock.calls[0]![2];
    expect(saved.requiredPrivatePaths).toEqual(["pin.h","lcdkit3.0/sky/30.dtsi"]);
    expect(saved.members.map(file => file.sourceName)).toEqual(["pin.h", ...Array.from({length:31}, (_, i) => "lcdkit3.0/sky/" + i + ".dtsi")]);
  });

  it("blocks using a file as a parent directory during import and batch moves", async () => {
    const client = api({...base, members:[
      {id:"pin", sourceName:"pin.dtsi", role:"include", content:"original"},
      {id:"header", sourceName:"panel.h", role:"include", content:"header"},
    ]});
    setup(client);
    fireEvent.change(await screen.findByLabelText("选择项目源码目录"), {target:{files:[file("pin.dtsi/new.h","new")]}});
    expect(await screen.findByRole("alert")).toHaveTextContent("pin.dtsi 同时被用作文件和目录");
    expect(screen.getByRole("button", {name:"确认导入"})).toBeDisabled();
    fireEvent.click(screen.getByText("取消"));
    fireEvent.click(screen.getByText("批量添加前缀"));
    fireEvent.click(screen.getByLabelText("panel.h"));
    fireEvent.change(screen.getByLabelText("目录前缀"), {target:{value:"pin.dtsi"}});
    expect(screen.getByRole("button", {name:"应用前缀"})).toBeDisabled();
    expect(screen.getByRole("alert")).toHaveTextContent("pin.dtsi 同时被用作文件和目录");
    expect(client.save).not.toHaveBeenCalled();
  });

  it("moves only the selected paths and required entries, rejecting collisions and traversal atomically", async () => {
    const client = api({...base, requiredPrivatePaths:["sky/a.dtsi","pin.dtsi"], members:[
      {id:"entry", sourceName:"overlay.dts", role:"overlay", content:overlay},
      ...["sky/a.dtsi","sky/b.dtsi","other/sky/b.dtsi"].map(sourceName => ({id:sourceName, sourceName, role:"include" as const, content:"text"})),
    ]});
    setup(client);
    fireEvent.click(await screen.findByText("批量添加前缀"));
    const prefix = screen.getByLabelText("目录前缀");
    fireEvent.click(screen.getByLabelText("sky/a.dtsi"));
    fireEvent.click(screen.getByLabelText("sky/b.dtsi"));
    fireEvent.change(prefix, {target:{value:"../bad"}});
    expect(screen.getByRole("button", {name:"应用前缀"})).toBeDisabled();
    fireEvent.change(prefix, {target:{value:"other"}});
    expect(screen.getByRole("alert")).toHaveTextContent("other/sky/b.dtsi");
    expect(screen.getByRole("button", {name:"应用前缀"})).toBeDisabled();
    fireEvent.change(prefix, {target:{value:"lcdkit3.0/"}});
    fireEvent.click(screen.getByText("应用前缀"));
    fireEvent.click(screen.getByText("保存草稿"));
    await screen.findByText("项目源码草稿已保存。");
    expect(client.save.mock.calls[0]![2]).toMatchObject({
      requiredPrivatePaths:["lcdkit3.0/sky/a.dtsi","pin.dtsi"],
      members:[{sourceName:"overlay.dts",role:"overlay",content:overlay},
        {id:"sky/a.dtsi",sourceName:"lcdkit3.0/sky/a.dtsi"},{id:"sky/b.dtsi",sourceName:"lcdkit3.0/sky/b.dtsi"},
        {sourceName:"other/sky/b.dtsi"}],
    });
  });

  it("restores roles, required paths and the suggested platform from an extracted private ZIP and downloads the edited files", async () => {
    const client = api(), {onReview} = setup(client);
    const platform = "93c610fa-4312-452e-a4f4-ce4d6a1b982a";
    const manifest = JSON.stringify({schemaVersion:"wiseeff-project-sources/v1",members:[{sourceName:"overlay.dts",role:"overlay"},
      {sourceName:"pins/current.h",role:"include"}],requiredPrivatePaths:["pins/current.h"],platformVersionId:platform});
    const download = vi.spyOn(downloads,"downloadProjectSourceArchive").mockResolvedValue();
    const picker = await screen.findByLabelText("选择项目源码目录");
    fireEvent.change(picker,{target:{files:[file("board/wiseeff-project-sources.json",manifest),file("board/overlay.dts",overlay)]}});
    expect(await screen.findByRole("alert")).toHaveTextContent("文件列表不一致");
    expect(client.save).not.toHaveBeenCalled();
    fireEvent.change(picker,{target:{files:[file("board/wiseeff-project-sources.json",manifest),file("board/overlay.dts",overlay),file("board/pins/current.h","#define PIN 4\n")]}});
    await screen.findByText(/已读取 2 个源码文件/);
    fireEvent.click(screen.getByRole("button",{name:"下载项目源码"}));
    await screen.findByText("项目源码 ZIP 已开始下载。");
    expect(download).toHaveBeenCalledWith(expect.objectContaining({platformVersionId:platform, requiredPrivatePaths:["pins/current.h"],
      members:expect.arrayContaining([expect.objectContaining({sourceName:"pins/current.h",content:"#define PIN 4\n",role:"include"})])}));
    fireEvent.click(screen.getByRole("button",{name:"保存草稿"}));
    await screen.findByText("项目源码草稿已保存。");
    fireEvent.click(screen.getByRole("button",{name:"前往平台预览"}));
    expect(onReview).toHaveBeenCalledWith(expect.objectContaining({requiredPrivatePaths:["pins/current.h"]}),platform);
  });
});

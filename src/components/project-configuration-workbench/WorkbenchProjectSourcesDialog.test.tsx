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

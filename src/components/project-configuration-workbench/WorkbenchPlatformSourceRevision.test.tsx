import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { createApiClient } from "@/infrastructure/http/apiClient";
import { createCanonicalMemberAdditionClient } from "@/infrastructure/http/canonicalMemberAdditionClient";
import { createDtsPlatformVersionClient } from "@/infrastructure/http/dtsPlatformVersionClient";
import { createProjectSourceDraftClient } from "@/infrastructure/http/projectSourceDraftClient";
import { createSharedDtsiClient } from "@/infrastructure/http/sharedDtsiClient";
import { WorkbenchPlatformBaselineDialog } from "./WorkbenchPlatformBaselineDialog";

afterEach(cleanup);

it("shows all distinct checks from a failed platform preview and replaces them when the user retries", async () => {
  const versionId = "23333333-3333-4333-8333-333333333333";
  const first = {sourceName: "overlay.dts", line: 632, node: "/charger", property: "weak_source_sleep_enabled",
    message: "weak_source_sleep_enabled 需要整数，实际值为 true。", rawMessage: "Expected integer."};
  const second = {...first, property: "charge_done_sleep_enabled", message: "charge_done_sleep_enabled 需要整数，实际值为 true。"};
  const third = {sourceName: "overlay.dts", line: 632, node: "/charger", property: "recharge_para", message: "recharge_para 的数组项数超过上限。"};
  const standalone = {sourceName: "platform.dtsi", line: 30, message: "平台节点的来源已变化。"};
  const errors = [
    {diagnostics: [first, second], switchConflicts: [{...first, message: first.rawMessage, rawMessage: undefined}, third],
      issues: [{path: ["defines", "BOARD"], message: "构建宏无效。"}]},
    {switchConflicts: [standalone]},
  ];
  const api = createApiClient({baseUrl: "", fetchImpl: async input => {
    const path = String(input);
    if (path.includes("/dts-platform-versions?")) return Response.json({items: [{
      id: versionId, name: "nanchang", version: 3, pins: [], buildInputs: {includeSearchPaths: [], defines: {}}, createdAt: "today",
    }], total: 1});
    if (path.endsWith("/member-addition/preview")) return Response.json({
      error: {code: "VALIDATION_FAILED", message: "项目配置未通过校验。", details: errors.shift()},
    }, {status: 422});
    throw new Error("Unexpected request " + path);
  }});
  render(<WorkbenchPlatformBaselineDialog projectId="CMM" configSetId="config" files={[]} suggestedPlatformId={versionId}
    savedDraft={{digest: "a".repeat(64), baseRevisionId: null, hasChanges: true, requiredPrivatePaths: [],
      members: [{id: "entry", sourceName: "overlay.dts", role: "overlay", content: "/dts-v1/; /plugin/;"}]}}
    drafts={createProjectSourceDraftClient(api)} addition={createCanonicalMemberAdditionClient(api)} registry={createDtsPlatformVersionClient(api)}
    shared={createSharedDtsiClient(api)} onDismiss={vi.fn()} onProjectSources={vi.fn()} onApplied={vi.fn()} />);
  const preview = await screen.findByRole("button", {name: "预览平台关联"});
  await waitFor(() => expect(preview).toBeEnabled());
  fireEvent.click(preview);
  const list = within(await screen.findByRole("list", {name: "平台关联检查结果"}));
  expect(list.getAllByRole("listitem")).toHaveLength(4);
  expect(list.getAllByText("overlay.dts:632")).toHaveLength(3);
  expect(list.getByText(first.message)).toBeVisible();
  expect(list.getByText(second.message)).toBeVisible();
  expect(list.getByText(third.message)).toBeVisible();
  expect(list.getByText("defines.BOARD")).toBeVisible();
  expect(list.getByText("构建宏无效。")).toBeVisible();
  fireEvent.click(within(list.getAllByRole("listitem")[0]!).getByText("查看原始诊断"));
  expect(within(list.getAllByRole("listitem")[0]!).getByText(first.rawMessage)).toBeVisible();
  expect(screen.queryByRole("button", {name: "确认建立首条修订"})).not.toBeInTheDocument();

  fireEvent.click(preview);
  expect(await screen.findByText(standalone.message)).toBeVisible();
  expect(screen.getByText("platform.dtsi:30")).toBeVisible();
  expect(screen.queryByText(first.message)).not.toBeInTheDocument();
});

it("previews and confirms a staged project revision on the same exact platform with both pin.dtsi providers", async () => {
  const versionId = "23333333-3333-4333-8333-333333333333";
  const draftDigest = "a".repeat(64), token = "c".repeat(64);
  const platform = {id: versionId, name:"nanchang",version:3,pins:[],buildInputs:{includeSearchPaths:[],defines:{}},createdAt:"today"};
  const previewBodies: unknown[] = [], applyBodies: unknown[] = [];
  const api = createApiClient({baseUrl:"",fetchImpl:async (input, init) => {
    const path = String(input);
    if (path.includes("/dts-platform-versions?")) return Response.json({items:[platform],total:1});
    if (path.endsWith("/project-sources")) return Response.json({item:{
      digest:draftDigest, baseRevisionId:"previous", hasChanges:true, requiredPrivatePaths:["pin.dtsi"], members:[
        {id:"entry",sourceName:"overlay.dts",role:"overlay",content:"/dts-v1/; /plugin/;"},
        {id:"pins",sourceName:"pin.dtsi",role:"include",content:"/ { value = <2>; };"},
      ],
    }});
    if (path.endsWith("/member-addition/preview")) {
      previewBodies.push(JSON.parse(String(init?.body)));
      return Response.json({item:{proofToken:token,configSetId:"config",fileName:"overlay.dts",format:"dts",members:[],
        entryFile:"config.dts",includeSearchPaths:[],overlayOrder:["overlay.dts"],diagnostics:[],
        impact:{parameterChanges:1,nodeAdditions:0,nodeRemovals:0,retainedBindings:0,sourceReplacements:1},
        platformBaseline:{versionId,name:"nanchang",version:3,previousVersionId:versionId,configFileId:"config-file",configFileVersionId:"immutable-config",
          overlayFileId:"entry",overlayFileVersionId:"new-entry-version"},
        includeResolutions:[
          {sourceName:"config.dts",entryFile:"config.dts",line:3,requestedPath:"pin.dtsi",targetSourceName:"pin.dtsi",origin:"platform",
            targetFileId:"shared-pin",targetFileVersionId:"fixed-pin-version",resourceId:"shared-package",versionId:"package-v3",resourceName:"nanchang",resourceVersion:3},
          {sourceName:"overlay.dts",entryFile:"overlay.dts",line:8,requestedPath:"pin.dtsi",targetSourceName:"pin.dtsi",origin:"project",targetFileId:"pins",targetFileVersionId:"project-pin-version"},
        ],
      }});
    }
    if (path.endsWith("/member-addition/apply")) {
      applyBodies.push(JSON.parse(String(init?.body)));
      return Response.json({item:{requestId:"request",fileId:"entry",fileVersionId:"new-entry-version",configRevisionId:"next"}});
    }
    throw new Error("Unexpected request " + path);
  }});
  const onApplied = vi.fn();
  render(<WorkbenchPlatformBaselineDialog projectId="CMM" configSetId="config" files={[]} currentVersionId={versionId}
    drafts={createProjectSourceDraftClient(api)} addition={createCanonicalMemberAdditionClient(api)} registry={createDtsPlatformVersionClient(api)}
    shared={createSharedDtsiClient(api)} onDismiss={vi.fn()} onProjectSources={vi.fn()} onApplied={onApplied} />);
  const preview = await screen.findByRole("button",{name:"预览平台关联"});
  await waitFor(() => expect(preview).toBeEnabled());
  fireEvent.click(preview);
  const expected = {fileId:"entry",role:"overlay",sortOrder:0,platformBaselineVersionId:versionId,projectSourceDraftDigest:draftDigest};
  fireEvent.click(await screen.findByText("实际引用来源（2）"));
  expect(previewBodies).toEqual([expected]);
  const base = screen.getByText("config.dts:3").closest("tr")!;
  expect(within(base).getByText(/nanchang · v3/)).toBeVisible();
  expect(within(base).getByRole("link",{name:"查看固定资源版本"})).toHaveAttribute("href", "/parameter-admin/sources?resource=shared-package&version=package-v3");
  const product = screen.getByText("overlay.dts:8").closest("tr")!;
  expect(within(product).getByText(/本项目/)).toBeVisible();
  const confirm = screen.getByRole("button",{name:"确认项目源码修订"});
  expect(confirm).toBeDisabled();
  fireEvent.change(screen.getByLabelText("变更原因"),{target:{value:"更新产品 GPIO"}});
  fireEvent.click(confirm);
  await waitFor(() => expect(onApplied).toHaveBeenCalledTimes(1));
  expect(applyBodies).toEqual([{...expected,proofToken:token,reason:"更新产品 GPIO",clientMutationId:expect.any(String)}]);
});

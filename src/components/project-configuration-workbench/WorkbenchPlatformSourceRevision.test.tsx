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
  const first = {sourceName: "overlay.dts", line: 42, node: "/sensor", property: "sample_count",
    severity: "error", code: "definition-value-constraint", message: "sample_count 需要整数。", rawMessage: "Expected an integer."};
  const second = {...first, property: "sample_period", message: "sample_period 需要整数。"};
  const third = {sourceName: "overlay.dts", line: 42, node: "/sensor", property: "limits", message: "limits 的数组项数超过上限。"};
  const warning = {sourceName: "board.dtsi", line: 13, severity: "warning", code: "dtc-unit-address",
    message: "/bus/example@1: node has a unit name, but no reg or ranges property"};
  const standalone = {sourceName: "platform.dtsi", line: 30, message: "平台节点的来源已变化。"};
  const errors = [
    {diagnostics: [first, warning, second], switchConflicts: [
      {sourceName: first.sourceName, line: first.line, node: first.node, property: first.property, message: first.rawMessage}, third],
      issues: [{path: ["defines", "BOARD"], message: "构建宏无效。"}]},
    {switchConflicts: [standalone]},
  ];
  const api = createApiClient({baseUrl: "", fetchImpl: async input => {
    const path = String(input);
    if (path.includes("/dts-platform-versions?")) return Response.json({items: [{
      id: versionId, name: "Example platform", version: 3, pins: [], buildInputs: {includeSearchPaths: [], defines: {}}, createdAt: "today",
    }], total: 1});
    if (path.endsWith("/member-addition/preview")) return Response.json({
      error: {code: "VALIDATION_FAILED", message: "项目配置未通过校验。", details: errors.shift()},
    }, {status: 422});
    throw new Error("Unexpected request " + path);
  }});
  render(<WorkbenchPlatformBaselineDialog projectId="example-board" configSetId="config" files={[]} suggestedPlatformId={versionId}
    savedDraft={{digest: "a".repeat(64), baseRevisionId: null, hasChanges: true, requiredPrivatePaths: [],
      members: [{id: "entry", sourceName: "overlay.dts", role: "overlay", content: "/dts-v1/; /plugin/;"}]}}
    drafts={createProjectSourceDraftClient(api)} addition={createCanonicalMemberAdditionClient(api)} registry={createDtsPlatformVersionClient(api)}
    shared={createSharedDtsiClient(api)} onDismiss={vi.fn()} onProjectSources={vi.fn()} onApplied={vi.fn()} />);
  const preview = await screen.findByRole("button", {name: "预览平台关联"});
  await waitFor(() => expect(preview).toBeEnabled());
  fireEvent.click(preview);
  const list = within(await screen.findByRole("list", {name: "平台关联检查结果"}));
  expect(screen.getByText("阻断错误 4 项")).toBeVisible();
  expect(screen.getByText("告警 1 项")).toBeVisible();
  expect(screen.getByText(warning.message)).toBeVisible();
  expect(list.queryByText(warning.message)).not.toBeInTheDocument();
  expect(list.getAllByRole("listitem")).toHaveLength(4);
  expect(list.getAllByText("overlay.dts:42")).toHaveLength(3);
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
  expect(screen.getByText("阻断错误 1 项")).toBeVisible();
  expect(screen.getByText("告警 0 项")).toBeVisible();
  expect(screen.queryByText(warning.message)).not.toBeInTheDocument();
  expect(screen.getByText("platform.dtsi:30")).toBeVisible();
  expect(screen.queryByText(first.message)).not.toBeInTheDocument();
});

function repeatedWarnings(count: number, sourceName: string, code: string, check: string, detail: string, firstLine: number) {
  return Array.from({length: count}, (_, index) => {
    const line = firstLine + index;
    const message = `/bus/device@${index}: ${detail}`;
    return {severity: "warning" as const, code, sourceName, line, message,
      ...(index === count - 1 ? {rawMessage: `${sourceName}:${line}: Warning (${check}): ${message}`} : {})};
  });
}

it.each([0, 132])("previews and confirms a staged project revision with %i warnings", async (warningCount) => {
  const unitAddressDetail = "node has a unit name, but no reg or ranges property";
  const overlayWarnings = repeatedWarnings(123, "overlay.dts", "dtc-unit-address", "unit_address_vs_reg", unitAddressDetail, 10);
  const groups = [
    {label:"节点单元地址", warnings:overlayWarnings},
    {label:"节点单元地址", warnings:repeatedWarnings(2, "pin.dtsi", "dtc-unit-address", "unit_address_vs_reg", unitAddressDetail, 10)},
    {label:"reg 长度", warnings:repeatedWarnings(2, "overlay.dts", "dtc-reg-format", "reg_format", "reg property has invalid length", 140)},
    {label:"dtc-interrupts-property", warnings:repeatedWarnings(2, "overlay.dts", "dtc-interrupts-property", "interrupts_property", "Missing interrupt-parent", 150)},
  ];
  const rawMessage = "Warning (device_type_is_string): /bus/status:device_type: property is not a string";
  const singleWarning = {severity: "warning", code: "dtc-device-type-is-string", sourceName: "overlay.dts", line: 4,
    message: "device_type 需要字符串。", rawMessage};
  const genericWarnings = ["A diagnostic without a rule.", "A different diagnostic without a rule."].map((message, index) => ({
    severity:"warning", code:"toolchain", sourceName:"overlay.dts", line:5 + index, message,
  }));
  const diagnostics = warningCount ? [
    overlayWarnings[0], ...groups.slice(1).flatMap(group => group.warnings), singleWarning, ...genericWarnings, ...overlayWarnings.slice(1),
  ] : [];
  const versionId = "23333333-3333-4333-8333-333333333333";
  const draftDigest = "a".repeat(64), token = "c".repeat(64);
  const platform = {id: versionId, name:"Example platform",version:3,pins:[],buildInputs:{includeSearchPaths:[],defines:{}},createdAt:"today"};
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
        entryFile:"config.dts",includeSearchPaths:[],overlayOrder:["overlay.dts"],diagnostics,
        impact:{parameterChanges:1,nodeAdditions:0,nodeRemovals:0,retainedBindings:0,sourceReplacements:1},
        platformBaseline:{versionId,name:"Example platform",version:3,previousVersionId:versionId,configFileId:"config-file",configFileVersionId:"immutable-config",
          overlayFileId:"entry",overlayFileVersionId:"new-entry-version"},
        includeResolutions:[
          {sourceName:"config.dts",entryFile:"config.dts",line:3,requestedPath:"pin.dtsi",targetSourceName:"pin.dtsi",origin:"platform",
            targetFileId:"shared-pin",targetFileVersionId:"fixed-pin-version",resourceId:"shared-package",versionId:"package-v3",resourceName:"Example pins",resourceVersion:3},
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
  render(<WorkbenchPlatformBaselineDialog projectId="example-board" configSetId="config" files={[]} currentVersionId={versionId}
    drafts={createProjectSourceDraftClient(api)} addition={createCanonicalMemberAdditionClient(api)} registry={createDtsPlatformVersionClient(api)}
    shared={createSharedDtsiClient(api)} onDismiss={vi.fn()} onProjectSources={vi.fn()} onApplied={onApplied} />);
  const preview = await screen.findByRole("button",{name:"预览平台关联"});
  await waitFor(() => expect(preview).toBeEnabled());
  fireEvent.click(preview);
  const expected = {fileId:"entry",role:"overlay",sortOrder:0,platformBaselineVersionId:versionId,projectSourceDraftDigest:draftDigest};
  expect(await screen.findByText("阻断错误 0 项")).toBeVisible();
  expect(screen.getByText(`告警 ${warningCount} 项`)).toBeVisible();
  expect(screen.queryByRole("list", {name:"平台关联检查结果"})).not.toBeInTheDocument();
  if (warningCount) {
    const warningList = screen.getByRole("list", {name:"平台关联告警"});
    const summaries = Array.from(warningList.querySelectorAll("summary")).filter(summary => summary.textContent !== "查看原始诊断");
    expect(summaries).toHaveLength(groups.length);
    for (const row of genericWarnings) expect(within(warningList).getByText(row.message)).toBeVisible();
    for (const {label, warnings} of groups) {
      const sourceName = warnings[0]!.sourceName;
      const summary = summaries.find(item => item.textContent?.includes(sourceName) && item.textContent.includes(label));
      expect(summary).toBeDefined();
      expect(summary).toHaveTextContent(`${warnings.length} 项`);
      const details = summary!.closest("details")!;
      expect(details.open).toBe(false);
      fireEvent.click(summary!);
      expect(details.open).toBe(true);
      const expanded = within(details);
      const locations = expanded.getAllByText(/^.+:\d+$/);
      expect(locations.map(location => location.textContent)).toEqual(warnings.map(row => `${sourceName}:${row.line}`));
      const messages = expanded.getAllByText(/^\/bus\/device@/);
      expect(messages.map(message => message.textContent)).toEqual(warnings.map(row => row.message));
      expect(messages[0]).toBeVisible();
      expect(messages.at(-1)).toBeVisible();
      fireEvent.click(expanded.getByText("查看原始诊断"));
      expect(expanded.getByText(warnings.at(-1)!.rawMessage!)).toBeVisible();
    }
    const single = screen.getByText(singleWarning.message);
    expect(single).toBeVisible();
    expect(screen.getByText("overlay.dts:4")).toBeVisible();
    fireEvent.click(within(single.closest("li")!).getByText("查看原始诊断"));
    expect(screen.getByText(rawMessage)).toBeVisible();
  }
  fireEvent.click(screen.getByText("实际引用来源（2）"));
  expect(previewBodies).toEqual([expected]);
  const base = screen.getByText("config.dts:3").closest("tr")!;
  expect(within(base).getByText(/Example pins · v3/)).toBeVisible();
  expect(within(base).getByRole("link",{name:"查看固定资源版本"})).toHaveAttribute("href", "/parameter-admin/sources?resource=shared-package&version=package-v3");
  const product = screen.getByText("overlay.dts:8").closest("tr")!;
  expect(within(product).getByText(/本项目/)).toBeVisible();
  const confirm = screen.getByRole("button",{name:"确认项目源码修订"});
  expect(confirm).toBeDisabled();
  fireEvent.change(screen.getByLabelText("变更原因"), {target:{value:"   "}});
  expect(confirm).toBeDisabled();
  fireEvent.change(screen.getByLabelText("变更原因"),{target:{value:"更新示例板采样配置"}});
  fireEvent.click(confirm);
  await waitFor(() => expect(onApplied).toHaveBeenCalledTimes(1));
  expect(applyBodies).toEqual([{...expected,proofToken:token,reason:"更新示例板采样配置",clientMutationId:expect.any(String)}]);
});

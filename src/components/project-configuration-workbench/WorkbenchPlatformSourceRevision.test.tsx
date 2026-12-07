import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { createApiClient } from "@/infrastructure/http/apiClient";
import { createCanonicalMemberAdditionClient } from "@/infrastructure/http/canonicalMemberAdditionClient";
import { createDtsPlatformVersionClient } from "@/infrastructure/http/dtsPlatformVersionClient";
import { createProjectSourceDraftClient } from "@/infrastructure/http/projectSourceDraftClient";
import { createSharedDtsiClient } from "@/infrastructure/http/sharedDtsiClient";
import { WorkbenchPlatformBaselineDialog } from "./WorkbenchPlatformBaselineDialog";

afterEach(cleanup);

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

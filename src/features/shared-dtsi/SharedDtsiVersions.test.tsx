import { useState } from "react";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { createApiClient } from "@/infrastructure/http/apiClient";
import { SharedDtsiPage } from "./SharedDtsiPage";
import { SharedDtsiComparison, SharedDtsiComparisonContent } from "./SharedDtsiComparison";
import { createSharedDtsiClient } from "@/infrastructure/http/sharedDtsiClient";

const resourceId="33333333-3333-4333-8333-333333333333";
const versions=[1,2,3].map(version=>({id:`${version}1111111-1111-4111-8111-111111111111`,resourceId,version,name:"Shared source",changeDescription:`Change ${version}`,
  createdAt:"2026-10-25T00:00:00Z",createdByUserId:"author",createdByName:"Source author",digest:`sha256:${version}`}));
const memberId="22222222-2222-4222-8222-222222222222";
const comparison={before:versions[0],after:versions[2],buildInputs:{before:{includeSearchPaths:[],defines:{ROOT_FLAG:"1"}},after:{includeSearchPaths:[],defines:{ROOT_FLAG:"2"}}},dependencies:{before:[],after:[]},sources:[{resourceId,resourceName:"Shared source",memberId,
  before:{sourceName:"lib/node.dtsi",content:'/ { a { value = <1>; }; };'},after:{sourceName:"lib/node.dtsi",content:'/ { a { value = <3>; }; };'}}],
  semantic:{scope:"ordered-fragment-declarations" as const,before:"a { value = <1>; };",after:"a { /delete-property/ value; value = <3>; };",externalReferences:[]}};

describe("immutable version comparison and authorized usage",()=>{
  it("reveals the deep-linked historical member on its page without allowing changes", async () => {
    const members = Array.from({ length: 51 }, (_, i) => ({
      id: `22222222-2222-4222-8222-${String(i).padStart(12, "0")}`,
      sourceName: `lib/file-${i}.dtsi`, content: "/ {};", checksum: "fixed", sizeBytes: 5
    }));
    const manifest = { schemaVersion: "shared-dtsi/v1", externalReferences: [],
      members: members.map(({ id, sourceName, checksum, sizeBytes }) => ({ id, sourceName, checksum, sizeBytes, role: "include" })) };
    const historic = versions[0]!;
    const api = createApiClient({ baseUrl: "", fetchImpl: async url => new Response(JSON.stringify({
      item: String(url).includes("/detail")
        ? { resourceId, name: historic.name, updatedAt: versions[2]!.createdAt, currentVersion: versions[2], draftRevision: null }
        : { ...historic, members, manifest }
    })) });
    render(<SharedDtsiPage apiClient={api} canWrite={false} currentUserId="user"
      search={`?resource=${resourceId}&version=${historic.id}&member=${members[50]!.id}`} onNavigate={vi.fn()} />);
    const selected = await screen.findByRole("button", { name: "lib/file-50.dtsi" });
    expect(selected).toHaveAttribute("aria-current", "true");
    expect(screen.getByText("2 / 2")).toBeVisible();
    expect(screen.queryByRole("button", { name: "lib/file-0.dtsi" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "保存草稿" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "引用到项目" })).not.toBeInTheDocument();
  });

  it("keeps the historical version when starting a project reference",async()=>{
    const navigate=vi.fn(),historic=versions[0]!;
    const api=createApiClient({baseUrl:"",fetchImpl:async(url:string|URL|Request)=>new Response(JSON.stringify(String(url).includes("/detail")
      ?{item:{resourceId,name:"Shared source",updatedAt:versions[2]!.createdAt,currentVersion:versions[2],draftRevision:1}}
      :{item:{...historic,members:[{id:memberId,sourceName:"lib/node.dtsi",content:"/ {};",checksum:"fixed",sizeBytes:5}],manifest:{schemaVersion:"shared-dtsi/v1",members:[{id:memberId,sourceName:"lib/node.dtsi",checksum:"fixed",sizeBytes:5,role:"include"}],externalReferences:[]}}}))});
    render(<SharedDtsiPage apiClient={api} canWrite currentUserId="user" search={`?resource=${resourceId}&version=${historic.id}`} onNavigate={navigate}/>);
    await userEvent.setup().click(await screen.findByRole("button",{name:"引用到项目"}));
    const params=new URL(navigate.mock.calls[0]![0],"http://localhost").searchParams;
    expect(params.get("referenceVersion")).toBe(historic.id);expect(params.get("referenceResource")).toBe(resourceId);
    expect(params.get("referenceReturn")).toContain(`version=${historic.id}`);
  });
  it("shows a single changed file directly and lets users choose between multiple files",async()=>{
    const user=userEvent.setup();
    const view=render(<SharedDtsiComparisonContent result={comparison} resourceId={resourceId} beforeLabel="v1" afterLabel="v3" />);
    expect(screen.getByText("lib/node.dtsi")).toBeVisible();
    expect(screen.queryByRole("combobox",{name:"比较文件"})).not.toBeInTheDocument();
    expect(screen.getByRole("region",{name:"共享原始源码修改片段"})).toHaveTextContent("value = <3>");
    const second={resourceId,resourceName:"Shared source",memberId:"66666666-6666-4666-8666-666666666666",before:null,
      after:{sourceName:"lib/extra.dtsi",content:"/ { added {}; };\n"}};
    view.rerender(<SharedDtsiComparisonContent result={{...comparison,sources:[...comparison.sources,second]}} resourceId={resourceId} beforeLabel="v1" afterLabel="v3" />);
    await user.click(screen.getByRole("combobox",{name:"比较文件"}));
    await user.click(screen.getByRole("option",{name:"新增 lib/extra.dtsi"}));
    expect(screen.getByRole("region",{name:"共享原始源码修改片段"})).toHaveTextContent("added");
    expect(screen.getByText("源码差异")).toBeVisible();
    screen.getByRole("radio",{name:"原始源码"}).focus();
    await user.keyboard("{ArrowRight>}");
    await waitFor(()=>expect(screen.getByRole("radio",{name:"语义声明"})).toBeChecked());
    await user.keyboard("{/ArrowRight}{ArrowLeft>}");
    await waitFor(()=>expect(screen.getByRole("radio",{name:"原始源码"})).toBeChecked());
    await user.keyboard("{/ArrowLeft}");
    expect(screen.getByRole("region",{name:"共享原始源码修改片段"})).toHaveTextContent("added");
  });
  it("does not invent a file change when both source snapshots are missing",()=>{
    render(<SharedDtsiComparisonContent result={{...comparison,sources:[{...comparison.sources[0]!,before:null,after:null}]}} resourceId={resourceId} beforeLabel="v1" afterLabel="v3" />);
    expect(screen.getByRole("alert")).toHaveTextContent("文件信息不完整，无法显示差异。");
    expect(screen.queryByText("新增空文件。")).not.toBeInTheDocument();
  });
  it("only adds references from the earlier version when the preview already lists current references",async()=>{
    const user=userEvent.setup();
    const result={...comparison,semantic:{...comparison.semantic,externalReferences:["&current","&previous"]}};
    const view=render(<SharedDtsiComparisonContent result={result} resourceId={resourceId} beforeLabel="v1" afterLabel="待发布版本" currentExternalReferences={["&current"]} />);
    await user.click(screen.getByRole("radio",{name:"语义声明"}));
    expect(screen.getByText("仅旧版本中的引用：&previous")).toBeVisible();
    expect(screen.queryByText(/项目需提供的外部引用：/)).not.toBeInTheDocument();
    view.rerender(<SharedDtsiComparisonContent result={result} resourceId={resourceId} beforeLabel="v1" afterLabel="待发布版本" currentExternalReferences={["&current","&previous"]} />);
    expect(screen.queryByText(/仅旧版本中的引用/)).not.toBeInTheDocument();
    view.rerender(<SharedDtsiComparisonContent result={result} resourceId={resourceId} beforeLabel="v1" afterLabel="v3" />);
    expect(screen.getByText("两个版本涉及的外部引用：&current、&previous")).toBeVisible();
  });
  it("shows setting and dependency changes only when a previous version exists",()=>{
    const pin={resourceId:"77777777-7777-4777-8777-777777777777",versionId:"88888888-8888-4888-8888-888888888888",name:"Common",version:1,digest:"sha256:fixed",mountPath:""};
    const result={...comparison,dependencies:{before:[],after:[pin]}};
    const view=render(<SharedDtsiComparisonContent result={result} resourceId={resourceId} beforeLabel="首次发布" afterLabel="待发布版本" initialPublication />);
    expect(screen.queryByText("构建设置变化")).not.toBeInTheDocument();
    expect(screen.queryByText("固定依赖变化")).not.toBeInTheDocument();
    view.rerender(<SharedDtsiComparisonContent result={result} resourceId={resourceId} beforeLabel="v1" afterLabel="待发布版本" />);
    expect(screen.getByText("构建设置变化")).toBeVisible();
    expect(screen.getByText("固定依赖变化")).toBeVisible();
  });
  it("explains macro-only changes while keeping identical original files separate from semantic values",async()=>{
    const user=userEvent.setup();
    const api=createApiClient({baseUrl:"",fetchImpl:async()=>new Response(JSON.stringify({item:{...comparison,sources:[],
      semantic:{...comparison.semantic,before:"/ { context { flag = <1>; }; };",after:"/ { context { flag = <2>; }; };"}}}))});
    render(<SharedDtsiComparison client={createSharedDtsiClient(api)} resourceId={resourceId} before={versions[0]!.id} after={versions[2]!.id} />);
    await screen.findByText("原始源码没有变化");
    expect(screen.getByText("v1 → v3")).toBeVisible();
    await user.click(screen.getByText("构建设置变化"));expect(screen.getByText("ROOT_FLAG=1")).toBeVisible();expect(screen.getByText("ROOT_FLAG=2")).toBeVisible();
    await user.click(screen.getByRole("radio",{name:"语义声明"}));
    expect(screen.getByRole("region",{name:"有序语义声明修改片段"})).toHaveTextContent("flag = <1>");
    expect(screen.getByRole("region",{name:"有序语义声明修改片段"})).toHaveTextContent("flag = <2>");
    expect(screen.getByText(/项目最终效果与兼容性尚未评估/)).toBeVisible();
  });
  it("compares two explicitly chosen versions, retries failure and follows precise authorized configuration and old pins",async()=>{
    const user=userEvent.setup(),navigate=vi.fn();let failed=true;
    const fetchImpl=vi.fn(async(url:string|URL|Request)=>{
      const path=new URL(String(url),"http://localhost").pathname;
      if(path.endsWith("/detail"))return new Response(JSON.stringify({item:{resourceId,name:"Shared source",updatedAt:versions[2]!.createdAt,currentVersion:versions[2],draftRevision:null}}));
      if(path.endsWith("/versions"))return new Response(JSON.stringify({items:[...versions].reverse(),total:3}));
      if(path.endsWith("/comparison"))return failed?(failed=false,new Response(JSON.stringify({error:{code:"INTERNAL_ERROR",message:"Comparison temporarily unavailable"}}),{status:500})):new Response(JSON.stringify({item:comparison}));
      if(path.endsWith("/usages"))return new Response(JSON.stringify({items:[{projectId:"visible/project",projectName:"Visible project",configSetId:"exact-config",configSetName:"Pinned config",versionId:versions[0]!.id,version:1,direct:false,upgradeAvailable:true,evaluation:"not-evaluated"}],total:1,visibility:"authorized-projects"}));
      return new Response(JSON.stringify({item:{...versions[0],members:[{id:memberId,sourceName:"lib/node.dtsi",content:"/ {};",checksum:"sha256:source",sizeBytes:5}],manifest:{schemaVersion:"shared-dtsi/v1",members:[{id:memberId,sourceName:"lib/node.dtsi",checksum:"sha256:source",sizeBytes:5,role:"include"}],externalReferences:[]}}}));
    });
    const api=createApiClient({baseUrl:"",fetchImpl});
    function Harness(){const[search,setSearch]=useState(`?resource=${resourceId}&tab=versions&member=${memberId}&line=8`);return <SharedDtsiPage apiClient={api} organizationId="org" canWrite={false} search={search}
      onNavigate={path=>{navigate(path);if(path.startsWith("/parameter-admin/sources"))setSearch(new URL(path,"http://localhost").search);}} />;}
    render(<Harness/>);
    await screen.findByRole("checkbox",{name:"选择版本 v1"});
    expect(screen.getAllByText("Source author")).toHaveLength(3);
    expect(screen.getByRole("button",{name:"比较所选版本"})).toBeDisabled();
    await user.click(screen.getByRole("checkbox",{name:"选择版本 v3"}));await user.click(screen.getByRole("checkbox",{name:"选择版本 v1"}));
    expect(screen.getByRole("checkbox",{name:"选择版本 v2"})).toBeDisabled();
    expect(screen.getAllByText("v1 → v3")).toHaveLength(1);
    await user.click(screen.getByRole("button",{name:"比较所选版本"}));
    await screen.findByText("无法比较所选版本。");
    expect(screen.getAllByText("v1 → v3")).toHaveLength(1);
    await user.click(screen.getByRole("button",{name:"重试"}));
    await screen.findByRole("region",{name:"共享原始源码修改片段"});
    expect(screen.getAllByText("v1 → v3")).toHaveLength(1);
    expect(screen.getByRole("radiogroup",{name:"版本差异类型"})).toHaveClass("view-switch--toggle-outline");
    await user.click(screen.getByText("构建设置变化"));expect(screen.getByText("ROOT_FLAG=1")).toBeVisible();expect(screen.getByText("ROOT_FLAG=2")).toBeVisible();
    expect(fetchImpl.mock.calls.filter(([url])=>String(url).includes("/comparison")).every(([url])=>String(url).includes(`before=${versions[0]!.id}&after=${versions[2]!.id}`))).toBe(true);
    await user.click(screen.getByRole("radio",{name:"语义声明"}));
    expect(screen.getByRole("region",{name:"有序语义声明修改片段"})).toHaveTextContent("/delete-property/ value;");
    screen.getByRole("button",{name:"返回版本记录"}).focus();
    await user.keyboard("{Enter}");
    expect(screen.getByRole("button",{name:"比较所选版本"})).toHaveFocus();
    expect(screen.getByRole("checkbox",{name:"选择版本 v1"})).toBeChecked();
    expect(screen.getByRole("checkbox",{name:"选择版本 v3"})).toBeChecked();
    expect(screen.getAllByText("v1 → v3")).toHaveLength(1);
    await user.click(screen.getByRole("tab",{name:"使用情况"}));
    const config=await screen.findByRole("link",{name:"Visible project / Pinned config"});
    expect(config).toHaveAttribute("href","/parameter-admin/projects/visible%2Fproject/configuration?organization=org&configSet=exact-config&tab=effective");
    expect(screen.getByText("有新版本 · 未评估")).toBeVisible();expect(screen.getByText("传递依赖")).toBeVisible();
    expect(screen.getByText(/仅显示当前有权访问/)).toHaveTextContent("1 个授权使用");
    await user.click(config);expect(navigate).toHaveBeenLastCalledWith(config.getAttribute("href"));
    await user.click(screen.getByRole("button",{name:"v1"}));
    await screen.findByText("v1 · 历史版本，只读");
    const target=new URL(navigate.mock.calls.at(-1)![0],"http://localhost");
    expect(target.searchParams.get("version")).toBe(versions[0]!.id);expect(target.searchParams.has("line")).toBe(false);expect(target.searchParams.has("member")).toBe(false);
    expect(screen.queryByRole("button",{name:"创建新版本"})).not.toBeInTheDocument();
  });

  it("drops a comparison completing after the resource context changes",async()=>{
    let finish!:(value:Response)=>void;const user=userEvent.setup();
    const api=createApiClient({baseUrl:"",fetchImpl:async(url)=>{
      const path=new URL(String(url),"http://localhost").pathname;
      if(path.endsWith("/detail"))return new Response(JSON.stringify({item:{resourceId,name:"Shared source",updatedAt:versions[2]!.createdAt,currentVersion:versions[2],draftRevision:null}}));
      if(path.endsWith("/comparison"))return new Promise<Response>(resolve=>{finish=resolve;});
      if(path.endsWith("/usages"))return new Response(JSON.stringify({items:[],total:0,visibility:"authorized-projects"}));
      return new Response(JSON.stringify({items:versions,total:3}));
    }});
    function Harness(){const[search,setSearch]=useState(`?resource=${resourceId}&tab=versions`);return <SharedDtsiPage apiClient={api} canWrite={false} search={search} onNavigate={path=>setSearch(new URL(path,"http://localhost").search)} />;}
    render(<Harness/>);await user.click(await screen.findByRole("checkbox",{name:"选择版本 v1"}));await user.click(screen.getByRole("checkbox",{name:"选择版本 v3"}));
    await user.click(screen.getByRole("button",{name:"比较所选版本"}));await screen.findByLabelText("正在比较所选版本");
    expect(screen.getAllByText("v1 → v3")).toHaveLength(1);
    await user.click(screen.getByRole("tab",{name:"使用情况"}));await screen.findByText("没有可显示的项目使用");
    await act(async()=>{finish(new Response(JSON.stringify({item:comparison})));});
    expect(screen.queryByRole("region",{name:"共享原始源码修改片段"})).not.toBeInTheDocument();
  });
});

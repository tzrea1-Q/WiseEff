import { createHash } from "node:crypto";
import { ApiError } from "../../shared/http/errors";
import { lexDts, offsetToLineColumn, parseDts, parseDtsValue, type DtsNodeCst } from "../dts";
import { DtsParseError } from "../dts/parser";
import { expandDtsIncludes, resolveIncludeTarget } from "../dts/configSetResolver";
import { dtsReferencePath } from "../../../src/domain/dts/reference";
import { parseCanonicalCompatibleSelector } from "../parameter-catalog-contract";
import type { SharedDtsiDraft, SharedDtsiManifest } from "../contracts/dtoSchemas/sharedDtsi";
import { DtsPreprocessingError, inspectDtsCppIncludes, prepareDtsSources, requiresDtsPreprocessing } from "../dts/cppSources";

export async function sharedDtsiPublicationSource(draft: SharedDtsiDraft) {
  if (!draft.changeDescription.trim()) throw new ApiError("VALIDATION_FAILED","请填写变更说明后再预览发布。");
  const byName = new Map(draft.members.map(member=>[member.sourceName,member]));
  const files = new Map(draft.members.map(member=>[member.sourceName,{content:member.content,fileVersionId:member.id}]));
  const includeSearchPaths = draft.buildInputs?.includeSearchPaths ?? [], defines = draft.buildInputs?.defines ?? {};
  const reject=(sourceName:string,offset:number|undefined,message:string,code?:string):never=>{
    const member=byName.get(sourceName);
    if (!member || offset === undefined || !Number.isInteger(offset) || offset < 0 || offset > member.content.length)
      throw new ApiError("VALIDATION_FAILED",message,code?{reason:code}:{});
    const location=offsetToLineColumn(member.content,offset);
    const prefix=[`${sourceName}：`,`${sourceName}:`].find(value=>message.startsWith(value));
    const detail=prefix?message.slice(prefix.length).replace(/^\d+(?::\d+)?[：:]\s*/u,"").trimStart():message;
    throw new ApiError("VALIDATION_FAILED",`${sourceName}:${location.line}:${location.column}：${detail}`,
      {diagnostics:[{sourceName,...location,message:detail,...(code ? { code } : {})}]});
  };
  const graph: SharedDtsiManifest["includeGraph"] = [], included = new Set<string>();
  const cpp = requiresDtsPreprocessing(files, defines);
  if (cpp) {
    try {
      graph.push(...inspectDtsCppIncludes({ entryFile: draft.members.find(member => /\.dtsi?$/u.test(member.sourceName))!.sourceName,
        files, includeSearchPaths, defines, overlayOrder: [] }));
      for (const edge of graph) included.add(edge.target);
    } catch (error) {
      if (error instanceof DtsPreprocessingError) reject(error.fileName, error.hasSourceOffset ? error.offset : undefined, error.message, error.code);
      throw error;
    }
  }
  for (const member of draft.members.filter(value=>/\.dtsi?$/u.test(value.sourceName))) {
    if (cpp) continue;
    let tokens;
    try { tokens=lexDts(member.content); }
    catch (error) { const message=error instanceof Error?error.message:"设备树语法无效。";const offset=/offset (\d+)$/u.exec(message)?.[1];reject(member.sourceName,offset === undefined ? undefined : Number(offset),message); }
    for (let i=0;i<tokens!.length;i++) {
      const token=tokens![i]!,next=tokens![i+1];
      const directive=token.value==="#" && next?.kind==="ident"?`#${next.value}`:token.value;
      if (token.kind==="ident" && /^#(?:include|include_next|define|undef|if|ifdef|ifndef|elif|else|endif|pragma|line|error|warning|embed)$/u.test(directive))
        reject(member.sourceName,token.span.start,"此源码需要尚未接入的 C 预处理，不能直接发布。");
      if (token.kind!=="directive") continue;
      if (token.value==="/include/") {
        if (next?.kind!=="string") reject(member.sourceName,token.span.start,"include 需要双引号中的相对路径。");
        const requested=next!.value.slice(1,-1), target=resolveIncludeTarget(member.sourceName,requested,includeSearchPaths,files);
        if (!target.ok) reject(member.sourceName,token.span.start,target.code==="path-escape"?`依赖路径 ${requested} 逃逸资源目录。`:`缺少依赖文件 ${requested}。`);
        if (!target.ok) continue;
        if (!/\.dtsi?$/u.test(target.fileName)) reject(member.sourceName,token.span.start,`头文件 ${target.fileName} 需要 C 预处理，不能作为普通 DTSI 解析。`);
        graph.push({sourceName:member.sourceName,target:target.fileName,...offsetToLineColumn(member.content,token.span.start)});
        included.add(target.fileName);
      } else if (!["/dts-v1/","/delete-node/","/delete-property/","/bits/","/omit-if-no-ref/"].includes(token.value))
        reject(member.sourceName,token.span.start,`当前共享发布不支持 ${token.value} 指令。`);
    }
  }
  const depths=new Map<string,number>();
  const visitGraph=(sourceName:string,stack:string[]):number=>{
    const known=depths.get(sourceName);if(known!==undefined)return known;
    let depth=1;
    for (const edge of graph.filter(value=>value.sourceName===sourceName)) {
      const cycle=stack.includes(edge.target);
      const childDepth=cycle?0:visitGraph(edge.target,[...stack,edge.target]);
      if (cycle || childDepth>=16) {
        const lines=byName.get(sourceName)!.content.split("\n");
        const offset=lines.slice(0,edge.line-1).reduce((total,line)=>total+line.length+1,0)+edge.column-1;
        reject(sourceName,offset,cycle?`include 循环：${[...stack,edge.target].join(" → ")}。`:"include 嵌套超过 16 层。");
      }
      depth=Math.max(depth,childDepth+1);
    }
    depths.set(sourceName,depth);return depth;
  };
  for (const member of draft.members) visitGraph(member.sourceName,[member.sourceName]);
  const labelPaths = new Map<string, string | null>();
  const ambiguousLabels = new Set<string>();
  const references=new Set<string>(),paths=new Set<string>();
  const roots=draft.members.filter(member=>/\.dtsi?$/u.test(member.sourceName) && !included.has(member.sourceName));
  let preprocessing: Awaited<ReturnType<typeof prepareDtsSources>>;
  try { preprocessing = cpp ? await prepareDtsSources({ entryFile: roots[0]!.sourceName, overlayOrder: roots.slice(1).map(member => member.sourceName), files, includeSearchPaths, defines }) : null; }
  catch (error) {
    if (error instanceof DtsPreprocessingError) {
      if (error.code === "preprocess-busy") throw new ApiError("CONFLICT", error.message, { reason: error.code });
      reject(error.fileName, error.hasSourceOffset ? error.offset : undefined, error.message, error.code);
    }
    throw error;
  }
  let declarations=0,expandedBytes=0;
  const compatibleSelectors=new Set<string>();
  const hasSharedIncludes = graph.length > included.size;
  for (const root of roots) {
    const bindingsByFile = new Map<string, Map<string, { path: string | null; block: number }>>();
    const labelledOrigins = new Set<string>();
    let expanded:{text:string;diagnostics:ReturnType<typeof expandDtsIncludes>["diagnostics"];originAt:(offset:number)=>{fileName:string;offset:number}|undefined};
    try {
      const prepared = preprocessing?.documents.get(root.sourceName);
      expanded = prepared ? { text: prepared.text, diagnostics: [], originAt: (offset: number) => {
        const origin = prepared.originForSpan({ start: offset, end: offset });
        return origin ? { fileName: origin.sourceName, offset: origin.start } : undefined;
      } } : expandDtsIncludes({entryFile:root.sourceName,files,includeSearchPaths});
    }
    catch {return reject(root.sourceName,undefined,"include 展开源码超过 32 MiB 安全上限。");}
    const fail=(offset:number|undefined,message:string):never=>{const origin=offset !== undefined && expanded.text.length ? expanded.originAt(offset) : undefined;return reject(origin?.fileName ?? root.sourceName,origin?.offset,message);};
    expandedBytes+=Buffer.byteLength(expanded.text);
    if (expandedBytes>32*1024*1024) fail(undefined,"include 展开源码超过 32 MiB。");
    try {
      const tokens=lexDts(expanded.text);
      for (const token of tokens.entries()) {
        const [index,value]=token;
        if(value.kind==="path-ref")references.add(`&${value.value}`);
        if (value.kind==="amp") {
          const next=tokens[index+1];
          if (next?.kind==="ident") references.add(next.value);
        }
      }
      const document=parseDts(expanded.text);
      const visit=(node:DtsNodeCst,parentPath:string|null="")=>{
        const path=node.refTarget?dtsReferencePath(node.refTarget):node.isOverlayRoot?"/":parentPath===null?null
          :`${parentPath==="/"?"":parentPath}/${node.name}${node.unitAddress!==undefined?`@${node.unitAddress}`:""}`;
        if(path!==null && !node.refTarget)paths.add(path);
        if (node.labels.length) {
          const origin = expanded.originAt(node.span.start);
          if (hasSharedIncludes && origin) {
            const key = JSON.stringify([origin.fileName, origin.offset]);
            if (labelledOrigins.has(key))
              reject(origin.fileName, origin.offset, `节点标签 ${node.labels[0]} 所在声明在同一入口被重复包含。`);
            labelledOrigins.add(key);
          }
          const sourceName = origin?.fileName ?? root.sourceName;
          let bindings = bindingsByFile.get(sourceName);
          if (!bindings) {
            bindings = new Map();
            bindingsByFile.set(sourceName, bindings);
          }
          for (const label of node.labels) {
            const previous = bindings.get(label);
            if (previous) {
              if (path !== null && previous.path !== null && previous.path !== path)
                fail(node.span.start, `节点标签 ${label} 重复，分别指向 ${previous.path} 和 ${path}。`);
              // Separate top-level blocks can reopen a known path. Siblings in one block cannot.
              if (path === null || previous.path === null || previous.block === declarations)
                fail(node.span.start, `节点标签 ${label} 重复。`);
            }
            bindings.set(label, { path, block: declarations });
            // A shared resource can contain alternatives for the same board-level label.
            if (labelPaths.has(label) && (path === null || labelPaths.get(label) !== path)) ambiguousLabels.add(label);
            labelPaths.set(label, path);
          }
        }
        for (const child of node.children) {
          if (child.kind==="node")visit(child,path);
          else if(child.kind==="property") {
            try {
              const parsed=parseDtsValue(child.name,child.rawText).value;
              if(child.name==="compatible" && parsed.kind==="strings")for(const value of parsed.values)
                if(parseCanonicalCompatibleSelector(value).ok)compatibleSelectors.add(value);
            }
            catch {fail(child.span.start,`属性 ${child.name} 的值需要补充依赖或使用当前支持的 DTS 值语法。`);}
          }
        }
      };
      for (const node of document.topLevel) {
        declarations++;
        visit(node);
      }
    } catch(error) {
      if(error instanceof ApiError)throw error;
      if(error instanceof DtsParseError)fail(error.offset,error.diagnostic);
      const message=error instanceof Error?error.message:"设备树语法无效。";
      const offset=/offset (\d+)$/u.exec(message)?.[1];
      fail(offset === undefined ? undefined : Number(offset),message);
    }
  }
  if(!declarations)reject(roots[0]?.sourceName??draft.members[0]!.sourceName,undefined,"源码中没有可发布的设备树声明。");
  const members=draft.members.map(member=>({...member,checksum:`sha256:${createHash("sha256").update(member.content).digest("hex")}`,sizeBytes:Buffer.byteLength(member.content)}));
  const manifest:SharedDtsiManifest={schemaVersion:"shared-dtsi/v1",...(draft.sourceEvidence ? {sourceEvidence:draft.sourceEvidence}:{}),members:members.map(({content:_,...member})=>({...member,role:/\.dtsi?$/u.test(member.sourceName)?"include":"header"})),
    compatibleSelectors:[...compatibleSelectors].sort(),includeGraph:graph,buildInputs:{includeSearchPaths, ...(preprocessing?.receipt.defines ? { defines: preprocessing.receipt.defines } : {}), ...(preprocessing ? { preprocessing: preprocessing.receipt } : {})},externalReferences:[...references].filter(reference=>reference.startsWith("&{")
      ?!paths.has(dtsReferencePath(reference.slice(1))!):!labelPaths.has(reference)).sort()};
  return {members,manifest,preprocessing,ambiguousLabels,digest:`sha256:${createHash("sha256").update(JSON.stringify({name:draft.name,manifest,changeDescription:draft.changeDescription})).digest("hex")}`};
}

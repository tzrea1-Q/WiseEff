import { createHash } from "node:crypto";
import { ApiError } from "../../shared/http/errors";
import { lexDts, parseDtsValue, type DtsNodeCst } from "../dts";
import { parseDtsForDiagnostics } from "../dts/parser";
import { expandDtsIncludes, resolveIncludeTarget, SourceProofLimit } from "../dts/configSetResolver";
import { dtsReferencePath } from "../../../src/domain/dts/reference";
import { dtsSourceCapacity } from "../../../src/domain/dts/sourceCapacity";
import { DtsIncbinError } from "../../../src/domain/dts/incbin";
import { catalogCompatibleSelectors } from "../parameter-catalog-contract";
import type { SharedDtsiDraft, SharedDtsiManifest, SharedDtsiPlatformInclude } from "../contracts/dtoSchemas/sharedDtsi";
import { DtsPreprocessingError, inspectDtsCppIncludes, prepareDtsSources, requiresDtsPreprocessing, type PreparedDtsDocument } from "../dts/cppSources";
import { SharedDtsiDiagnostics } from "./diagnostics";
import { trackPlatformIncludes } from "./platformIncludes";

export async function sharedDtsiPublicationSource(draft: SharedDtsiDraft, ownership?: {
  ownedMemberIds: ReadonlySet<string>; inherited: SharedDtsiPlatformInclude[];
}) {
  const files = new Map(draft.members.map(member=>[member.sourceName,{content:member.content,fileVersionId:member.id}]));
  const diagnostics = new SharedDtsiDiagnostics(files);
  const declarationsByPlatform = trackPlatformIncludes(draft, diagnostics,
    ownership?.ownedMemberIds ?? new Set(draft.members.map(member => member.id)), ownership?.inherited ?? []);
  if (!draft.changeDescription.trim()) diagnostics.add(undefined, undefined, "请填写变更说明后再预览发布。");
  const includeSearchPaths = draft.buildInputs?.includeSearchPaths ?? [], defines = draft.buildInputs?.defines ?? {};
  const reportCpp = (error: DtsPreprocessingError) => {
    if (error.code === "preprocess-busy") throw new ApiError("CONFLICT", error.message, {reason:error.code});
    const named = error.hasSourceOffset || error.message.startsWith(`${error.fileName}：`) || error.message.startsWith(`${error.fileName}:`);
    diagnostics.add(named ? error.fileName : undefined, error.hasSourceOffset ? error.offset : undefined, error.message, error.code);
  };
  const reportLex = (name: string, offset: number, message: string) =>
    diagnostics.add(name, offset, message.replace(/ at offset \d+$/u, ""));
  const graph: SharedDtsiManifest["includeGraph"] = [], included = new Set<string>();
  const membersToParse = draft.members.filter(member => /\.dtsi?$/u.test(member.sourceName));
  const cpp = requiresDtsPreprocessing(files, defines);
  let validCppGraph = true;
  const invalidCppMembers = new Set<string>();
  let globalCppError = false;
  if (cpp && membersToParse.length) {
    const preflightError = (error: DtsPreprocessingError) => {
      if (error.unresolvedLiteral && declarationsByPlatform.missing(error.fileName, error.unresolvedLiteral, error.message, error.code)) return;
      validCppGraph = false;
      if (error.hasSourceOffset || error.message.startsWith(`${error.fileName}：`)) invalidCppMembers.add(error.fileName);
      else globalCppError = true;
      if (!error.unresolvedLiteral) reportCpp(error);
    };
    try {
      graph.push(...inspectDtsCppIncludes({ entryFile: membersToParse[0]!.sourceName,
        files, includeSearchPaths, defines, overlayOrder: [] }, preflightError));
      for (const edge of graph) included.add(edge.target);
    } catch (error) {
      if (!(error instanceof DtsPreprocessingError)) throw error;
      globalCppError = true;
      preflightError(error);
    }
  }
  for (const member of cpp ? [] : membersToParse) {
    const {sourceName} = member;
    const report = (offset: number, message: string) => diagnostics.add(sourceName, offset, message);
    const tokens = lexDts(member.content, (offset, message) => reportLex(sourceName, offset, message));
    for (let i=0;i<tokens.length;i++) {
      const token=tokens[i]!,next=tokens[i+1];
      const directive=token.value==="#" && next?.kind==="ident"?`#${next.value}`:token.value;
      if (token.kind==="ident" && next?.kind !== "semi" && next?.kind !== "eq" && /^#(?:include|include_next|define|undef|if|ifdef|ifndef|elif|else|endif|pragma|line|error|warning|embed)$/u.test(directive))
        report(token.span.start,"此源码需要 C 预处理，请将预处理指令置于独立行。");
      if (token.kind!=="directive") continue;
      if (token.value==="/include/") {
        if (next?.kind!=="string") { report(token.span.start,"include 需要双引号中的相对路径。"); continue; }
        const requested=next.value.slice(1,-1), target=resolveIncludeTarget(sourceName,requested,includeSearchPaths,files);
        if (!target.ok) {
          if (target.code === "path-escape") report(token.span.start, `依赖路径 ${requested} 逃逸资源目录。`);
          else declarationsByPlatform.missing(sourceName, { directive: "/include/", target: requested, quoted: true, offset: token.span.start }, `缺少依赖文件 ${requested}。`);
          continue;
        }
        if (!/\.dtsi?$/u.test(target.fileName)) {
          report(token.span.start,`头文件 ${target.fileName} 需要 C 预处理，不能作为普通 DTSI 解析。`);
          continue;
        }
        graph.push({sourceName,target:target.fileName,...diagnostics.location(sourceName,token.span.start)});
        included.add(target.fileName);
      } else if (!["/dts-v1/","/delete-node/","/delete-property/","/bits/","/omit-if-no-ref/","/incbin/"].includes(token.value))
        report(token.span.start,`当前共享发布不支持 ${token.value} 指令。`);
    }
  }
  const platformIncludes = declarationsByPlatform.finish();
  const incomplete = declarationsByPlatform.incompleteMembers;
  const edgesByFile = new Map<string, typeof graph>();
  const parents = new Map<string, string[]>();
  for (const edge of graph) {
    const edges = edgesByFile.get(edge.sourceName);
    if (edges) edges.push(edge);
    else edgesByFile.set(edge.sourceName, [edge]);
    if (incomplete.size) {
      const consumers = parents.get(edge.target);
      if (consumers) consumers.push(edge.sourceName);
      else parents.set(edge.target, [edge.sourceName]);
    }
  }
  // A provider can introduce syntax, macros or conditional branches. Defer the
  // whole translation unit instead of compiling a made-up empty header.
  for (const name of incomplete) for (const parent of parents.get(name) ?? []) incomplete.add(parent);
  const blockedExpansion = new Set<string>();
  const depths=new Map<string,number>();
  const visitGraph=(sourceName:string,stack:string[]):number=>{
    const known=depths.get(sourceName);if(known!==undefined)return known;
    let depth=1;
    for (const edge of edgesByFile.get(sourceName) ?? []) {
      const cycle=stack.includes(edge.target);
      const childDepth=cycle?0:visitGraph(edge.target,[...stack,edge.target]);
      if (cycle || childDepth>=16) {
        diagnostics.add(sourceName,diagnostics.offset(sourceName,edge.line,edge.column),
          cycle?`include 循环：${[...stack,edge.target].join(" → ")}。`:"include 嵌套超过 16 层。");
        blockedExpansion.add(sourceName);
      }
      if (blockedExpansion.has(edge.target)) blockedExpansion.add(sourceName);
      depth=Math.max(depth,childDepth+1);
    }
    depths.set(sourceName,depth);return depth;
  };
  if (!cpp) for (const member of membersToParse) visitGraph(member.sourceName,[member.sourceName]);
  const labelPaths = new Map<string, string | null>();
  const ambiguousLabels = new Set<string>();
  const references=new Set<string>(),paths=new Set<string>();
  const roots=membersToParse.filter(member=>!included.has(member.sourceName));
  const completeRoots = roots.filter(member => !incomplete.has(member.sourceName));
  const skippedEntries = roots.filter(member => incomplete.has(member.sourceName)).map(member => member.sourceName).sort();
  const preparedDocuments = new Map<string,PreparedDtsDocument>();
  let preprocessing: Awaited<ReturnType<typeof prepareDtsSources>> = null;
  // A failed preflight must never result in a receipt. Independent CPP entries
  // can still be diagnosed against their fully checked, closed subset of inputs.
  const cleanFiles = new Map<string,boolean>();
  const isClean = (name: string): boolean => {
    const known = cleanFiles.get(name);
    if (known !== undefined) return known;
    cleanFiles.set(name, false);
    const clean = !invalidCppMembers.has(name) && (edgesByFile.get(name) ?? []).every(edge => isClean(edge.target));
    cleanFiles.set(name, clean);
    return clean;
  };
  const compileRoots = validCppGraph ? completeRoots : globalCppError ? [] : completeRoots.filter(root => isClean(root.sourceName));
  let compilerUnavailable = false;
  let compilingNativeSubset = false;
  if (cpp && compileRoots.length) {
    try {
      const compileFiles = validCppGraph && !incomplete.size ? files
        : new Map([...files].filter(([name]) => !incomplete.has(name) && (validCppGraph || cleanFiles.get(name))));
      compilingNativeSubset = incomplete.size > 0 && !requiresDtsPreprocessing(compileFiles, defines);
      const result = await prepareDtsSources({ entryFile: compileRoots[0]!.sourceName, overlayOrder: compileRoots.slice(1).map(member => member.sourceName),
        files: compileFiles, includeSearchPaths, defines }, reportCpp, (entry, document) => preparedDocuments.set(entry, document));
      if (validCppGraph) preprocessing = result;
    } catch (error) {
      if (!(error instanceof DtsPreprocessingError)) throw error;
      compilerUnavailable = error.code === "preprocess-unavailable";
      reportCpp(error);
    }
  }
  // An invalid CPP manifest cannot be compiled. Native entries with a wholly native
  // include closure can still be checked without interpreting conditional branches.
  const nativeClosures = new Map<string,boolean>();
  const canCheckNatively = (name: string): boolean => {
    const known = nativeClosures.get(name);
    if (known !== undefined) return known;
    nativeClosures.set(name, false);
    const file = files.get(name)!;
    const native = /\.dtsi?$/u.test(name) && !requiresDtsPreprocessing(new Map([[name, file]]), defines)
      && (edgesByFile.get(name) ?? []).every(edge => canCheckNatively(edge.target));
    nativeClosures.set(name, native);
    return native;
  };
  let declarations=0,expandedBytes=0;
  const compatibleSelectors=new Set<string>();
  const externalBinaryReferences = new Set<string>();
  const hasSharedIncludes = graph.length > included.size;
  for (const root of completeRoots) {
    const prepared = preparedDocuments.get(root.sourceName);
    if (blockedExpansion.has(root.sourceName) || (cpp && !prepared && ((validCppGraph && !compilerUnavailable && !compilingNativeSubset) || !canCheckNatively(root.sourceName)))) continue;
    const bindingsByFile = new Map<string, Map<string, string | null>>();
    const labelledOrigins = new Set<string>();
    let expanded:{text:string;originAt:(offset:number)=>{fileName:string;offset:number}|undefined};
    try {
      expanded = prepared ? { text: prepared.text, originAt: (offset: number) => {
        const origin = prepared.originForSpan({ start: offset, end: offset });
        return origin ? { fileName: origin.sourceName, offset: origin.start } : undefined;
      } } : expandDtsIncludes({entryFile:root.sourceName,files,includeSearchPaths},reportLex);
    }
    catch (error) {
      if (!(error instanceof SourceProofLimit)) throw error;
      diagnostics.add(root.sourceName,undefined,error.message || "include 展开源码超过安全上限。");
      break;
    }
    const report=(offset:number|undefined,message:string)=>{
      const origin=offset === undefined ? undefined : expanded.originAt(offset);
      diagnostics.add(origin?.fileName ?? root.sourceName,origin?.offset,message);
    };
    expandedBytes+=Buffer.byteLength(expanded.text);
    if (expandedBytes > dtsSourceCapacity.maxTotalBytes) {
      report(undefined,`全部入口累计展开源码超过 ${dtsSourceCapacity.maxTotalBytes / (1024 * 1024)} MiB。`);
      break;
    }
    try {
      const tokens=lexDts(expanded.text, (offset,message)=>report(offset,message.replace(/ at offset \d+$/u,"")));
      for (const token of tokens.entries()) {
        const [index,value]=token;
        if(value.kind==="path-ref")references.add(`&${value.value}`);
        if (value.kind==="amp") {
          const next=tokens[index+1];
          if (next?.kind==="ident") references.add(next.value);
        }
      }
      const document=prepared?.document ?? parseDtsForDiagnostics(expanded.text,report,tokens);
      const visit=(node:DtsNodeCst,parentPath:string|null="")=>{
        const path=node.refTarget?dtsReferencePath(node.refTarget):node.isOverlayRoot?"/":parentPath===null?null
          :`${parentPath==="/"?"":parentPath}/${node.name}${node.unitAddress!==undefined?`@${node.unitAddress}`:""}`;
        if(path!==null && !node.refTarget)paths.add(path);
        if (node.labels.length) {
          const origin = expanded.originAt(node.span.start);
          if (hasSharedIncludes && origin) {
            const key = JSON.stringify([origin.fileName, origin.offset]);
            if (labelledOrigins.has(key)) {
              diagnostics.add(origin.fileName, origin.offset, `节点标签 ${node.labels[0]} 所在声明在同一入口被重复包含。`);
              return;
            }
            labelledOrigins.add(key);
          }
          const sourceName = origin?.fileName ?? root.sourceName;
          let bindings = bindingsByFile.get(sourceName);
          if (!bindings) {
            bindings = new Map();
            bindingsByFile.set(sourceName, bindings);
          }
          for (const label of node.labels) {
            const previousPath = bindings.get(label);
            if (previousPath !== undefined) {
              if (path === null || previousPath === null)
                report(node.span.start, `节点标签 ${label} 重复。`);
              else if (previousPath !== path)
                report(node.span.start, `节点标签 ${label} 重复，分别指向 ${previousPath} 和 ${path}。`);
            } else bindings.set(label, path);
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
              if (parsed.kind === "mixed") for (const segment of parsed.segments) {
                if (segment.kind === "incbin") externalBinaryReferences.add(segment.path);
              }
              if (child.name === "compatible" && parsed.kind === "strings") {
                for (const value of catalogCompatibleSelectors(parsed.values)) compatibleSelectors.add(value);
              }
            }
            catch (error) {
              report(child.span.start,error instanceof DtsIncbinError ? error.message : `属性 ${child.name} 的值需要补充依赖或使用当前支持的 DTS 值语法。`);
            }
          }
        }
      };
      for (const node of document.topLevel) {
        declarations++;
        visit(node);
      }
    } catch (error) {
      if (!(error instanceof RangeError) || !/call stack/iu.test(error.message)) throw error;
      report(undefined,"节点嵌套超过解析器可检查的深度。");
    }
  }
  if(!declarations && !skippedEntries.length && !diagnostics.size) diagnostics.add(roots[0]?.sourceName??draft.members[0]?.sourceName,undefined,"源码中没有可发布的设备树声明。");
  diagnostics.throwIfAny();
  const members=draft.members.map(member=>({...member,checksum:`sha256:${createHash("sha256").update(member.content).digest("hex")}`,sizeBytes:Buffer.byteLength(member.content)}));
  const publishedDefines = incomplete.size ? defines : preprocessing?.receipt.defines;
  const manifest:SharedDtsiManifest={schemaVersion:"shared-dtsi/v1",...(draft.sourceEvidence ? {sourceEvidence:draft.sourceEvidence}:{}),members:members.map(({content:_,...member})=>({...member,role:/\.dtsi?$/u.test(member.sourceName)?"include":"header"})),
    ...(platformIncludes.length && {platformIncludes}), ...(skippedEntries.length && {partialSemantics:{skippedEntries}}),
    ...(externalBinaryReferences.size > 0 && {externalBinaryReferences:[...externalBinaryReferences].sort()}),
    compatibleSelectors:[...compatibleSelectors].sort(),includeGraph:graph,buildInputs:{includeSearchPaths, ...(publishedDefines && Object.keys(publishedDefines).length ? {defines:publishedDefines} : {}), ...(preprocessing && !incomplete.size ? { preprocessing: preprocessing.receipt } : {})},externalReferences:[...references].filter(reference=>reference.startsWith("&{")
      ?!paths.has(dtsReferencePath(reference.slice(1))!):!labelPaths.has(reference)).sort()};
  return {members,manifest,preprocessing,ambiguousLabels,incompleteSourceNames:incomplete,
    digest:`sha256:${createHash("sha256").update(JSON.stringify({name:draft.name,manifest,changeDescription:draft.changeDescription})).digest("hex")}`};
}

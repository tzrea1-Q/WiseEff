import type { SharedDtsiManifest, SharedDtsiVersion } from "../contracts/dtoSchemas/sharedDtsi";
import { parseDts, parseDtsValue, renderDtsValue, type DtsDocument, type DtsValue } from "../dts";
import { expandDtsIncludes } from "../dts/configSetResolver";
import { formatDtsSourceReference } from "../dts/valueAst";
import { closureMembers, composeDtsBuildInputs, loadSharedDtsiClosure } from "./dependencies";
import type { sharedDtsiPublicationSource } from "./source";

const declaredInputs=(version:{manifest:SharedDtsiManifest}|null)=>({includeSearchPaths:version?.manifest.buildInputs.includeSearchPaths??[],defines:version?.manifest.buildInputs.defines??{}});

// Keep declarations in parser order: repeated writes/deletes must never become an unordered map.
function semanticValue(value:DtsValue):DtsValue {
  switch(value.kind) {
    case "strings":return {kind:value.kind,values:value.values};
    case "cells":return {kind:value.kind,bits:value.bits,groups:value.groups.map(group=>group.map(cell=>cell.kind==="integer"?{kind:cell.kind,raw:cell.value,value:cell.value}:cell))};
    case "mixed":return {kind:value.kind,segments:value.segments.map(segment=>segment.kind==="string"?{kind:segment.kind,raw:JSON.stringify(segment.value),value:segment.value}
      :segment.kind==="cells"?{kind:segment.kind,bits:segment.bits,cells:segment.cells.map(cell=>cell.kind==="integer"?{kind:cell.kind,raw:cell.value,value:cell.value}:cell)}
      :segment.kind==="incbin"?{...segment,raw:formatDtsSourceReference(segment)}:segment)};
    default:return value;
  }
}
export function sharedDtsiDeclarationSemantics(document:DtsDocument):string {
  type Statement=DtsDocument["topLevel"][number]|DtsDocument["topLevel"][number]["children"][number]|DtsDocument["directives"][number];
  const print=(statement:Statement,indent=""):string=>{
    if(statement.kind==="directive")return `${indent}${statement.name}${statement.arg?` ${JSON.stringify(statement.arg)}`:""}${document.source[statement.span.end-1]===";"?";":""}`;
    if(statement.kind==="property")return `${indent}${statement.name}${statement.rawText.trim()?` = ${renderDtsValue(semanticValue(statement.value??parseDtsValue(statement.name,statement.rawText).value))}`:""};`;
    if(statement.kind!=="node")return `${indent}/${statement.kind}/ ${statement.name}${statement.kind==="delete-node"&&statement.unitAddress!==undefined?`@${statement.unitAddress}`:""};`;
    return `${indent}${statement.labels.map(label=>`${label}: `).join("")}${statement.refTarget?`&${statement.refTarget}`:statement.isOverlayRoot?"/":`${statement.name}${statement.unitAddress===undefined?"":`@${statement.unitAddress}`}`} {\n${statement.children.map(child=>print(child,`${indent}  `)).join("\n")}\n${indent}};`;
  };
  // The parser groups fragment properties under a synthetic root; their spans retain the real interleaving.
  const statements:Statement[]=[...document.directives,...document.topLevel.flatMap<Statement>(node=>node.isOverlayRoot&&node.children[0]?.span.start===node.span.start?node.children:[node])];
  return statements.sort((a,b)=>a.span.start-b.span.start).map(statement=>print(statement)).join("\n");
}

type ComparisonInput={resourceId:string;name:string;manifest:SharedDtsiManifest;members:SharedDtsiVersion["members"];
  preprocessing:Awaited<ReturnType<typeof sharedDtsiPublicationSource>>["preprocessing"];closure:Awaited<ReturnType<typeof loadSharedDtsiClosure>>};
/** Compare frozen inputs only; callers own authorization and immutable preparation. */
export function compareSharedDtsiSources(before:ComparisonInput|null,after:ComparisonInput) {
  const prepare=(version:ComparisonInput|null)=>{
    if(!version)return {sources:[],semantics:""};
    const {resourceId,closure}=version;
    const sources=[...version.members.map(member=>({...member,resourceId,resourceName:version.name})),
      ...closure.flatMap(resource=>resource.item.members.map(member=>({...member,resourceId:resource.resourceId,resourceName:resource.name,
        sourceName:resource.mountPath?`${resource.mountPath}/${member.sourceName}`:member.sourceName})))];
    const members=[...version.members,...closureMembers(closure)];
    const files=new Map(members.map(member=>[member.sourceName,{content:member.content,fileVersionId:member.id}]));
    const included=new Set(version.manifest.includeGraph.map(edge=>edge.target));
    const skipped = new Set(version.manifest.partialSemantics?.skippedEntries);
    const roots=members.filter(member=>/\.dtsi?$/u.test(member.sourceName)&&!included.has(member.sourceName)&&!skipped.has(member.sourceName));
    const declarations=roots.map(root=>`// ${root.sourceName}\n${sharedDtsiDeclarationSemantics(version.preprocessing?.documents.get(root.sourceName)?.document??parseDts(expandDtsIncludes({entryFile:root.sourceName,files,
      includeSearchPaths:composeDtsBuildInputs(declaredInputs(version),closure).includeSearchPaths}).text))}`);
    return {sources,semantics:declarations.join("\n\n")};
  };
  const left=prepare(before),right=prepare(after);
  const key=(source:{resourceId:string;id:string})=>`${source.resourceId}/${source.id}`;
  const keys=new Set([...left.sources.map(key),...right.sources.map(key)]);
  const sources=[...keys].flatMap(id=>{
    const a=left.sources.find(source=>key(source)===id),b=right.sources.find(source=>key(source)===id),source=b??a!;
    return a?.content===b?.content && a?.sourceName===b?.sourceName?[]:[{resourceId:source.resourceId,resourceName:source.resourceName,memberId:source.id,
      before:a?{sourceName:a.sourceName,content:a.content}:null,after:b?{sourceName:b.sourceName,content:b.content}:null}];
  });
  return {sources,buildInputs:{before:declaredInputs(before),after:declaredInputs(after)},dependencies:{before:before?.manifest.dependencyClosure??[],after:after.manifest.dependencyClosure??[]},semantic:{scope:"ordered-fragment-declarations" as const,before:left.semantics,after:right.semantics,
    ...(before?.manifest.partialSemantics && {partialBefore:before.manifest.partialSemantics.skippedEntries}),
    ...(after.manifest.partialSemantics && {partialAfter:after.manifest.partialSemantics.skippedEntries}),
    externalReferences:[...new Set([...(before?.manifest.externalReferences??[]),...after.manifest.externalReferences])]}};
}

import type { Database } from "../../shared/database/client";
import { ApiError } from "../../shared/http/errors";
import type { AuthContext } from "../auth/types";
import type { DtsPlatformCheck, DtsPlatformVersionInput } from "../contracts/dtoSchemas/dtsPlatformVersions";
import { expandDtsIncludes, type DtsConfigSetInput, type DtsIncludeResolution } from "../dts/configSetResolver";
import { DtsPreprocessingError, inspectActivePlatformCppIncludes, requiresConfigSetPreprocessing } from "../dts/cppSources";
import { pendingPlatformInput } from "../dts/includeTarget";
import { offsetToLineColumn } from "../dts/offsetToLineColumn";
import { composeDtsBuildInputs, loadSharedDtsiClosure, type SharedDtsiClosureResource } from "./dependencies";
import { platformSourceLayout } from "./platformSourceLayout";
import { requireRead } from "./service";
import { dtsSourceCapacityProblem } from "../../../src/domain/dts/sourceCapacity";

export async function checkDtsPlatformSources(input: DtsPlatformVersionInput, closure: SharedDtsiClosureResource[]): Promise<DtsPlatformCheck> {
  const {names, mounts} = platformSourceLayout(closure, input.pins);
  const files = new Map([["config.dts", {fileVersionId:"config.dts", content:input.configSource}]]);
  const providers = new Map<string, NonNullable<DtsPlatformCheck["sources"][number]["provider"]>>();
  let bytes = Buffer.byteLength(input.configSource);
  for (const r of closure) for (const member of r.item.members) {
    const name = names.get(r.versionId)!.get(member.id)!;
    if (name === "config.dts") throw new ApiError("VALIDATION_FAILED","共享资源的挂载路径与平台根文件 config.dts 冲突。");
    files.set(name, {fileVersionId:member.id, content:member.content});
    providers.set(name, {resourceId:r.resourceId,versionId:r.versionId,memberId:member.id,name:r.name,version:r.version,sourceName:member.sourceName});
    bytes += member.sizeBytes;
  }
  const limit = dtsSourceCapacityProblem("平台配置及其共享资源", files.size, bytes);
  if (limit) throw new ApiError("VALIDATION_FAILED",limit);
  const sources = new Map<string,DtsPlatformCheck["sources"][number]>();
  const diagnostics = new Map<string,DtsPlatformCheck["diagnostics"][number]>();
  const waiting = new Set<string>();
  const platformPackageMounts = {...mounts, pendingProjectPaths:input.projectProvidedPaths ?? []};
  const originalName = (name: string) => providers.get(name)?.sourceName ?? name;
  const key = (file: string, line?: number, target?:string) => JSON.stringify([file,line,target]);
  function add(sourceName: string, line: number | undefined, message: string) {
    const issue = {sourceName:originalName(sourceName), line, message};
    diagnostics.set(JSON.stringify(issue), issue);
  }
  function observe(edge: DtsIncludeResolution) {
    const byProject = !edge.targetSourceName && pendingPlatformInput(platformPackageMounts, edge.sourceName, edge.requestedPath, edge.quoted);
    const provider = edge.targetSourceName && providers.get(edge.targetSourceName);
    const location = key(edge.sourceName,edge.line,edge.requestedPath);
    if (byProject) waiting.add(location);
    const row = {sourceName:originalName(edge.sourceName), line:edge.line, requestedPath:edge.requestedPath,
      byProject, ...(provider && {provider})};
    sources.set(location, row);
    if (sources.size > 100_000) throw new ApiError("VALIDATION_FAILED","平台包含的引用位置超过 100000 个。");
  }
  const build = composeDtsBuildInputs(input.buildInputs ?? {includeSearchPaths:[], defines:{}}, closure);
  const config: DtsConfigSetInput = {entryFile:"config.dts", overlayOrder:[], ...build, files, platformPackageMounts, onInclude:observe};
  const lineOf = (file: string, offset?: number) => offset === undefined ? undefined : offsetToLineColumn(files.get(file)?.content ?? "", offset).line;
  try {
    if (requiresConfigSetPreprocessing({...config, defines:{}})) {
      // Missing board headers can define subsequent conditionals. Report only what is provable before that boundary.
      let missingProjectHeader = false;
      await inspectActivePlatformCppIncludes(config, failure => {
        const occurrence = failure.missingInclude;
        if (occurrence && waiting.has(key(occurrence.sourceName,occurrence.line,occurrence.requestedPath))) { missingProjectHeader = true; return; }
        if (!missingProjectHeader) add(failure.fileName,lineOf(failure.fileName,failure.hasSourceOffset ? failure.offset : undefined),failure.message);
      });
    } else {
      const expanded = expandDtsIncludes(config);
      for (const issue of expanded.diagnostics) {
        const line = lineOf(issue.fileName,issue.offset);
        if (issue.code === "include-missing" && waiting.has(key(issue.fileName,line,issue.requestedPath))) continue;
        add(issue.fileName,line,issue.message);
      }
    }
  } catch (error) {
    if (error instanceof DtsPreprocessingError) add(error.fileName,lineOf(error.fileName,error.hasSourceOffset ? error.offset : undefined),error.message);
    else if (error instanceof Error && !(error instanceof ApiError)) add("config.dts",undefined,error.message);
    else throw error;
  }
  return {complete:!waiting.size && !diagnostics.size, sources:[...sources.values()], diagnostics:[...diagnostics.values()]};
}

export async function previewDtsPlatform(db: Database, auth: AuthContext, input: DtsPlatformVersionInput) {
  requireRead(auth);
  const closure = await loadSharedDtsiClosure(db,auth,input.pins,undefined,{platformLayers:true});
  return checkDtsPlatformSources(input,closure);
}

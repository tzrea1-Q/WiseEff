import type { DtsConfigSetMemberFile } from "@/application/ports/DtsStructuredRepository";
import type { ParameterFileSourceWorkflow, ProjectParameterFile } from "@/application/ports/ParameterFileRepository";

type WorkflowSnapshot = {
  sourceWorkflowsByFileId: Readonly<Record<string, ParameterFileSourceWorkflow>>;
  sourceWorkflowErrorsByFileId: Readonly<Record<string, string>>;
};

// Derive the member checks from a single proof snapshot. The readiness of
// selected members and the ability to add a different file are independent.
export function summarizeWorkbenchSources(
  members: readonly DtsConfigSetMemberFile[],
  files: readonly ProjectParameterFile[],
  { sourceWorkflowsByFileId: workflows, sourceWorkflowErrorsByFileId: errors }: WorkflowSnapshot
) {
  const memberIds = new Set<string>();
  let projectRoot: { fileId: string; sourceName: string } | undefined;
  let sourceWorkflowSetCanonical = false;
  let sourceWorkflowSetError = "";
  let membersVerified = true;
  let allCanonicalJson = members.length >= 2;

  for (const member of members) {
    const { fileId } = member;
    memberIds.add(fileId);
    if (!projectRoot && member.role === "base") projectRoot = { fileId, sourceName: member.fileName };
    const workflow = workflows[fileId];
    const canonical = workflow?.canonical === true;
    if (canonical) sourceWorkflowSetCanonical = true;
    if (!canonical || member.format !== "json") allCanonicalJson = false;
    if (!workflow) membersVerified = false;
    sourceWorkflowSetError ||= errors[fileId] || "";
  }

  const sourceWorkflowByFileId: Record<string, ParameterFileSourceWorkflow | null> = Object.create(null);
  const memberAddErrorsByFileId: Record<string, string> = Object.create(null);
  const ungroupedFiles: ProjectParameterFile[] = [];
  for (const file of files) {
    const workflow = workflows[file.id];
    sourceWorkflowByFileId[file.id] = workflow ?? null;
    if (!memberIds.has(file.id) && !workflow?.configSetId) ungroupedFiles.push(file);
    memberAddErrorsByFileId[file.id] = errors[file.id] || (workflow?.canonical === false
      ? "" : workflow?.canonical
        ? "此文件的配置归属变更需要审核，不能直接加入配置。"
        : "正在校验文件来源，请稍候。");
  }

  return {
    sourceWorkflowByFileId, memberAddErrorsByFileId, ungroupedFiles, projectRoot,
    sourceWorkflowSetCanonical, sourceWorkflowSetError, allCanonicalJson,
    membersVerified: membersVerified && !sourceWorkflowSetError
  };
}

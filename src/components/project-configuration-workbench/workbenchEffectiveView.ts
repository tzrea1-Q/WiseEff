import type { DtsConfigSetMemberFile } from "@/application/ports/DtsStructuredRepository";
import type { parseWorkbenchRoute } from "./useWorkbenchPanels";

type Metadata = { loading: boolean; error?: string | null; retry: () => void };
type EffectiveRead = {
  state: "empty"; message: string;
} | {
  state: "error"; message: string; retry: () => void;
} | {
  state: "loading";
} | {
  state: "ready"; revisionId: string;
};

// The same decision controls both the network read and the state displayed in the pane.
export function resolveEffectiveRead({
  route, apiAvailable, canAdmin, members, revisions
}: {
  route: Pick<ReturnType<typeof parseWorkbenchRoute>, "currentEffective" | "effectiveRevision">;
  apiAvailable: boolean;
  canAdmin: boolean;
  members: Metadata & { count: number };
  revisions: Metadata & { latestId?: string };
}): EffectiveRead {
  if (!apiAvailable) return { state: "empty", message: "生效配置需要 API 模式。" };
  if (!route.currentEffective) return { state: "ready", revisionId: route.effectiveRevision };
  if (members.error) return { state: "error", message: members.error, retry: members.retry };
  if (members.loading) return { state: "loading" };
  if (!members.count) return { state: "empty", message: canAdmin
    ? "此配置尚无来源文件。请通过「配置」菜单添加来源或导入完整配置。"
    : "此配置尚无来源文件，请联系项目管理员。" };
  if (revisions.error) return { state: "error", message: revisions.error, retry: revisions.retry };
  if (revisions.loading) return { state: "loading" };
  if (!revisions.latestId) return { state: "empty", message: canAdmin
    ? "此配置尚无已完成的修订。请在「源码」中选择项目入口文件，预览首条修订。"
    : "此配置尚无已解析的修订，请联系项目管理员。" };
  return { state: "ready", revisionId: revisions.latestId };
}

export function effectiveOverrideTargets(members: readonly DtsConfigSetMemberFile[]) {
  type Target = Pick<DtsConfigSetMemberFile, "fileId" | "fileName">;
  const overlays: Target[] = [];
  const others: Target[] = [];
  for (const { fileId, fileName, role, format, platformVersionId, sharedReference } of members) {
    if (format !== "dts" || platformVersionId || sharedReference || /\.(h|hpp)$/u.test(fileName)) continue;
    (role === "overlay" ? overlays : others).push({ fileId, fileName });
  }
  return overlays.concat(others);
}

export function effectivePath(projectId: string, search: string, scope: string,
  selection?: { node: string; property: string | null }) {
  const params = new URLSearchParams(search);
  params.set("tab", "effective");
  if (selection) params.set("node", selection.node);
  params.set("treeScope", scope);
  params.delete("effectiveNode");
  if (selection) {
    params.delete("inspector");
    if (selection.property) params.set("property", selection.property);
    else params.delete("property");
  }
  return `/parameter-admin/projects/${encodeURIComponent(projectId)}/configuration?${params}`;
}

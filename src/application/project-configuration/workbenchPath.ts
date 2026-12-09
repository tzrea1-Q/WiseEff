import type { DtsConfigSet } from "@/application/ports/DtsStructuredRepository";

export function isProjectConfigurationWorkbenchPath(pathname: string) {
  return /^\/parameter-admin\/projects\/[^/]+\/configuration\/?$/.test(pathname);
}

export function queryValue(search: string, name: string) {
  return new URLSearchParams(search.startsWith("?") ? search.slice(1) : search).get(name);
}

export function defaultConfigSet(configSets: DtsConfigSet[]) {
  const namedDefault = configSets.find((item) => item.name.trim().toLowerCase() === "default");
  if (namedDefault) return namedDefault;
  return (
    [...configSets].sort(
      (left, right) =>
        left.createdAt.localeCompare(right.createdAt) || left.id.localeCompare(right.id)
    )[0] ?? null
  );
}

export type WorkbenchPathPatch = {
  configSet: string;
  file?: string | null;
  node?: string | null;
  property?: string | null;
  sourceMode?: string | null;
  version?: string | null;
  candidate?: string | null;
  baseline?: string | null;
  inspector?: string | null;
};

export function formatWorkbenchPath(projectId: string, search: string, patch: WorkbenchPathPatch) {
  const params = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
  const configurationChanged = params.has("configSet") && params.get("configSet") !== patch.configSet;
  const fileChanged = patch.file !== undefined && params.has("file") && params.get("file") !== patch.file;
  const versionChanged = patch.version !== undefined && (patch.version === null || params.get("version") !== patch.version);
  const node = patch.node === "" ? "/" : patch.node;
  const nodeChanged = node !== undefined && node !== params.get("node");
  const propertyChanged = patch.property !== undefined && patch.property !== params.get("property");
  // Explicit context switches invalidate frozen locations; adding a default file to a deep link does not.
  if (configurationChanged || fileChanged || versionChanged) {
    params.delete("revision");
  }
  if (configurationChanged || fileChanged || versionChanged || nodeChanged || propertyChanged) {
    params.delete("line");
    params.delete("column");
  }
  if (configurationChanged || fileChanged || versionChanged || nodeChanged) {
    params.delete("effectiveNode");
  }
  params.set("configSet", patch.configSet);
  const setOrDelete = (key: string, value: string | null | undefined) => {
    if (value === undefined) return;
    if (value) params.set(key, value);
    else params.delete(key);
  };
  setOrDelete("file", patch.file);
  setOrDelete("node", node);
  setOrDelete("property", patch.property);
  setOrDelete("sourceMode", patch.sourceMode);
  setOrDelete("version", patch.version);
  setOrDelete("candidate", patch.candidate);
  setOrDelete("baseline", patch.baseline);
  if (patch.inspector === null) {
    params.delete("inspector");
  } else if (patch.inspector !== undefined) {
    params.set("inspector", patch.inspector);
  }
  return `/parameter-admin/projects/${encodeURIComponent(projectId)}/configuration?${params.toString()}`;
}

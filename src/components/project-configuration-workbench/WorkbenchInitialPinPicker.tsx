import { useEffect, useState } from "react";
import { sharedDtsiDependencySchema, type SharedDtsiResourceSummary, type SharedDtsiVersionSummary } from "@wiseeff/dto-schemas";
import { SelectControl } from "@/components/common/SelectControl";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { InitialSharedPin } from "@/infrastructure/http/initialConfigurationClient";
import { presentError } from "@/infrastructure/http/presentError";
import type { createSharedDtsiClient } from "@/infrastructure/http/sharedDtsiClient";

export type PinSelection = Pick<InitialSharedPin, "resourceId" | "versionId">;
type Resource = Pick<SharedDtsiResourceSummary, "resourceId" | "name">;
type SharedClient = ReturnType<typeof createSharedDtsiClient>;

export function WorkbenchInitialPinPicker({ client, seed, pins, onStage, onCancel, onPending }: {
  client: SharedClient; seed?: PinSelection; pins: InitialSharedPin[];
  onStage: (pin: InitialSharedPin, label: string) => void; onCancel: () => void; onPending: (pending: boolean) => void;
}) {
  const [resource, setResource] = useState<Resource | null>(null), [version, setVersion] = useState<SharedDtsiVersionSummary | null>(null);
  const [mountPath, setMountPath] = useState(pins.find(pin => pin.resourceId === seed?.resourceId)?.mountPath ?? "");
  const [query, setQuery] = useState(""), [resourceOffset, setResourceOffset] = useState(0), [versionOffset, setVersionOffset] = useState(0);
  const [resourcePage, setResourcePage] = useState<{ items: SharedDtsiResourceSummary[]; total: number } | null>(null);
  const [versionPage, setVersionPage] = useState<{ items: SharedDtsiVersionSummary[]; total: number } | null>(null);
  const [seedError, setSeedError] = useState(""), [resourcesError, setResourcesError] = useState(""), [versionsError, setVersionsError] = useState("");
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    let active = true;
    if (!seed) return;
    setSeedError("");
    void Promise.all([client.detail(seed.resourceId), client.version(seed.resourceId, seed.versionId)]).then(([detail, published]) => {
      if (!active) return;
      if (detail.resourceId !== seed.resourceId || detail.state === "retired" || !detail.currentVersion ||
          published.id !== seed.versionId || published.resourceId !== detail.resourceId) {
        setSeedError("所选资源版本不可用于此配置，请重新选择。"); return;
      }
      setResource(detail); setVersion(published);
    }).catch(cause => { if (active) setSeedError(presentError(cause, "无法核对所选资源版本。")); });
    return () => { active = false; };
  }, [client, seed, retry]);
  useEffect(() => {
    let active = true;
    setResourcePage(null); setResourcesError("");
    void client.list({ q: query, offset: resourceOffset, limit: 20, eligible: "1" }).then(page => {
      if (active) setResourcePage(page);
    }).catch(cause => { if (active) setResourcesError(presentError(cause, "无法读取共享资源。")); });
    return () => { active = false; };
  }, [client, query, resourceOffset, retry]);
  useEffect(() => {
    let active = true;
    setVersionPage(null); setVersionsError("");
    if (resource) void client.versions(resource.resourceId, versionOffset).then(page => {
      if (active) setVersionPage(page);
    }).catch(cause => { if (active) setVersionsError(presentError(cause, "无法读取已发布版本。")); });
    return () => { active = false; };
  }, [client, resource, versionOffset, retry]);
  const pending = Boolean(resource || seed || mountPath);
  useEffect(() => { onPending(pending); }, [pending, onPending]);
  const options = (resourcePage?.items ?? []).filter(item => item.state === "active" && item.currentVersion);
  const versions = versionPage?.items ?? [];
  const pin = version && resource && version.resourceId === resource.resourceId
    ? sharedDtsiDependencySchema.safeParse({ resourceId: resource.resourceId, versionId: version.id, mountPath }) : null;
  const replacing = pins.some(item => item.resourceId === resource?.resourceId);
  const maxReached = pins.length >= 32 && !replacing;
  const checkingSeed = Boolean(seed && !resource && !seedError);
  return <section className="workbench-initial-pins__picker" aria-label="选择依赖版本">
    <label>搜索共享资源<Input type="search" value={query} onChange={event => { setQuery(event.target.value); setResourceOffset(0); }} /></label>
    <label>共享资源<SelectControl ariaLabel="共享资源" value={resource?.resourceId ?? ""} disabled={!resourcePage || checkingSeed}
      placeholder="选择已发布的共享资源" options={[...options.map(item => ({ value: item.resourceId, label: item.name })),
        ...(resource && !options.some(item => item.resourceId === resource.resourceId) ? [{ value: resource.resourceId, label: resource.name, hidden: true }] : [])]}
      onValueChange={value => { setResource(options.find(item => item.resourceId === value) ?? null); setVersion(null); setVersionOffset(0);
        setMountPath(pins.find(item => item.resourceId === value)?.mountPath ?? ""); setSeedError(""); }} /></label>
    {resourcePage && resourcePage.total > 20 ? <div>
      <Button size="sm" variant="outline" disabled={!resourceOffset} onClick={() => setResourceOffset(value => value - 20)}>上一页资源</Button>
      <Button size="sm" variant="outline" disabled={resourceOffset + 20 >= resourcePage.total} onClick={() => setResourceOffset(value => value + 20)}>下一页资源</Button></div> : null}
    {resourcePage && !options.length ? <p>没有匹配的已发布资源，请调整搜索或先在共享 DTSI 中发布资源。</p> : null}
    {resource ? <label>已发布版本<SelectControl ariaLabel="已发布版本" value={version?.id ?? ""} disabled={!versionPage} placeholder="选择固定版本"
      options={[...versions, ...(version && !versions.some(item => item.id === version.id) ? [version] : [])].map(item => ({ value: item.id, label: `v${item.version} · ${item.changeDescription}` }))}
      onValueChange={value => setVersion(versions.find(item => item.id === value) ?? null)} /></label> : null}
    {versionPage && versionPage.total > 20 ? <div>
      <Button size="sm" variant="outline" disabled={!versionOffset} onClick={() => setVersionOffset(value => value - 20)}>较新版本</Button>
      <Button size="sm" variant="outline" disabled={versionOffset + 20 >= versionPage.total} onClick={() => setVersionOffset(value => value + 20)}>较早版本</Button></div> : null}
    <label>挂载目录<Input value={mountPath} maxLength={160} placeholder="留空保留资源路径" onChange={event => setMountPath(event.target.value)} /></label>
    {pin && !pin.success ? <p role="alert">请填写相对目录，例如 vendor/board，或留空使用资源路径。</p> : null}
    {maxReached ? <p role="note">每个配置最多可选 32 项直接依赖。</p> : null}
    {checkingSeed ? <p role="status">正在核对所选版本…</p> : null}
    {seedError || resourcesError || versionsError ? <div role="alert">{seedError || resourcesError || versionsError}
      <Button size="sm" variant="outline" onClick={() => setRetry(value => value + 1)}>重试读取资源</Button></div> : null}
    <div className="workbench-source-save-dialog__actions">
      <Button variant="outline" disabled={!pin?.success || maxReached} onClick={() => {
        if (pin?.success && version) onStage(pin.data, `${version.name} · v${version.version}`);
      }}>{replacing ? "更新此依赖" : "添加到依赖列表"}</Button>
      {pending ? <Button variant="ghost" onClick={onCancel}>取消选择</Button> : null}
    </div>
  </section>;
}

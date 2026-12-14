import { useEffect, useId, useRef, useState } from "react";
import { sharedDtsiDependencySchema, type SharedDtsiResourceSummary, type SharedDtsiVersionSummary } from "@wiseeff/dto-schemas";
import { SelectControl } from "@/components/common/SelectControl";
import { Button, Input, type InputRef } from "antd";
import { DesignProvider } from "@/components/design-system/DesignProvider";
import { actionStyle } from "@/components/design-system/actionStyle";
import { SearchField } from "@/components/common/SearchField";
import type { InitialSharedPin } from "@/infrastructure/http/initialConfigurationClient";
import { presentError } from "@/infrastructure/http/presentError";
import type { createSharedDtsiClient } from "@/infrastructure/http/sharedDtsiClient";

export type PinSelection = Pick<InitialSharedPin, "resourceId" | "versionId">;
type Resource = Pick<SharedDtsiResourceSummary, "resourceId" | "name">;
type SharedClient = ReturnType<typeof createSharedDtsiClient>;
type PageResult<T> = { request: string; client: SharedClient } & ({ page: { items: T[]; total: number }; error?: never } | { page?: never; error: string });

const PAGE_SIZE = 20;

export function WorkbenchInitialPinPicker({ client, seed, pins, editing = false, onStage, onCancel, onPending }: {
  client: SharedClient; seed?: PinSelection; pins: InitialSharedPin[]; editing?: boolean;
  onStage: (pin: InitialSharedPin, label: string) => void; onCancel: () => void; onPending: (pending: boolean) => void;
}) {
  const [resource, setResource] = useState<Resource | null>(null), [version, setVersion] = useState<SharedDtsiVersionSummary | null>(null);
  const initialMountPath = pins.find(pin => pin.resourceId === seed?.resourceId)?.mountPath ?? "";
  const [mountPath, setMountPath] = useState(initialMountPath);
  const [query, setQuery] = useState(""), [resourceOffset, setResourceOffset] = useState(0), [versionOffset, setVersionOffset] = useState(0);
  const [resourceResult, setResourceResult] = useState<PageResult<SharedDtsiResourceSummary> | null>(null);
  const [versionResult, setVersionResult] = useState<PageResult<SharedDtsiVersionSummary> | null>(null);
  const [seedError, setSeedError] = useState("");
  const [seedRetry, setSeedRetry] = useState(0), [resourceRetry, setResourceRetry] = useState(0), [versionRetry, setVersionRetry] = useState(0);
  const [useSeed, setUseSeed] = useState(Boolean(seed));
  const searchRef = useRef<HTMLInputElement>(null), mountRef = useRef<InputRef>(null);
  const id = useId();
  const excluded = pins.map(pin => pin.resourceId).join(",");
  const resourceId = resource?.resourceId;
  const resourceRequest = JSON.stringify([query, excluded, resourceOffset, resourceRetry]);
  const versionRequest = JSON.stringify([resourceId, versionOffset, versionRetry]);
  const { page: resourcePage, error: resourcesError } = resourceResult?.request === resourceRequest && resourceResult.client === client ? resourceResult : {};
  const { page: versionPage, error: versionsError } = versionResult?.request === versionRequest && versionResult.client === client ? versionResult : {};

  useEffect(() => { (editing ? mountRef : searchRef).current?.focus(); }, [editing]);

  useEffect(() => {
    let active = true;
    if (!seed || !useSeed) return;
    void Promise.all([client.detail(seed.resourceId), client.version(seed.resourceId, seed.versionId)]).then(([detail, published]) => {
      if (!active) return;
      if (detail.resourceId !== seed.resourceId || detail.state === "retired" || !detail.currentVersion ||
          published.id !== seed.versionId || published.resourceId !== detail.resourceId) {
        setSeedError("所选资源版本不可用于此配置。请核对资源是否仍处于发布可用状态。"); return;
      }
      setResource(detail); setVersion(published);
    }).catch(cause => { if (active) setSeedError(presentError(cause, "无法核对所选资源版本。")); });
    return () => { active = false; };
  }, [client, seed, seedRetry, useSeed]);
  useEffect(() => {
    if (editing) return;
    let active = true;
    void client.list({ q: query.trim(), offset: resourceOffset, limit: PAGE_SIZE, eligible: "1", exclude: excluded || undefined }).then(page => {
      if (active) setResourceResult({ request: resourceRequest, client, page });
    }).catch(cause => {
      if (active) setResourceResult({ request: resourceRequest, client, error: presentError(cause, "无法读取共享资源。") });
    });
    return () => { active = false; };
  }, [client, editing, excluded, query, resourceOffset, resourceRequest]);
  useEffect(() => {
    let active = true;
    if (resourceId) void client.versions(resourceId, versionOffset).then(page => {
      if (active) setVersionResult({ request: versionRequest, client, page });
    }).catch(cause => {
      if (active) setVersionResult({ request: versionRequest, client, error: presentError(cause, "无法读取已发布版本。") });
    });
    return () => { active = false; };
  }, [client, resourceId, versionOffset, versionRequest]);
  const pending = Boolean((resourceId && resourceId !== seed?.resourceId) || (version && version.id !== seed?.versionId) || mountPath !== initialMountPath);
  useEffect(() => { onPending(pending); }, [pending, onPending]);
  const options = (resourcePage?.items ?? []).filter(item => item.state === "active" && item.currentVersion &&
    !pins.some(pin => pin.resourceId === item.resourceId));
  const versions = versionPage?.items.filter(item => item.resourceId === resourceId) ?? [];
  const mountValid = sharedDtsiDependencySchema.shape.mountPath.safeParse(mountPath).success;
  const pin = version && resourceId && version.resourceId === resourceId
    ? sharedDtsiDependencySchema.safeParse({ resourceId, versionId: version.id, mountPath }) : null;
  const storedPin = pins.find(item => item.resourceId === resourceId);
  const maxReached = pins.length >= 32 && !editing;
  const checkingSeed = Boolean(useSeed && !resource && !seedError);
  const canStage = pin?.success && !maxReached && !checkingSeed && !seedError && (editing
    ? storedPin && resourceId === seed?.resourceId && (storedPin.versionId !== pin.data.versionId || storedPin.mountPath !== pin.data.mountPath)
    : !storedPin);
  return <DesignProvider><section className="workbench-initial-pins__picker" aria-label={editing ? "编辑依赖版本" : "选择依赖版本"}>
    <h3>{editing ? "更改依赖" : "添加依赖"}</h3>
    {editing ? <p>共享资源：{resource?.name ?? seed?.resourceId}</p> : <>
      <div className="workbench-initial-pins__picker-fields">
        <div>
          <label htmlFor={`${id}-search`}>搜索共享资源</label>
          <SearchField id={`${id}-search`} ref={searchRef} ariaLabel="搜索共享资源" maxLength={160} value={query}
            onValueChange={value => { setQuery(value); setResourceOffset(0); }} />
        </div>
        <div>
          <label htmlFor={`${id}-resource`}>共享资源</label>
          <SelectControl id={`${id}-resource`} value={resourceId ?? ""} disabled={!options.length || checkingSeed}
            placeholder="选择已发布的共享资源" options={[...options.map(item => ({ value: item.resourceId, label: item.name })),
              ...(resource && !options.some(item => item.resourceId === resourceId) ? [{ value: resource.resourceId, label: resource.name, hidden: true }] : [])]}
            onValueChange={value => {
              const next = options.find(item => item.resourceId === value);
              if (!next || next.resourceId === resourceId) return;
              setUseSeed(false); setSeedError(""); setResource(next); setVersion(null); setVersionOffset(0);
              if (resourceId) setMountPath("");
            }} />
        </div>
      </div>
      {!resourcePage && !resourcesError ? <p role="status">正在读取共享资源…</p> : null}
      {resourcePage && !options.length ? <p role="status">没有可添加的已发布资源。{pins.length
        ? "可调整搜索，或在依赖列表中编辑已添加的资源。"
        : "请调整搜索，或先在共享 DTSI 中发布资源。"}</p> : null}
      {resourceOffset > 0 || (resourcePage?.total ?? 0) > PAGE_SIZE ? <div className="workbench-initial-pins__picker-pagination">
        <Button {...actionStyle("outline", "sm")} htmlType="button" disabled={!resourceOffset} onClick={() => setResourceOffset(value => value - PAGE_SIZE)}>上一页资源</Button>
        <Button {...actionStyle("outline", "sm")} htmlType="button" disabled={!resourcePage || resourceOffset + PAGE_SIZE >= resourcePage.total} onClick={() => setResourceOffset(value => value + PAGE_SIZE)}>下一页资源</Button>
      </div> : null}
    </>}
    {checkingSeed ? <p role="status">正在核对所选版本…</p> : null}
    {seedError ? <div className="workbench-initial-pins__picker-feedback"><p role="alert">{seedError}</p>
      <Button {...actionStyle("outline", "sm")} htmlType="button" onClick={() => { setSeedError(""); setSeedRetry(value => value + 1); }}>重试核对所选版本</Button></div> : null}
    {resourcesError ? <div className="workbench-initial-pins__picker-feedback"><p role="alert">{resourcesError}</p>
      <Button {...actionStyle("outline", "sm")} htmlType="button" onClick={() => setResourceRetry(value => value + 1)}>重试读取资源</Button></div> : null}
    <div className="workbench-initial-pins__picker-fields">
      {resource ? <div>
        <label htmlFor={`${id}-version`}>已发布版本</label>
        <SelectControl id={`${id}-version`} value={version?.id ?? ""} disabled={!versions.length} placeholder="选择固定版本"
          options={[...versions.map(item => ({ value: item.id, label: `v${item.version} · ${item.changeDescription}` })),
            ...(version && !versions.some(item => item.id === version.id) ? [{ value: version.id, label: `v${version.version} · ${version.changeDescription}`, hidden: true }] : [])]}
          onValueChange={value => { const next = versions.find(item => item.id === value); if (next) setVersion(next); }} />
      </div> : null}
      <div>
        <label htmlFor={`${id}-mount`}>挂载目录</label>
        <Input id={`${id}-mount`} ref={mountRef} value={mountPath} maxLength={160} placeholder="留空保留资源路径"
          status={mountValid ? undefined : "error"} aria-invalid={!mountValid}
          aria-describedby={!mountValid ? `${id}-mount-error` : undefined} onChange={event => setMountPath(event.target.value)} />
        {!mountValid ? <p id={`${id}-mount-error`} role="alert">请填写相对目录，例如 vendor/board，或留空使用资源路径。</p> : null}
      </div>
    </div>
    {resource && !versionPage && !versionsError ? <p role="status">正在读取已发布版本…</p> : null}
    {versionPage && !versions.length ? <p role="status">本页没有可选的已发布版本。{versionOffset ? "请返回较新版本。" : "可取消后重新选择。"}</p> : null}
    {versionsError ? <div className="workbench-initial-pins__picker-feedback"><p role="alert">{versionsError}</p>
      <Button {...actionStyle("outline", "sm")} htmlType="button" onClick={() => setVersionRetry(value => value + 1)}>重试读取版本</Button></div> : null}
    {versionOffset > 0 || (versionPage?.total ?? 0) > PAGE_SIZE ? <div className="workbench-initial-pins__picker-pagination">
      <Button {...actionStyle("outline", "sm")} htmlType="button" disabled={!versionOffset} onClick={() => setVersionOffset(value => value - PAGE_SIZE)}>较新版本</Button>
      <Button {...actionStyle("outline", "sm")} htmlType="button" disabled={!versionPage || versionOffset + PAGE_SIZE >= versionPage.total} onClick={() => setVersionOffset(value => value + PAGE_SIZE)}>较早版本</Button>
    </div> : null}
    {maxReached ? <p role="status">每个配置最多可选 32 项直接依赖。请先移除一项再添加。</p> : null}
    {editing && pin?.success && !canStage ? <p role="status">修改版本或挂载目录后即可更新此依赖。</p> : null}
    <div className="workbench-source-save-dialog__actions">
      <Button {...actionStyle("primary")} htmlType="button" disabled={!canStage} onClick={() => {
        if (canStage && version) onStage(pin.data, `${version.name} · v${version.version}`);
      }}>{editing ? "更新此依赖" : "添加到依赖列表"}</Button>
      <Button {...actionStyle("ghost")} htmlType="button" onClick={onCancel}>取消选择</Button>
    </div>
  </section></DesignProvider>;
}

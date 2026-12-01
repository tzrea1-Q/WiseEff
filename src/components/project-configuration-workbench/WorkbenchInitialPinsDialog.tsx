import { useEffect, useRef, useState } from "react";
import { ConfirmDialog } from "@/components/common/ConfirmDialog";
import { ModalDialog } from "@/components/common/ModalDialog";
import { SettingsLeaveGuard } from "@/components/layout/SettingsFormPage";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import type { createInitialConfigurationClient, InitialSharedPin } from "@/infrastructure/http/initialConfigurationClient";
import { presentError } from "@/infrastructure/http/presentError";
import type { createSharedDtsiClient } from "@/infrastructure/http/sharedDtsiClient";
import { WorkbenchInitialPinPicker, type PinSelection } from "./WorkbenchInitialPinPicker";

type SharedClient = ReturnType<typeof createSharedDtsiClient>;
type InitialClient = ReturnType<typeof createInitialConfigurationClient>;

function PinLabel({ pin, client }: { pin: InitialSharedPin; client: SharedClient }) {
  const [label, setLabel] = useState("");
  useEffect(() => {
    let active = true;
    async function resolveLabel() {
      const detail = await client.detail(pin.resourceId);
      if (!active) return;
      if (detail.currentVersion?.id === pin.versionId) {
        setLabel(`${detail.currentVersion.name} · v${detail.currentVersion.version}`); return;
      }
      setLabel(`${detail.name} · ${pin.versionId}`);
      for (let offset = 0; active; offset += 20) {
        const page = await client.versions(pin.resourceId, offset);
        const version = page.items.find(item => item.id === pin.versionId);
        if (version && active) setLabel(`${version.name} · v${version.version}`);
        if (version || offset + 20 >= page.total) break;
      }
    }
    void resolveLabel().catch(() => { /* A pin can still be identified and removed by its stored IDs. */ });
    return () => { active = false; };
  }, [client, pin.resourceId, pin.versionId]);
  return <>{label || `${pin.resourceId} · ${pin.versionId}`}</>;
}

export function WorkbenchInitialPinsDialog({ projectId, configSetId, configName, client, sharedClient, seed, backgroundSourceDirty, onDismiss, onSaved }: {
  projectId: string; configSetId: string; configName: string; client: InitialClient; sharedClient: SharedClient; seed?: PinSelection; backgroundSourceDirty: boolean;
  onDismiss: () => void; onSaved: () => void;
}) {
  const [base, setBase] = useState<Awaited<ReturnType<InitialClient["getPins"]>> | null>(null);
  const [pins, setPins] = useState<InitialSharedPin[]>([]);
  const [labels, setLabels] = useState<Record<string, string>>({});
  const [picker, setPicker] = useState<{ key: number; seed?: PinSelection }>({ key: 0, seed });
  const [pending, setPending] = useState(Boolean(seed)), [reason, setReason] = useState("");
  const [error, setError] = useState(""), [retry, setRetry] = useState(0);
  const [confirmation, setConfirmation] = useState<"close" | "reload" | null>(null);
  const [saving, setSaving] = useState(false);
  const mounted = useRef(false), inFlight = useRef(false);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => {
    let active = true;
    setError(""); setBase(null);
    void client.getPins(projectId, configSetId).then(snapshot => {
      if (active) { setBase(snapshot); setPins(snapshot.pins); }
    }).catch(cause => { if (active) setError(presentError(cause, "无法读取初始化共享依赖。")); });
    return () => { active = false; };
  }, [client, projectId, configSetId, retry]);
  const resetPicker = (next?: PinSelection) => {
    setPending(Boolean(next)); setPicker(current => ({ key: current.key + 1, seed: next }));
  };
  function movePin(index: number, step: -1 | 1) {
    setPins(current => {
      const next = [...current];
      [next[index], next[index + step]] = [next[index + step], next[index]];
      return next;
    });
  }
  const dirty = Boolean(base && JSON.stringify(pins) !== JSON.stringify(base.pins));
  const close = () => { if (dirty || pending) setConfirmation("close"); else onDismiss(); };
  const reload = () => { setConfirmation(null); setReason(""); resetPicker(); setRetry(value => value + 1); };
  async function save() {
    if (!base || !dirty || pending || !reason.trim() || inFlight.current) return;
    inFlight.current = true; setSaving(true); setError("");
    try {
      await client.replacePins(projectId, configSetId, { expectedDigest: base.digest, pins, reason: reason.trim() });
      if (mounted.current) onSaved();
    } catch (cause) {
      if (mounted.current) setError(presentError(cause, "依赖保存失败，请重试。"));
    } finally {
      inFlight.current = false;
      if (mounted.current) setSaving(false);
    }
  }
  return <>
    <ModalDialog open className="workbench-source-save-dialog workbench-initial-pins" backdropClassName="param-admin-modal-backdrop" describedBy
      onDismiss={saving ? undefined : close}>
      {({ titleId, descriptionId }) => <>
        <header><h2 id={titleId}>初始化共享 DTSI 依赖</h2><p id={descriptionId}>{configName} · 先固定所需资源版本，再与项目入口一起预览首条配置修订。</p></header>
        {base ? <>
          {pins.length ? <ul className="workbench-initial-pins__list" aria-label="直接依赖">{pins.map((pin, index) => <li key={pin.versionId + "/" + pin.resourceId}>
            <span>{labels[pin.versionId] || <PinLabel pin={pin} client={sharedClient} />} · {pin.mountPath || "资源原路径"}</span>
            {pins.length > 1 ? <>
              <Button size="sm" variant="ghost" disabled={saving || pending || index === 0} onClick={() => movePin(index, -1)}>上移</Button>
              <Button size="sm" variant="ghost" disabled={saving || pending || index === pins.length - 1} onClick={() => movePin(index, 1)}>下移</Button>
            </> : null}
            <Button size="sm" variant="outline" disabled={saving || pending} onClick={() => resetPicker(pin)}>更改依赖</Button>
            <Button size="sm" variant="ghost" disabled={saving || pending} onClick={() => setPins(current => current.filter(item => item.resourceId !== pin.resourceId))}>移除依赖</Button>
          </li>)}</ul> : <p>尚未选择共享依赖。</p>}
          <fieldset disabled={saving} className="workbench-initial-pins__picker">
            <WorkbenchInitialPinPicker key={picker.key} seed={picker.seed} client={sharedClient} pins={pins} onPending={setPending}
              onCancel={() => resetPicker()} onStage={(pin, label) => {
                setPins(current => current.some(item => item.resourceId === pin.resourceId)
                  ? current.map(item => item.resourceId === pin.resourceId ? pin : item) : [...current, pin]);
                setLabels(current => ({ ...current, [pin.versionId]: label })); resetPicker(); setError("");
              }} />
            <label>修改原因<Textarea aria-label="修改原因" rows={2} maxLength={2000} value={reason} onChange={event => setReason(event.target.value)} /></label>
          </fieldset>
        </> : !error ? <p role="status">正在读取共享依赖…</p> : null}
        {error ? <div role="alert">{error} <Button variant="outline" size="sm" disabled={saving} onClick={() => {
          if (base && (dirty || pending)) setConfirmation("reload"); else reload();
        }}>重新读取已保存依赖</Button></div> : null}
        <footer className="workbench-source-save-dialog__actions"><Button variant="outline" disabled={saving} onClick={close}>关闭</Button>
          <Button disabled={saving || !dirty || pending || !reason.trim()} onClick={() => void save()}>{saving ? "正在保存…" : "保存依赖"}</Button></footer>
      </>}
    </ModalDialog>
    <ConfirmDialog open={Boolean(confirmation)} title="放弃未保存的依赖选择？" description={confirmation === "reload" ? "重新读取将恢复服务器上已保存的依赖列表。" : "关闭后将丢失本次依赖选择。"}
      cancelLabel="继续编辑" confirmLabel={confirmation === "reload" ? "放弃并重新读取" : "放弃选择"} onCancel={() => setConfirmation(null)}
      onConfirm={confirmation === "reload" ? reload : onDismiss} />
    <SettingsLeaveGuard dirty={dirty || pending || backgroundSourceDirty} saving={saving} description="离开将放弃未保存的初始化修改。" />
  </>;
}

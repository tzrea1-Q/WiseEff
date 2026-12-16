import { useScopeChanged } from "@/hooks/useScopeKey";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { ConfirmDialog } from "@/components/common/ConfirmDialog";
import { ModalDialog } from "@/components/common/ModalDialog";
import { SettingsLeaveGuard } from "@/components/layout/SettingsFormPage";
import { Button, Input } from "antd";
import { DesignProvider } from "@/components/design-system/DesignProvider";
import { actionStyle } from "@/components/design-system/actionStyle";
import { WiseEffApiError } from "@/infrastructure/http/apiClient";
import type { createInitialConfigurationClient, InitialSharedPin } from "@/infrastructure/http/initialConfigurationClient";
import { presentError } from "@/infrastructure/http/presentError";
import type { createSharedDtsiClient } from "@/infrastructure/http/sharedDtsiClient";
import { WorkbenchInitialPinPicker, type PinSelection } from "./WorkbenchInitialPinPicker";
import "./workbench-source-editing.css";

type SharedClient = ReturnType<typeof createSharedDtsiClient>;
type InitialClient = ReturnType<typeof createInitialConfigurationClient>;

export function PinLabel({ pin, client }: { pin: InitialSharedPin; client: SharedClient }) {
  const [result, setResult] = useState<{ name: string; version?: number } | null>(null);
  useEffect(() => {
    let active = true;
    async function resolveLabel() {
      const detail = await client.detail(pin.resourceId);
      if (!active) return;
      let version = detail.currentVersion?.id === pin.versionId ? detail.currentVersion : undefined;
      for (let offset = 0; active && !version; offset += 20) {
        const page = await client.versions(pin.resourceId, offset).catch(() => null);
        version = page?.items.find(item => item.id === pin.versionId);
        if (!page || offset + 20 >= page.total) break;
      }
      if (active) setResult({ name: version?.name ?? detail.name, version: version?.version });
    }
    void resolveLabel().catch(() => { if (active) setResult({ name: "共享资源" }); });
    return () => { active = false; };
  }, [client, pin.resourceId, pin.versionId]);
  if (!result) return <>正在读取固定版本…</>;
  if (result.version) return <>{result.name} · v{result.version}</>;
  const identity = `资源 ${pin.resourceId}，固定版本 ${pin.versionId}`;
  return <abbr title={identity} aria-label={`${result.name}，${identity}`}>{result.name} · 版本 {pin.versionId.slice(0, 8)}…</abbr>;
}

type PlatformPins = {pins: InitialSharedPin[]; onUpdate: (pins: InitialSharedPin[]) => void};
type Props = {
  configName: string; sharedClient: SharedClient; seed?: PinSelection; backgroundSourceDirty: boolean;
  onDismiss: () => void; onSaved: () => void;
} & (
  | {projectId: string; configSetId: string; client: InitialClient; platformDraft?: undefined}
  | {projectId?: string; configSetId?: string; client?: InitialClient; platformDraft: PlatformPins}
);

export function WorkbenchInitialPinsDialog(props: Props) {
  return <DesignProvider><InitialPinsDialog key={JSON.stringify([props.projectId, props.configSetId])} {...props} /></DesignProvider>;
}

function InitialPinsDialog({ projectId, configSetId, configName, client, sharedClient, seed, backgroundSourceDirty, platformDraft, onDismiss, onSaved }: Props) {
  const [base, setBase] = useState<Awaited<ReturnType<InitialClient["getPins"]>> | null>(platformDraft ? { pins: platformDraft.pins, digest: "" } : null);
  const [pins, setPins] = useState<InitialSharedPin[]>(platformDraft?.pins ?? []);
  const [labels, setLabels] = useState<Record<string, string>>({});
  const [picker, setPicker] = useState<{ seed?: PinSelection } | null>(seed ? { seed } : null);
  const [pickerDirty, setPickerDirty] = useState(false), [reason, setReason] = useState("");
  const [readError, setReadError] = useState<{ message: string; terminal: boolean } | null>(null);
  const [saveError, setSaveError] = useState<{ message: string; recovery: "reload" | "close" | "edit" } | null>(null);
  const [request, setRequest] = useState({ attempt: 0, discardDraft: false });
  const [loading, setLoading] = useState(!platformDraft);
  const [confirmation, setConfirmation] = useState<"close" | "reload" | null>(null);
  const [saving, setSaving] = useState(false);
  const mounted = useRef(false), inFlight = useRef(false);
  const closeButton = useRef<HTMLButtonElement>(null), addButton = useRef<HTMLButtonElement>(null);
  const saveButton = useRef<HTMLButtonElement>(null), reloadButton = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLOListElement>(null);
  const focusRow = useRef<string | null>(null);
  const restoreListFocus = useRef(false);
  const id = useId();
  useLayoutEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  if (useScopeChanged(platformDraft?.pins)) {
    setBase(platformDraft ? { pins: platformDraft.pins, digest: "" } : null);
    setPins(platformDraft?.pins ?? []);
    setLoading(!platformDraft);
    setReadError(null);
  }
  useEffect(() => {
    if (platformDraft) return;
    let active = true;
    void client.getPins(projectId, configSetId).then(snapshot => {
      if (!active) return;
      setBase(snapshot);
      setPins(snapshot.pins);
      if (request.discardDraft) {
        setReason("");
        setPicker(null);
        setPickerDirty(false);
        setLabels({});
      }
      setSaveError(null);
    }).catch(cause => {
      if (active) setReadError({
        message: presentError(cause, "无法读取初始化共享依赖。"),
        terminal: cause instanceof WiseEffApiError && cause.details.reason === "initial-configuration-already-initialized"
      });
    })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [client, projectId, configSetId, request, platformDraft]);
  useLayoutEffect(() => {
    if (!restoreListFocus.current || picker || loading) return;
    restoreListFocus.current = false;
    const row = [...(list.current?.querySelectorAll("li") ?? [])].find(item => item.dataset.resourceId === focusRow.current);
    const action = row?.querySelector<HTMLButtonElement>("button[data-edit-pin]");
    (action ?? (addButton.current?.disabled ? null : addButton.current) ?? closeButton.current)?.focus();
  }, [pins, picker, loading]);
  useLayoutEffect(() => {
    if (loading || saving) return;
    if (readError) (readError.terminal ? closeButton : reloadButton).current?.focus();
    else if (saveError?.recovery === "reload") reloadButton.current?.focus();
    else if (saveError?.recovery === "close") closeButton.current?.focus();
    else if (saveError) saveButton.current?.focus();
  }, [loading, readError, saveError, saving]);
  function finishPicker(resourceId?: string) {
    focusRow.current = resourceId ?? picker?.seed?.resourceId ?? null;
    restoreListFocus.current = true;
    setPickerDirty(false);
    setPicker(null);
  }
  function movePin(index: number, step: -1 | 1) {
    focusRow.current = pins[index].resourceId;
    restoreListFocus.current = true;
    setPins(current => {
      const next = [...current];
      [next[index], next[index + step]] = [next[index + step], next[index]];
      return next;
    });
    clearEditableError();
  }
  const clearEditableError = () => setSaveError(current => current?.recovery === "edit" ? null : current);
  const dirty = Boolean(base && JSON.stringify(pins) !== JSON.stringify(base.pins));
  const hasDraft = dirty || pickerDirty || Boolean(reason.trim());
  const close = () => { if (hasDraft) setConfirmation("close"); else onDismiss(); };
  const reload = () => {
    setConfirmation(null);
    closeButton.current?.focus();
    setLoading(true);
    setReadError(null);
    setRequest(current => ({ attempt: current.attempt + 1, discardDraft: Boolean(base) }));
  };
  const requestReload = () => { if (hasDraft) setConfirmation("reload"); else reload(); };
  const blocked = saving || loading;
  const saveBlockedByConflict = Boolean(readError?.terminal || (saveError && saveError.recovery !== "edit"));
  const canSave = Boolean(base && dirty && !picker && (platformDraft || reason.trim()) && !blocked && !saveBlockedByConflict);
  async function save() {
    if (!base || !canSave || inFlight.current) return;
    if (platformDraft) { platformDraft.onUpdate(pins); return; }
    inFlight.current = true;
    setSaving(true);
    setSaveError(null);
    try {
      await client.replacePins(projectId, configSetId, { expectedDigest: base.digest, pins, reason: reason.trim() });
      if (mounted.current) onSaved();
    } catch (cause) {
      const failure = cause instanceof WiseEffApiError ? cause.details.reason : undefined;
      if (mounted.current) setSaveError({
        message: presentError(cause, "依赖保存失败，请重试。"),
        recovery: failure === "initial-shared-pins-stale" ? "reload" : failure === "initial-configuration-already-initialized" ? "close" : "edit"
      });
    } finally {
      inFlight.current = false;
      if (mounted.current) setSaving(false);
    }
  }
  const listDisabled = blocked || Boolean(picker) || saveBlockedByConflict;
  const showReload = readError ? !readError.terminal : saveError?.recovery === "reload";
  const status = loading ? "正在读取共享依赖…" : saving ? "正在保存依赖…"
    : readError?.terminal || saveError?.recovery === "close" ? "此配置已完成初始化。" : saveError?.recovery === "reload" ? "重新读取前无法保存。"
    : picker ? "请先完成或取消当前依赖选择。"
    : dirty ? (platformDraft || reason.trim() ? "有未保存的依赖更改。" : "填写修改原因后即可保存。") : "没有待保存的依赖更改。";
  return <>
    <ModalDialog open className="workbench-source-save-dialog workbench-source-save-dialog--save workbench-initial-pins"
      backdropClassName="param-admin-modal-backdrop" describedBy initialFocusRef={closeButton} onDismiss={saving ? undefined : close}>
      {({ titleId, descriptionId }) => <>
        <header className="workbench-source-save-dialog__header">
          <h2 id={titleId}>{platformDraft ? "平台共享包和顺序" : "初始化共享 DTSI 依赖"}</h2>
          <p id={descriptionId}>{configName} · {platformDraft ? "选择本次发布的平台版本使用的共享包和挂载目录。" : "固定首条配置修订使用的共享资源版本和挂载目录。"}</p>
        </header>
        <div className="workbench-source-save-dialog__body workbench-initial-pins__body" aria-busy={loading}>
          {readError || saveError ? <div className="workbench-initial-pins__feedback">
            <p role="alert">{readError?.message || saveError?.message}</p>
            {showReload ? <Button {...actionStyle("outline", "sm")} htmlType="button" ref={reloadButton} disabled={blocked} onClick={requestReload}>
              {readError ? "重试读取依赖" : "重新读取已保存依赖"}
            </Button> : null}
          </div> : null}
          {base ? <>
            <div className="workbench-initial-pins__selection" data-split={Boolean(picker && pins.length)}>
              {(!picker || pins.length > 0) && <section className="workbench-initial-pins__selected" aria-labelledby={`${id}-selected`}>
                <div className="workbench-initial-pins__section-heading">
                  <h3 id={`${id}-selected`}>直接依赖</h3><span>{pins.length} / 32</span>
                  <Button {...actionStyle("outline", "sm")} htmlType="button" ref={addButton} disabled={listDisabled || pins.length >= 32}
                    onClick={() => setPicker({})}>添加依赖</Button>
                </div>
                <p>为平台基线选择共享包时，按优先级从低到高排列，例如 common → nanchang。</p>
                {pins.length ? <ol ref={list} className="workbench-initial-pins__list" aria-labelledby={`${id}-selected`}>
                  {pins.map((pin, index) => <li key={pin.resourceId} data-resource-id={pin.resourceId}>
                    <div className="workbench-initial-pins__pin">
                      <strong id={`${id}-${pin.resourceId}`}>{labels[pin.versionId] || <PinLabel key={pin.versionId} pin={pin} client={sharedClient} />}</strong>
                      <span>{pin.mountPath ? <>挂载到 <code>{pin.mountPath}</code></> : "资源原路径"}</span>
                    </div>
                    <div className="workbench-source-save-dialog__actions">
                      {pins.length > 1 ? <>
                        <Button {...actionStyle("ghost", "sm")} htmlType="button" aria-describedby={`${id}-${pin.resourceId}`} disabled={listDisabled || index === 0} onClick={() => movePin(index, -1)}>上移</Button>
                        <Button {...actionStyle("ghost", "sm")} htmlType="button" aria-describedby={`${id}-${pin.resourceId}`} disabled={listDisabled || index === pins.length - 1} onClick={() => movePin(index, 1)}>下移</Button>
                      </> : null}
                      <Button {...actionStyle("outline", "sm")} htmlType="button" data-edit-pin="true" aria-describedby={`${id}-${pin.resourceId}`} disabled={listDisabled}
                        onClick={() => setPicker({ seed: pin })}>更改依赖</Button>
                      <Button {...actionStyle("ghost", "sm")} htmlType="button" aria-describedby={`${id}-${pin.resourceId}`} disabled={listDisabled} onClick={() => {
                        focusRow.current = (pins[index + 1] ?? pins[index - 1])?.resourceId ?? null;
                        restoreListFocus.current = true;
                        setPins(current => current.filter(item => item.resourceId !== pin.resourceId));
                        clearEditableError();
                      }}>移除依赖</Button>
                    </div>
                  </li>)}
                </ol> : <p className="workbench-initial-pins__empty">尚未选择共享依赖。</p>}
              </section>}
              {picker ? <div className="workbench-initial-pins__editor" inert={blocked || undefined}>
                <WorkbenchInitialPinPicker seed={picker.seed} client={sharedClient} pins={pins}
                  editing={pins.some(pin => pin.resourceId === picker.seed?.resourceId)} onPending={setPickerDirty}
                  onCancel={() => finishPicker()} onStage={(pin, label) => {
                    setPins(current => current.some(item => item.resourceId === pin.resourceId)
                      ? current.map(item => item.resourceId === pin.resourceId ? pin : item) : [...current, pin]);
                    setLabels(current => ({ ...current, [pin.versionId]: label }));
                    finishPicker(pin.resourceId);
                    clearEditableError();
                  }} />
              </div> : null}
            </div>
            {!platformDraft && <label htmlFor={`${id}-reason`} className="workbench-initial-pins__reason">
              修改原因
              <Input.TextArea id={`${id}-reason`} rows={2} maxLength={2000} required={dirty} value={reason}
                disabled={blocked || saveBlockedByConflict} onChange={event => setReason(event.target.value)} />
            </label>}
          </> : null}
        </div>
        <footer className="workbench-source-save-dialog__footer">
          <p id={`${id}-status`} role="status">{base || loading ? status : ""}</p>
          <div className="workbench-source-save-dialog__actions">
            <Button {...actionStyle("outline")} htmlType="button" ref={closeButton} disabled={saving} onClick={close}>关闭</Button>
            <Button {...actionStyle("primary")} htmlType="button" ref={saveButton} aria-describedby={`${id}-status`} disabled={!canSave} onClick={() => void save()}>{platformDraft ? "使用此顺序" : "保存依赖"}</Button>
          </div>
        </footer>
      </>}
    </ModalDialog>
    <ConfirmDialog open={Boolean(confirmation)} title="放弃未保存的更改？"
      description={confirmation === "reload" ? "读到服务器上的最新依赖后，将清除本次依赖选择和修改原因。" : "关闭后将丢失本次依赖选择和修改原因。"}
      tone="danger" cancelLabel="继续编辑" confirmLabel={confirmation === "reload" ? "放弃并重新读取" : "放弃更改"}
      onCancel={() => setConfirmation(null)} onConfirm={confirmation === "reload" ? reload : onDismiss} />
    <SettingsLeaveGuard dirty={hasDraft || backgroundSourceDirty} saving={saving} description="离开将放弃未保存的初始化修改。" />
  </>;
}

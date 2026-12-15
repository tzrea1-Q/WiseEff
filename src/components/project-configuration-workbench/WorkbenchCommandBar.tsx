import { Button, Input } from "antd";
import { actionStyle } from "@/components/design-system/actionStyle";
import { DesignProvider } from "@/components/design-system/DesignProvider";
import { useEffect, useId, useRef, useState, type ReactNode, type RefObject } from "react";
import { DropdownMenu } from "radix-ui";
import { Check, ChevronDown, ChevronLeft, Download, FolderOpen, Layers2, Plus } from "lucide-react";
import type { DtsConfigSet } from "@/application/ports/DtsStructuredRepository";
import { ModalDialog } from "@/components/common/ModalDialog";
import { FilePicker } from "@/components/common/FileDropZone";
import { RowActionMenu } from "@/components/common/RowActionMenu";
import type { InspectorLevel } from "./workbenchInspectorModel";

export type WorkbenchCommandBarProps = {
  primaryAction?: ReactNode;
  onOpenInspector?: (level: InspectorLevel) => void;
  createConfigSetOpen?: boolean;
  onCreateConfigSetOpenChange?: (open: boolean) => void;
  project: {
    id: string;
    name: string;
    code: string;
    statusLabel: string;
  };
  onLeave: () => void;
  returnLabel?: string;
  configSets: DtsConfigSet[];
  selectedConfigSet: DtsConfigSet | null;
  configSetsLoading: boolean;
  configSetsError: string;
  onSelectConfigSet: (configSetId: string) => void;
  canAdmin: boolean;
  canSyncFile: boolean;
  onInspectorToggle: () => void;
  candidateFileInputRef: RefObject<HTMLInputElement | null>;
  onCandidateFileChange: (file: File) => void;
  pendingAction: string | null;
  onOpenActivity: () => void;
  onExportConfigSet: () => void;
  onImportPackage?: () => void;
  onProjectSources?: () => void;
  onPlatformBaseline?: () => void;
  platformBound?: boolean;
  onSyncFile: () => void;
  syncLabel: string;
  syncBlocked: boolean;
  /** Returns null on success, a message for field validation errors, or undefined to keep the dialog open. */
  onCreateConfigSet: (name: string) => Promise<string | null | undefined>;
};


export function WorkbenchCommandBar({
  primaryAction, project, onLeave, returnLabel, configSets, selectedConfigSet, configSetsLoading,
  configSetsError, onSelectConfigSet, canAdmin, canSyncFile, onInspectorToggle,
  onOpenInspector, candidateFileInputRef, onCandidateFileChange,
  pendingAction, onOpenActivity, onExportConfigSet, onImportPackage, onProjectSources, onPlatformBaseline, platformBound,
  onCreateConfigSet, onSyncFile, syncLabel, syncBlocked,
  createConfigSetOpen: controlledCreateOpen, onCreateConfigSetOpenChange
}: WorkbenchCommandBarProps) {
  const [localCreateOpen, setLocalCreateOpen] = useState(false);
  const createOpen = controlledCreateOpen ?? localCreateOpen;
  const setCreateOpen = (open: boolean) => {
    setLocalCreateOpen(open);
    onCreateConfigSetOpenChange?.(open);
  };
  const nameId = useId();
  const submitting = useRef(false);
  const [saving, setSaving] = useState(false);
  const nameRef = useRef<HTMLInputElement | null>(null);
  const schemeTriggerRef = useRef<HTMLButtonElement | null>(null);
  const focusHandedOff = useRef(false);
  const handOff = (open: () => void) => {
    focusHandedOff.current = true;
    schemeTriggerRef.current?.focus();
    open();
  };
  const [name, setName] = useState("");
  const [nameError, setNameError] = useState("");
  const creating = saving || pendingAction === "create-config-set";
  useEffect(() => {
    const input = nameRef.current;
    const dialog = input?.closest<HTMLElement>('[role="dialog"]');
    if (!createOpen || !input || !dialog || dialog.closest("[inert]")) return;
    // A disabled control loses browser focus. Keep Esc and Tab in the
    // current modal, then return to the preserved draft on validation error.
    if (creating || !canAdmin) {
      dialog.focus();
    } else if (nameError && (document.activeElement === dialog || document.activeElement === document.body)) {
      input.focus();
    }
  }, [canAdmin, createOpen, creating, nameError]);
  const requestClose = () => {
    if (!submitting.current && !creating) setCreateOpen(false);
  };
  const openDetails = (level: InspectorLevel) => onOpenInspector ? onOpenInspector(level) : onInspectorToggle();
  return <DesignProvider>
    <header className="configuration-workbench__command" aria-label="配置命令栏">
      <Button {...actionStyle(returnLabel ? "outline" : "ghost", "sm")} htmlType="button" onClick={onLeave}><ChevronLeft aria-hidden="true" />{returnLabel ?? (canAdmin ? "项目清单" : "项目参数")}</Button>
      <strong className="configuration-workbench__project" title={project.name}>{project.name}</strong>
      <div className="configuration-workbench__config-select">
        <DropdownMenu.Root modal={false} onOpenChange={open => { if (open) focusHandedOff.current = false; }}>
          <DropdownMenu.Trigger asChild>
            <Button ref={schemeTriggerRef} {...actionStyle("ghost", "sm")} htmlType="button" aria-label="配置"
              title={`配置：${selectedConfigSet?.name === "default" ? "默认配置" : selectedConfigSet?.name ?? "选择或新建"}`}
              aria-busy={pendingAction === "export-config-set"}
              data-value={selectedConfigSet?.id ?? ""} disabled={configSetsLoading || Boolean(configSetsError) || (!canAdmin && configSets.length === 0)}>
              <Layers2 className="configuration-workbench__scheme-symbol" aria-hidden="true" />
              <span className="configuration-workbench__scheme-name">{configSetsLoading ? "正在加载…"
                : selectedConfigSet ? selectedConfigSet.name === "default" ? "默认配置" : selectedConfigSet.name
                  : canAdmin ? "选择或新建" : "暂无配置"}</span><ChevronDown className="size-3" aria-hidden="true" />
            </Button>
          </DropdownMenu.Trigger>
          <DropdownMenu.Portal>
            <DropdownMenu.Content className="row-action-menu__content configuration-workbench__scheme-menu" align="start"
              onCloseAutoFocus={(event) => { if (focusHandedOff.current) event.preventDefault(); }}>
              {configSets.length > 0 ? <DropdownMenu.RadioGroup value={selectedConfigSet?.id ?? ""}
                aria-label="切换配置" onValueChange={(value) => { if (value !== selectedConfigSet?.id) onSelectConfigSet(value); }}>
                {configSets.map((item) => <DropdownMenu.RadioItem key={item.id} value={item.id} data-value={item.id}
                  disabled={pendingAction !== null}
                  className="row-action-menu__item button-size-sm" title={item.name === "default" ? "默认配置" : item.name}>
                  <span className="configuration-workbench__scheme-name">{item.name === "default" ? "默认配置" : item.name}</span>
                  <span className="configuration-workbench__scheme-mark" aria-hidden="true"><DropdownMenu.ItemIndicator><Check /></DropdownMenu.ItemIndicator></span>
                </DropdownMenu.RadioItem>)}
              </DropdownMenu.RadioGroup> : null}
              {configSets.length > 0 && (canAdmin || selectedConfigSet) ? <DropdownMenu.Separator className="configuration-workbench__scheme-separator" /> : null}
              {canAdmin ? <DropdownMenu.Item className="row-action-menu__item button-size-sm"
                disabled={pendingAction !== null}
                onSelect={() => handOff(() => { setNameError(""); setCreateOpen(true); })}><Plus aria-hidden="true" />新建配置…</DropdownMenu.Item> : null}
              {canAdmin && onImportPackage ? <DropdownMenu.Item className="row-action-menu__item button-size-sm" disabled={pendingAction !== null}
                onSelect={() => handOff(onImportPackage)}>导入完整配置…</DropdownMenu.Item> : null}
              {selectedConfigSet ? <DropdownMenu.Item className="row-action-menu__item button-size-sm"
                onSelect={() => handOff(() => openDetails("config-set"))}><FolderOpen aria-hidden="true" />{canAdmin ? "配置组成" : "查看文件"}</DropdownMenu.Item> : null}
              {canAdmin && selectedConfigSet ? <DropdownMenu.Item className="row-action-menu__item button-size-sm"
                disabled={pendingAction !== null}
                onSelect={onExportConfigSet}><Download aria-hidden="true" />{pendingAction === "export-config-set" ? "正在导出…" : "导出当前配置"}</DropdownMenu.Item> : null}
            </DropdownMenu.Content>
          </DropdownMenu.Portal>
        </DropdownMenu.Root>
      </div>
      <div className="configuration-workbench__command-actions">
        {onProjectSources && <Button {...actionStyle("outline", "sm")} htmlType="button" disabled={pendingAction !== null} onClick={onProjectSources}>
          <FolderOpen aria-hidden="true" />项目源码
        </Button>}
        {onPlatformBaseline && <Button {...actionStyle("outline", "sm")} htmlType="button" disabled={pendingAction !== null} onClick={onPlatformBaseline}>
          {platformBound ? "切换平台基线" : "关联平台基线"}
        </Button>}
        <RowActionMenu label="配置工作台操作" triggerLabel="更多" items={[
          ...(canSyncFile ? [{id:"sync",label:syncLabel,disabled:syncBlocked,onSelect:onSyncFile}] : []),
          {id:"activity",label:"项目活动",onSelect:onOpenActivity}
        ]} />
        {primaryAction}
      </div>
      <FilePicker ref={candidateFileInputRef} accept=".dts,.dtsi,.json,text/plain,application/json"
        disabled={!canAdmin} onChange={(event)=>{const file=event.target.files?.[0];event.target.value="";if(file)onCandidateFileChange(file);}} />
    </header>
    <ModalDialog open={createOpen} onDismiss={creating ? undefined : requestClose}
      className="submission-dialog configuration-workbench__create-config-dialog"
      backdropClassName="param-admin-modal-backdrop" describedBy initialFocusRef={nameRef}>
      {({titleId,descriptionId})=><>
        <div className="submission-dialog-head"><div><h2 id={titleId}>新建配置</h2>
          <p id={descriptionId}>为一组共同使用的配置文件命名，创建后选择文件。</p></div>
          <Button {...actionStyle("ghost")} htmlType="button" aria-label="关闭" disabled={creating} onClick={requestClose}>×</Button>
        </div>
        <form className="configuration-workbench__create-config-form" onSubmit={async(event)=>{
          event.preventDefault();
          if (!canAdmin || submitting.current || pendingAction !== null) return;
          submitting.current = true;
          setSaving(true);
          try {
            const result = await onCreateConfigSet(name);
            if (result === null) {
              setName("");
              setNameError("");
              setCreateOpen(false);
            } else if (typeof result === "string") {
              setNameError(result);
            }
          } finally {
            submitting.current = false;
            setSaving(false);
          }
        }}>
          <label htmlFor={nameId}>配置名称<Input id={nameId} ref={field => { nameRef.current = field?.input ?? null; }}
            disabled={creating || !canAdmin} value={name} status={nameError ? "error" : undefined} aria-invalid={Boolean(nameError)}
            aria-describedby={nameError ? "workbench-config-set-name-error" : undefined}
            onChange={(event)=>{setName(event.target.value);setNameError("");}} placeholder="例如：量产配置" /></label>
          {!canAdmin && <p role="status">当前项目只读，无法创建配置。</p>}
          {nameError ? <p className="field-error" id="workbench-config-set-name-error" role="alert">{nameError}</p> : null}
          <div className="dialog-actions"><Button {...actionStyle("outline")} htmlType="button" disabled={creating} onClick={requestClose}>取消</Button>
            <Button {...actionStyle("primary")} htmlType="submit" disabled={!canAdmin || creating || pendingAction !== null}>{creating ? "创建中…" : "创建配置"}</Button></div>
        </form>
      </>}
    </ModalDialog>
  </DesignProvider>;
}

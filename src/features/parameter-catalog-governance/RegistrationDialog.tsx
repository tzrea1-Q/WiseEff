import { SelectControl } from "@/components/common/SelectControl";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";

import type { CatalogActorKind } from "@/application/parameter-catalog/authority";
import { catalogStateFromFailure, type CatalogDomainState } from "@/application/parameter-catalog/states";
import type { ParameterCatalogGovernanceRepository } from "@/application/ports/ParameterCatalogGovernanceRepository";
import { ConfirmDialog } from "@/components/common/ConfirmDialog";
import { ModalDialog } from "@/components/common/ModalDialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import type { SettingsLeaveRequest } from "@/application/settingsFormNavigation";
import { presentError } from "@/infrastructure/http/presentError";
import { usePlacementReplacementPreview, type PlacementOccupant, type PlacementReplacementEvidence } from "./usePlacementReplacementPreview";
import "@/features/parameter-catalog/parameter-catalog.css";

import {
  canExecuteGovernanceAction,
  createGovernanceSubmitGate,
  fingerprintGovernanceDraft,
  governanceCopy,
  governanceFailureMessage,
  placementIntentFromChoice,
  withOptionalReason,
  type GovernanceSubmitGate,
  type PlacementChoice
} from "./governanceState";

export type PlacementOption = {
  id: string;
  displayName: string;
};

/**
 * A real organization module target.  The catalog placement intent still
 * describes the parent/display-name choice; the destination module is the
 * canonical owner selected by the caller and is sent as an optional wire
 * extension when the server supports it.
 */
export type RegistrationModuleOption = PlacementOption & {
  kind?: string;
  impactSummary?: string;
  occupant?: PlacementOccupant;
};

export type RegistrationSubjectImpact = {
  activeDefinitionCount: number;
  childCount?: number;
  bindingCount: number | null;
  projectCount: number | null;
};

export type SubjectEditorOptions = {
  title: string;
  switching?: boolean;
  renderNavigation: (requestLeave: (action: () => void) => void, busy: boolean) => ReactNode;
};

export type RegistrationDialogProps = {
  editor?: SubjectEditorOptions;
  open: boolean;
  intent: "register-subject" | "update-placement";
  actor: CatalogActorKind;
  domainState: CatalogDomainState;
  repository: ParameterCatalogGovernanceRepository;
  organizationId: string;
  subjectId: string;
  subjectName?: string;
  catalogReleaseId: string;
  registrationId?: string;
  ifMatch?: string;
  placementOptions?: PlacementOption[];
  moduleOptions?: RegistrationModuleOption[];
  newDestinationParents?: RegistrationModuleOption[];
  initialDestinationModuleId?: string;
  subjectImpact?: RegistrationSubjectImpact;
  currentModuleName?: string;
  displayAlias?: { value: string; registrationEtag: string };
  displayAliasOnly?: boolean;
  createIdempotencyKey?: () => string;
  onOpenChange: (open: boolean) => void;
  onCompleted?: () => void;
  onRefreshEvidence?: () => void | Promise<void>;
};

export function RegistrationDialog({
  editor,
  open,
  intent,
  actor,
  domainState,
  repository,
  organizationId,
  subjectId,
  subjectName = subjectId,
  catalogReleaseId,
  registrationId,
  ifMatch,
  placementOptions = [],
  moduleOptions: moduleTargets,
  newDestinationParents = [],
  initialDestinationModuleId = "",
  subjectImpact,
  currentModuleName,
  displayAlias,
  displayAliasOnly = false,
  createIdempotencyKey,
  onOpenChange,
  onCompleted,
  onRefreshEvidence
}: RegistrationDialogProps) {
  const moduleOptions = moduleTargets ?? [];
  const showModulePicker = moduleOptions.length > 0 || (intent === "register-subject" && moduleTargets !== undefined);
  const allowed = canExecuteGovernanceAction(actor, intent, domainState);
  const gateRef = useRef<GovernanceSubmitGate>(createGovernanceSubmitGate());
  const wasOpen = useRef(false);
  const openedSubject = useRef("");
  const [placementMode, setPlacementMode] = useState<"use-default" | "choose-parent">("use-default");
  const [parentPlacementId, setParentPlacementId] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [aliasDraft, setAliasDraft] = useState<string>();
  const aliasHintId = useId();
  const [destinationDraft, setDestinationDraft] = useState<string>();
  const destinationModuleId = destinationDraft ?? initialDestinationModuleId;
  const [newParentId, setNewParentId] = useState("");
  const [newModuleName, setNewModuleName] = useState("");
  const [createNew, setCreateNew] = useState(false);
  const [reason, setReason] = useState("");
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [writeFailure, setWriteFailure] = useState<CatalogDomainState | undefined>();
  const [refreshing, setRefreshing] = useState(false);
  const [refreshError, setRefreshError] = useState("");
  const [evidenceRefreshed, setEvidenceRefreshed] = useState(false);
  const [acceptedReplacement, setAcceptedReplacement] = useState<PlacementReplacementEvidence | null>(null);
  const [replacementRefresh, setReplacementRefresh] = useState(0);
  const [confirmedReplacement, setConfirmedReplacement] = useState<PlacementReplacementEvidence | null>(null);
  const [leaveOpen, setLeaveOpen] = useState(false);
  const leaveDecision = useRef<{ promise: Promise<boolean>; resolve: (allowed: boolean) => void } | null>(null);
  const leaveAction = useRef<(() => void) | null>(null);
  const aliasValue = aliasDraft ?? displayAlias?.value ?? "";
  const aliasChanged = Boolean(displayAlias && aliasValue.trim() !== displayAlias.value);
  const aliasValid = [...aliasValue.trim()].length <= 128 && !/[\u0000-\u001f\u007f-\u009f]/u.test(aliasValue);
  const aliasUpdate = displayAlias && aliasChanged
    ? { value: aliasValue.trim() || null, registrationEtag: displayAlias.registrationEtag }
    : undefined;
  const initializing = createNew && newDestinationParents.length > 0;
  const initiallyCreating = moduleOptions.length === 0 && newDestinationParents.length > 0;
  const placementChanged = !displayAliasOnly && (initializing !== initiallyCreating || placementMode !== "use-default" ||
    (initializing ? Boolean(newParentId || newModuleName) : destinationModuleId !== initialDestinationModuleId));
  const aliasOnly = aliasChanged && !placementChanged;
  const selectedModule = moduleOptions.find((option) => option.id === destinationModuleId);
  const occupant = selectedModule?.occupant?.registrationId !== registrationId ? selectedModule?.occupant : undefined;
  const replacing = intent === "update-placement" && !aliasOnly && Boolean(occupant);
  const replacementPreview = usePlacementReplacementPreview({ active: open && allowed && replacing && !refreshing,
    repository, organizationId, catalogReleaseId, sourceRegistrationId: registrationId, sourceIfMatch: ifMatch,
    destinationModuleId, occupant, refreshKey: replacementRefresh });
  const replacementEvidence = replacementPreview.state?.status === "ready" ? replacementPreview.state.evidence : null;
  const replacementAccepted = Boolean(replacementEvidence && acceptedReplacement === replacementEvidence);
  const sourceImpactReady = Boolean(registrationId && ifMatch?.trim() && subjectImpact &&
    subjectImpact.bindingCount !== null && subjectImpact.projectCount !== null);
  const replacementReady = !replacing || Boolean(replacementEvidence && sourceImpactReady &&
    replacementAccepted && reason.trim() && reason.trim().length <= 1000);

  useEffect(() => {
    const subjectKey = `${organizationId}:${subjectId}:${intent}`;
    const opened = open && (!wasOpen.current || openedSubject.current !== subjectKey);
    wasOpen.current = open;
    if (!opened) {
      return;
    }
    gateRef.current = createGovernanceSubmitGate();
    openedSubject.current = subjectKey;
    setPlacementMode("use-default");
    setParentPlacementId(placementOptions[0]?.id ?? "");
    setDisplayName(placementOptions[0]?.displayName ?? "");
    setAliasDraft(undefined);
    // A missing target is an explicit choice the caller must resolve.  Never
    // silently pick the first module: module identity is canonical data.
    setDestinationDraft(undefined);
    setNewParentId("");
    setNewModuleName("");
    setCreateNew(initiallyCreating);
    setReason("");
    setConfirmOpen(false);
    setPending(false);
    setWriteFailure(undefined);
    setRefreshing(false);
    setRefreshError("");
    setEvidenceRefreshed(false);
    setAcceptedReplacement(null);
    setReplacementRefresh((value) => value + 1);
    setLeaveOpen(false);
  }, [open, intent, subjectId, organizationId, placementOptions, initiallyCreating]);
  const dirty = aliasChanged || placementChanged || Boolean(reason.trim() || newParentId || newModuleName);
  const busy = pending || refreshing;
  const inputDisabled = busy || !allowed;
  const requestLeave = (action: () => void) => {
    if (busy) return;
    if (dirty) { leaveAction.current = action; setLeaveOpen(true); }
    else action();
  };
  const requestClose = () => requestLeave(() => onOpenChange(false));
  const finishLeave = (allowed: boolean) => {
    const navigation = leaveDecision.current;
    leaveDecision.current = null;
    navigation?.resolve(allowed);
    setLeaveOpen(false);
    const action = leaveAction.current;
    leaveAction.current = null;
    if (allowed && !navigation) (action ?? (() => onOpenChange(false)))();
  };
  useEffect(() => {
    if (!open || (!dirty && !busy)) return;
    const guardLeave = (event: Event) => {
      if (event.defaultPrevented) return;
      event.preventDefault();
      if (busy) return;
      if (!leaveDecision.current) {
        let resolve!: (allowed: boolean) => void;
        const promise = new Promise<boolean>((complete) => { resolve = complete; });
        leaveDecision.current = { promise, resolve };
      }
      (event as CustomEvent<SettingsLeaveRequest>).detail.decision = leaveDecision.current.promise;
      setLeaveOpen(true);
    };
    const guardUnload = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ""; };
    window.addEventListener("wiseeff:settings-before-leave", guardLeave);
    window.addEventListener("beforeunload", guardUnload);
    return () => {
      window.removeEventListener("wiseeff:settings-before-leave", guardLeave);
      window.removeEventListener("beforeunload", guardUnload);
      leaveDecision.current?.resolve(false);
      leaveDecision.current = null;
    };
  }, [open, dirty, busy]);
  const refreshEvidence = async () => {
    if (!onRefreshEvidence || busy) return;
    setConfirmOpen(false);
    setRefreshing(true);
    setRefreshError("");
    try {
      await onRefreshEvidence();
      if (!aliasChanged) setAliasDraft(undefined);
      gateRef.current.reset();
      setWriteFailure(undefined);
      setReplacementRefresh((value) => value + 1);
      setEvidenceRefreshed(true);
    } catch (error) {
      setRefreshError(presentError(error, "证据刷新失败，请重试。"));
    } finally { setRefreshing(false); }
  };

  const choice: PlacementChoice =
    placementMode === "use-default"
      ? { mode: "use-default" }
      : { mode: "choose-parent", parentPlacementId, displayName };
  const placementReady =
    choice.mode === "use-default" ||
    (choice.parentPlacementId.trim().length > 0 && choice.displayName.trim().length > 0);
  const destinationReady = initializing
    ? newDestinationParents.some((option) => option.id === newParentId) && Boolean(newModuleName.trim())
    : moduleTargets === undefined || moduleOptions.some((option) => option.id === destinationModuleId);
  const selectedDestinationName =
    (initializing ? `${newDestinationParents.find((option) => option.id === newParentId)?.displayName ?? "未选择业务分类"} / ${newModuleName.trim() || "未填写模块名称"}` : moduleOptions.find((option) => option.id === destinationModuleId)?.displayName) ??
    (destinationModuleId || "未选择目标模块");
  const title = displayAliasOnly ? `编辑节点展示别名：${subjectName}` :
    intent === "register-subject" ? governanceCopy.registerTitle : governanceCopy.placementTitle;
  const readyToConfirm = (!aliasChanged || (aliasValid && Boolean(aliasUpdate?.registrationEtag))) &&
    (aliasOnly || (!displayAliasOnly && placementReady && destinationReady && replacementReady));
  const confirmTitle =
    aliasOnly ? "确认修改展示别名" : replacing ? "确认替换归属" : intent === "register-subject" ? governanceCopy.confirmRegisterTitle : governanceCopy.confirmPlacementTitle;
  const confirmLabel =
    aliasOnly || replacing ? confirmTitle : intent === "register-subject" ? governanceCopy.confirmRegister : governanceCopy.confirmPlacement;

  const submit = async () => {
    if (!allowed || !readyToConfirm || busy || writeFailure?.kind === "conflict" ||
      (replacing && confirmedReplacement !== replacementEvidence)) {
      return;
    }
    let ownsSubmission = false;
    try {
      const prepared = gateRef.current.begin({
        actor,
        action: intent,
        state: domainState,
        catalogReleaseId,
        ifMatch,
        draftFingerprint: fingerprintGovernanceDraft({ intent, choice, reason, destinationModuleId, newParentId, newModuleName, replacementEvidence, aliasUpdate }),
        createIdempotencyKey
      });
      if (prepared.status !== "ready") {
        return;
      }
      ownsSubmission = true;
      setPending(true);
      const placement = placementIntentFromChoice(choice);
      const destination = initializing ? { newDestination: { parentModuleId: newParentId, name: newModuleName.trim() } } : destinationModuleId.trim()
        ? { destinationModuleId: destinationModuleId.trim() }
        : {};
      if (intent === "register-subject") {
        await repository.createRegistration(
          organizationId,
          // Pass the exact selected canonical module identity to the owner.
          withOptionalReason({ subjectId, placement, ...destination }, reason),
          prepared.context
        );
      } else if (registrationId) {
        await repository.updatePlacement(
          organizationId,
          registrationId,
          aliasOnly && aliasUpdate ? { displayAlias: aliasUpdate } : {
            placement, ...destination, ...(aliasUpdate ? { displayAlias: aliasUpdate } : {}),
            ...(replacing && replacementEvidence ? { replacement: {
            registrationId: replacementEvidence.registrationId,
            placementEtag: replacementEvidence.placementEtag,
            registrationEtag: replacementEvidence.registrationEtag,
            reason: reason.trim()
          } } : {}) },
          {
            catalogReleaseId: prepared.context.catalogReleaseId,
            idempotencyKey: prepared.context.idempotencyKey,
            ifMatch: "ifMatch" in prepared.context ? prepared.context.ifMatch : ""
          }
        );
      } else {
        gateRef.current.fail();
        setPending(false);
        return;
      }
      gateRef.current.succeed();
      setConfirmOpen(false);
      onCompleted?.();
      onOpenChange(false);
    } catch (error) {
      gateRef.current.fail();
      setWriteFailure(catalogStateFromFailure(error));
      setConfirmOpen(false);
    } finally {
      if (ownsSubmission) setPending(false);
    }
  };

  return (
    <>
      <ModalDialog
        open={open}
        onDismiss={busy ? undefined : requestClose}
        className="confirm-dialog governance-confirm-dialog registration-dialog"
        backdropClassName="param-admin-modal-backdrop"
        describedBy
      >
        {({ titleId, descriptionId }) => (
          <>
            {editor ? <div className="grid gap-4"><h2 id={titleId}>{editor.title}</h2>{editor.renderNavigation(requestLeave, busy)}</div>
              : <h2 id={titleId}>{title}</h2>}
            <div className="confirm-dialog__scroll" id={editor ? "subject-editor-panel" : undefined} role={editor ? "tabpanel" : undefined} aria-label={editor ? "归属" : undefined}>
              <div id={descriptionId} className="governance-confirm-dialog__body">
                {actor === "org-admin" || actor === "platform-admin" ? (
                  <fieldset className="registration-dialog-fields" disabled={inputDisabled}>
                    {displayAlias ? <label>
                      展示别名
                      <Input aria-label="展示别名" aria-describedby={aliasHintId} aria-invalid={aliasChanged && !aliasValid}
                        placeholder={subjectName} value={aliasValue} readOnly={!displayAlias.registrationEtag}
                        onChange={(event) => setAliasDraft(event.target.value)} />
                      <span id={aliasHintId} className="muted">{!displayAlias.registrationEtag ? "无法读取登记版本，请关闭编辑窗口后重试。" :
                        aliasChanged && !aliasValid ? "请输入最多 128 个字符的展示别名。" : "仅当前组织可见。留空使用规范名称。"}</span>
                    </label> : null}
                    {displayAliasOnly ? <p>业务归属随所属驱动，识别继续使用规范标识及有效匹配规则。</p> : <>
                    {!showModulePicker && !initializing ? (
                      <fieldset>
                        <legend>{governanceCopy.placementMode}</legend>
                        <label>
                          <input
                            type="radio"
                            name="catalog-placement-mode"
                            checked={placementMode === "use-default"}
                            onChange={() => setPlacementMode("use-default")}
                          />
                          {governanceCopy.useDefaultPlacement}
                        </label>
                        {placementOptions.length > 0 ? (
                          <label>
                            <input
                              type="radio"
                              name="catalog-placement-mode"
                              checked={placementMode === "choose-parent"}
                              onChange={() => setPlacementMode("choose-parent")}
                            />
                            {governanceCopy.chooseParentPlacement}
                          </label>
                        ) : null}
                      </fieldset>
                    ) : null}
                    {placementMode === "choose-parent" ? (
                      <>
                        <label>
                          {governanceCopy.parentPlacement}
                          <SelectControl
                            ariaLabel={governanceCopy.parentPlacement}
                            disabled={inputDisabled}
                            value={parentPlacementId}
                            onValueChange={(value) => {
                              const nextId = value;
                              setParentPlacementId(nextId);
                              const option = placementOptions.find((item) => item.id === nextId);
                              if (option) {
                                setDisplayName(option.displayName);
                              }
                            }}
                            options={placementOptions.map((option) => ({ value: option.id, label: option.displayName }))}
                          />
                        </label>
                        <label>
                          {governanceCopy.placementDisplayName}
                          <Input
                            aria-label={governanceCopy.placementDisplayName}
                            value={displayName}
                            onChange={(event) => setDisplayName(event.target.value)}
                          />
                        </label>
                      </>
                    ) : null}
                    {newDestinationParents.length > 0 ? <label>
                      归属方式
                      <SelectControl ariaLabel="归属方式" value={initializing ? "new" : "existing"} disabled={inputDisabled}
                        onValueChange={(value) => { setCreateNew(value === "new"); setConfirmOpen(false); }}
                        options={[{ value: "existing", label: "选择业务分类" }, { value: "new", label: "新建业务分类" }]} />
                    </label> : null}
                    {showModulePicker && !initializing ? (
                      <label>
                        目标模块
                        <SelectControl
                          ariaLabel="目标模块"
                          disabled={inputDisabled || moduleOptions.length === 0}
                          value={destinationModuleId}
                          onValueChange={(value) => { setDestinationDraft(value === initialDestinationModuleId ? undefined : value); setConfirmOpen(false); setAcceptedReplacement(null); }}
                          options={[{ value: "", label: moduleOptions.length ? "请选择目标模块" : "暂无可选目标模块" }, ...moduleOptions.map((option) => ({
                            value: option.id,
                            label: `${option.displayName}${option.impactSummary ? ` · ${option.impactSummary}` : ""}`
                          }))]}
                        />
                      </label>
                    ) : null}
                    {initializing ? <>
                      <p>选择上级分类并命名，确认后将新建业务分类。</p>
                      <label>业务分类<SelectControl ariaLabel="新模块业务分类" value={newParentId} disabled={inputDisabled}
                        onValueChange={setNewParentId} options={[{ value: "", label: "请选择业务分类" }, ...newDestinationParents.map((option) => ({ value: option.id, label: option.displayName }))]} /></label>
                      <label>模块名称<Input aria-label="新模块名称" value={newModuleName} maxLength={120} onChange={(event) => setNewModuleName(event.target.value)} /></label>
                    </> : null}
                    {subjectImpact ? (
                      <section className="registration-dialog__summary" aria-label="当前主体与去向" role="status">
                        <h3>当前主体 <strong>{subjectName}</strong></h3>
                        <p>
                          {subjectImpact.activeDefinitionCount} 个有效定义、
                          {subjectImpact.bindingCount === null ? "参数绑定数量暂不可用" : `${subjectImpact.bindingCount} 个参数绑定`}、
                          {subjectImpact.projectCount === null ? "项目数量暂不可用" : `${subjectImpact.projectCount} 个项目`}
                          {subjectImpact.childCount ? `，含 ${subjectImpact.childCount} 个子节点` : ""}
                        </p>
                        {intent === "register-subject" && subjectImpact.childCount ? <p>子节点将随驱动一同登记。</p> : null}
                        <dl className="registration-dialog__placement">
                          {intent === "update-placement" ? <div><dt>当前归属</dt><dd>{currentModuleName ?? "当前归属"}</dd></div> : null}
                          {!aliasOnly ? <div><dt>{intent === "update-placement" ? "调整至" : "登记至"}</dt><dd>{selectedDestinationName}</dd></div> : null}
                        </dl>
                        {!replacing ? <p>{aliasOnly ? "本次仅修改展示别名。" : "仅调整归属，不改参数值。"}</p> : null}
                      </section>
                    ) : null}
                    {replacing ? <section className="registration-dialog__replacement" aria-label="替换归属影响">
                      <h3>目标模块已有归属</h3>
                      <p>原主体 <strong>{occupant?.displayName}</strong>{replacementEvidence ? `（${replacementEvidence.status === "retired" ? "已停用" : "有效"}）` : null}</p>
                      {replacementPreview.state?.status === "loading" ? <p role="status">正在读取目标主体的归属与影响…</p> : null}
                      {replacementPreview.state?.status === "error" ? <p role="alert">{replacementPreview.state.message}</p> : null}
                      {replacementEvidence ? <p role="status">
                        {occupant?.activeDefinitionCount == null ? "有效定义数量暂不可用" : `${occupant.activeDefinitionCount} 个有效定义`}、
                        {replacementEvidence.bindingCount} 个参数绑定、{replacementEvidence.projectCount} 个项目。
                      </p> : null}
                      <p>替换后，原主体将置为“未分配模块”；当前主体原有模块（如有）将空出，不会自动互换。</p>
                      <p>双方的登记、参数值与历史均保留。</p>
                      {!sourceImpactReady ? <p role="alert">缺少当前主体的影响数据，请刷新双方归属后重试。</p> : null}
                      {replacementPreview.state?.status === "error" ? <button type="button" className="button subtle sm" disabled={busy}
                        onClick={() => setReplacementRefresh((value) => value + 1)}>重试读取替换影响</button> : null}
                      <label className="governance-confirm-dialog__acknowledge"><input type="checkbox" checked={replacementAccepted} disabled={!replacementEvidence || busy || !sourceImpactReady}
                        onChange={(event) => setAcceptedReplacement(event.target.checked ? replacementEvidence : null)} />替换目标模块原有归属，并将原主体置为未分配模块</label>
                    </section> : null}
                    {intent === "register-subject" || replacing ? (
                      <label>
                        {replacing ? "替换原因" : governanceCopy.reason}
                        <Textarea
                          aria-label={replacing ? "替换原因" : governanceCopy.reason}
                          rows={3}
                          className="resize-y"
                          required={replacing}
                          maxLength={replacing ? 1000 : undefined}
                          value={reason}
                          onChange={(event) => setReason(event.target.value)}
                        />
                      </label>
                    ) : null}
                    </>}
                  </fieldset>
                ) : (
                  <p>{governanceCopy.agentReadOnly}</p>
                )}
                {(actor === "org-admin" || actor === "platform-admin") && !allowed && !refreshing ? <p role="status">当前目录状态暂不允许修改，请刷新证据后重试。</p> : null}
                {writeFailure ? (
                  <p
                    className="governance-confirm-dialog__error"
                    role="alert"
                    data-preserve-input={writeFailure.kind === "conflict" ? "true" : undefined}
                    data-silent-retry="false"
                  >
                    {governanceFailureMessage(writeFailure)}
                  </p>
                ) : null}
                {refreshError ? <p role="alert" className="governance-confirm-dialog__error">{refreshError}</p> : null}
                {refreshing ? <p role="status">正在刷新当前归属与影响数据…</p> : evidenceRefreshed ? <p role="status">证据已刷新，请重新核对归属与影响并确认。</p> : null}
              </div>
            </div>
            <div className="dialog-actions">
              <button
                className="button subtle"
                type="button"
                disabled={busy}
                onClick={requestClose}
              >
                取消
              </button>
              {allowed ? (
                <button
                  className="button primary"
                  type="button"
                  disabled={busy || !readyToConfirm || writeFailure?.kind === "conflict"}
                  onClick={() => { setConfirmedReplacement(replacementEvidence); setConfirmOpen(true); }}
                >
                  {governanceCopy.continueConfirm}
                </button>
              ) : null}
              {writeFailure && onRefreshEvidence ? (
                <button
                  className="button ghost"
                  type="button"
                  disabled={busy}
                  onClick={() => void refreshEvidence()}
                >
                  {governanceCopy.refreshEvidence}
                </button>
              ) : null}
            </div>
          </>
        )}
      </ModalDialog>
      <ConfirmDialog
        open={open && confirmOpen && allowed && readyToConfirm && (!replacing || confirmedReplacement === replacementEvidence)}
        title={confirmTitle}
        description={
          <div>{aliasUpdate && displayAlias ? <>
            <p>当前展示名称：{displayAlias.value || subjectName}</p>
            <p>{aliasUpdate.value === null ? `清除展示别名，使用规范名称 ${subjectName}。` : `新展示别名：${aliasUpdate.value}`}</p>
          </> : null}
          {aliasOnly ? null : <p>
            {initializing ? `新建目标模块并登记：${selectedDestinationName}` : destinationModuleId.trim()
              ? `目标模块：${selectedDestinationName}`
              : choice.mode === "use-default"
                ? governanceCopy.useDefaultPlacement
                : `${governanceCopy.chooseParentPlacement}：${choice.displayName}`}
          </p>}{replacing && replacementEvidence ? <>
            <p>当前主体 {subjectName}：{currentModuleName ?? "当前归属"} → {selectedDestinationName}。
              {subjectImpact?.bindingCount} 个参数绑定，涉及 {subjectImpact?.projectCount} 个项目。</p>
            <p>原主体 {occupant?.displayName}：{selectedDestinationName} → 未分配模块。
              {replacementEvidence.bindingCount} 个参数绑定，涉及 {replacementEvidence.projectCount} 个项目。登记、参数值与历史保留。</p>
            <p>替换原因：{reason.trim()}</p>
          </> : null}</div>
        }
        confirmLabel={confirmLabel}
        pending={pending}
        pendingLabel={governanceCopy.pending}
        acknowledgement={aliasOnly ? "我已确认展示别名" : replacing ? "我已确认双方归属与影响，原主体将置为未分配模块，参数值与历史保留" : governanceCopy.registerAck}
        error={writeFailure ? governanceFailureMessage(writeFailure) : ""}
        onConfirm={() => void submit()}
        onCancel={() => setConfirmOpen(false)}
      />
      <ConfirmDialog open={leaveOpen} title="放弃未保存的归属修改？" description="关闭将丢失本次未保存的修改。"
        confirmLabel="放弃修改" cancelLabel="继续编辑" onConfirm={() => finishLeave(true)} onCancel={() => finishLeave(false)} />
    </>
  );
}

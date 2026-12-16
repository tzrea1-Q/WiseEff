import { useScopeChanged } from "@/hooks/useScopeKey";
import { Input } from "antd";
import { useState } from "react";
import { DesignProvider } from "@/components/design-system/DesignProvider";
import { FormDialog } from "@/components/design-system/FormDialog";
import { SelectControl } from "@/components/common/SelectControl";
import {
  EDITABLE_PROJECT_STATUSES,
  PROJECT_ADMIN_STATUS_LABELS,
  isEditableProjectStatus
} from "@/parameterAdminProjects";

type ProjectAdminFormDialogProps = {
  open: boolean;
  mode: "create" | "edit";
  initialName?: string;
  initialCode?: string;
  initialProjectId?: string;
  initialStatus?: string;
  loading?: boolean;
  error?: string;
  onClose: () => void;
  onSubmit: (input: { name: string; code: string; status?: string }) => void | Promise<void>;
};

export function ProjectAdminFormDialog({
  open,
  mode,
  initialName = "",
  initialCode = "",
  initialProjectId = "",
  initialStatus = "",
  loading = false,
  error = "",
  onClose,
  onSubmit
}: ProjectAdminFormDialogProps) {
  const statusEditable = mode === "edit" && isEditableProjectStatus(initialStatus);
  const [name, setName] = useState(initialName);
  const [code, setCode] = useState(initialCode);
  const [status, setStatus] = useState<string>(statusEditable ? initialStatus : "initialized");

  if (useScopeChanged(open, mode, initialProjectId, initialName, initialCode, initialStatus) && open) {
    setName(initialName);
    setCode(initialCode);
    setStatus(statusEditable ? initialStatus : "initialized");
  }

  const title = mode === "create" ? "新建项目" : "编辑项目详情";
  const description =
    mode === "create"
      ? "维护项目名称与代号，后续可在参数库中继续配置模块和参数。"
      : "修改项目名称、代号与状态。保存后项目详情与列表会同步更新。";
  const readOnlyStatusLabel = initialStatus ? PROJECT_ADMIN_STATUS_LABELS[initialStatus] ?? initialStatus : "";
  const isDirty =
    mode === "create" ||
    name.trim() !== initialName.trim() ||
    code.trim().toUpperCase() !== initialCode.trim().toUpperCase() ||
    (statusEditable && status !== initialStatus);
  const canSubmit = Boolean(name.trim() && code.trim());

  return (
    <DesignProvider>
      <FormDialog
        open={open}
        title={title}
        description={description}
        saving={loading}
        dismissLabel="取消"
        onDismiss={onClose}
        submit={{
          label: mode === "create" ? "创建项目" : isDirty ? "保存修改" : "完成",
          pendingLabel: "保存中…",
          disabled: isDirty && !canSubmit,
          onSubmit: async () => {
            if (!isDirty) { onClose(); return; }
            await onSubmit({
              name: name.trim(),
              code: code.trim().toUpperCase(),
              status: statusEditable ? status : undefined
            });
          }
        }}
      >
        <div className="project-admin-form-grid">
          {mode === "edit" && initialProjectId ? (
            <label>
              <span>项目 ID</span>
              <Input value={initialProjectId} readOnly aria-readonly="true" className="mono" />
            </label>
          ) : null}
          {statusEditable ? (
            <label>
              <span>项目状态</span>
              <SelectControl
                ariaLabel="项目状态"
                className="project-admin-form-select"
                value={status}
                onValueChange={setStatus}
                disabled={loading}
                options={EDITABLE_PROJECT_STATUSES.map((value) => ({ value, label: PROJECT_ADMIN_STATUS_LABELS[value] }))}
              />
            </label>
          ) : mode === "edit" && readOnlyStatusLabel ? (
            <label>
              <span>项目状态</span>
              <Input value={readOnlyStatusLabel} readOnly aria-readonly="true" />
            </label>
          ) : null}
          <label>
            <span>项目名称</span>
            <Input value={name} onChange={(event) => setName(event.target.value)} required maxLength={80} disabled={loading} />
          </label>
          <label>
            <span>项目代号</span>
            <Input value={code} onChange={(event) => setCode(event.target.value.toUpperCase())} required maxLength={16} disabled={loading} />
          </label>
          {error ? (
            <p className="project-admin-form-error" role="alert">
              {error}
            </p>
          ) : null}
        </div>
      </FormDialog>
    </DesignProvider>
  );
}

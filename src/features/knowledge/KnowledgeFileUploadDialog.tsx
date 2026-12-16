import { Button, Input } from "antd";
import { DesignProvider } from "@/components/design-system/DesignProvider";
import { actionStyle } from "@/components/design-system/actionStyle";
import { FilePicker } from "@/components/common/FileDropZone";
import { useState } from "react";

import { KnowledgeRevisionConflictError } from "@/application/ports/KnowledgeRepository";
import { KNOWLEDGE_MARKDOWN_CHARACTER_LIMIT, KNOWLEDGE_TITLE_CHARACTER_LIMIT, KNOWLEDGE_TAG_LIMIT, KNOWLEDGE_TAG_CHARACTER_LIMIT } from "@/domain/knowledge/limits";
import type { KnowledgeEntry } from "@/domain/knowledge/types";
import { presentError } from "@/infrastructure/http/presentError";
import { ModalDialog } from "@/components/common/ModalDialog";
import { SettingsLeaveGuard } from "@/components/layout/SettingsFormPage";
import { requestSettingsLeave } from "@/application/settingsFormNavigation";
import { parseTagsInput } from "./KnowledgeEntryEditorDialog";

export type KnowledgeFileUploadSubmit = {
  title: string;
  tags: string[];
  file?: File;
  expectedHeadRevisionNumber?: number;
};

export type KnowledgeFileUploadDialogProps = {
  open: boolean;
  /** null uploads a new document; an entry edits metadata and optionally replaces its binary. */
  entry: KnowledgeEntry | null;
  onSubmit: (input: KnowledgeFileUploadSubmit) => Promise<void>;
  readOnly?: boolean;
  onClose: () => void;
};

const ACCEPTED = ".pdf,.docx,.doc,.txt,.md";

/** The server chooses the new entry's content form; existing file entries keep their form. */
export function KnowledgeFileUploadDialog(props: KnowledgeFileUploadDialogProps) {
  return props.open ? <FileUpload key={JSON.stringify([props.entry?.id, props.entry?.headRevisionNumber])} {...props} /> : null;
}

function FileUpload({ open, entry, onSubmit, onClose, readOnly = false }: KnowledgeFileUploadDialogProps) {
  const requestClose = () => { const decision = requestSettingsLeave(); if (decision instanceof Promise) void decision.then((allowed) => { if (allowed) onClose(); }); else if (decision) onClose(); };
  const [title, setTitle] = useState(entry?.title ?? "");
  const [tagsText, setTagsText] = useState(() => entry?.tags.join(", ") ?? "");
  const [file, setFile] = useState<File | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");

  const submit = async () => {
    if (pending || readOnly) return;
    if (!entry && !title.trim()) {
      setError("请填写条目标题。");
      return;
    }
    if (!entry && !file) {
      setError("请选择要上传的文件。");
      return;
    }
    const tags = parseTagsInput(tagsText);
    if (title.trim().length > KNOWLEDGE_TITLE_CHARACTER_LIMIT) {
      setError(`标题不能超过 ${KNOWLEDGE_TITLE_CHARACTER_LIMIT} 个字符。`); return;
    }
    if (tags.length > KNOWLEDGE_TAG_LIMIT || tags.some((tag) => tag.length > KNOWLEDGE_TAG_CHARACTER_LIMIT)) {
      setError(`最多 ${KNOWLEDGE_TAG_LIMIT} 个标签，每个标签不超过 ${KNOWLEDGE_TAG_CHARACTER_LIMIT} 个字符。`); return;
    }
    setPending(true);
    setError("");
    try {
      await onSubmit({
        title: title.trim() || entry?.title || file?.name || "",
        tags,
        ...(file ? { file } : {}),
        ...(entry ? { expectedHeadRevisionNumber: entry.headRevisionNumber } : {})
      });
      onClose();
    } catch (submitError) {
      if (submitError instanceof KnowledgeRevisionConflictError) {
        setError(
          `保存冲突：条目已被更新到修订 #${submitError.currentHeadRevisionNumber}，请刷新后重试。`
        );
      } else {
        setError(presentError(submitError, "保存失败，请稍后重试。"));
      }
    } finally {
      setPending(false);
    }
  };

  return (
    <DesignProvider><SettingsLeaveGuard dirty={open && (file !== null || title !== (entry?.title ?? "") || tagsText !== (entry?.tags.join(", ") ?? ""))} saving={pending} />
    <ModalDialog
      open={open}
      onDismiss={pending ? undefined : requestClose}
      className="knowledge-upload-dialog flex w-[min(560px,calc(100vw-48px))] flex-col gap-4 rounded-xl bg-card p-5 shadow-xl"
      backdropClassName="knowledge-modal-backdrop"
      describedBy
    >
      {({ titleId, descriptionId }) => (
        <>
          <div>
            <h2 id={titleId} className="text-base font-semibold text-foreground">
              {entry ? "编辑" : "上传文件条目"}
            </h2>
            <p id={descriptionId} className="mt-0.5 text-xs text-muted-foreground">
              {entry
                ? "保存会生成新修订；替换文件时，旧文件保留在历史修订中。"
                : `Markdown（.md）和纯文本（.txt）创建可编辑草稿，须为 UTF-8 编码且正文不超过 ${KNOWLEDGE_MARKDOWN_CHARACTER_LIMIT.toLocaleString("en-US")} 字符；PDF、Word 保留为文件条目。`}
            </p>
          </div>

          <label className="flex flex-col gap-1 text-xs text-muted-foreground">
            条目标题
            <Input
              aria-label="条目标题"
              maxLength={KNOWLEDGE_TITLE_CHARACTER_LIMIT}
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              placeholder={entry ? entry.title : "如：MT5788 无线充手册"}
              readOnly={readOnly}
              disabled={pending}
            />
          </label>

          <label className="flex flex-col gap-1 text-xs text-muted-foreground">
            标签（逗号分隔）
            <Input
              aria-label="标签（逗号分隔）"
              value={tagsText}
              onChange={(event) => setTagsText(event.target.value)}
              placeholder="如：project-aurora，硬件手册"
              readOnly={readOnly}
              disabled={pending}
            />
          </label>

          <label className="flex flex-col gap-1 text-xs text-muted-foreground">
            {entry ? "替换文件（可选）" : "文件"}
            <FilePicker visible disabled={pending || readOnly}
              aria-label={entry ? "替换文件（可选）" : "选择文件"}
              accept={ACCEPTED}
              onChange={(event) => setFile(event.target.files?.[0] ?? null)}
              className="rounded-md border border-border bg-background p-2 text-sm text-foreground file:mr-3 file:rounded-md file:border-0 file:bg-muted file:px-3 file:py-1.5 file:text-xs"
            />
          </label>

          {error ? (
            <p className="rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive" role="alert">
              {error}
            </p>
          ) : null}

          <div className="flex flex-wrap items-center justify-end gap-2">
            {readOnly ? <span className="mr-auto text-sm text-muted-foreground" role="status">编辑权限已失效，当前输入已保留，无法保存。</span> : null}
            <Button {...actionStyle("outline", "sm")} htmlType="button" onClick={requestClose} disabled={pending}>
              取消
            </Button>
            <Button {...actionStyle("primary", "sm")} htmlType="button" onClick={() => void submit()} disabled={pending || readOnly} aria-busy={pending || undefined}>
              {pending ? "保存中…" : entry ? "保存" : "上传并创建草稿"}
            </Button>
          </div>
        </>
      )}
    </ModalDialog></DesignProvider>
  );
}

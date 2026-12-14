import { Button } from "antd";
import { DesignProvider } from "@/components/design-system/DesignProvider";
import { actionStyle } from "@/components/design-system/actionStyle";
import {
  DTS_SERVER_PARSE_HINT,
  shouldUseServerDtsParse
} from "@/application/parameters/import/buildImportReviewMetadata";
import { ClipboardPaste } from "lucide-react";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import type { Project } from "@/domain/prototype/types";
import { FileDropZone } from "@/components/common/FileDropZone";
import { PasteImportContentDialog } from "./PasteImportContentDialog";
import { ProjectSelectControl } from "@/components/common/ProjectTree";

export const IMPORT_SOURCE_FILE_ACCEPT = ".xlsx,.csv,.json,.dts,.dtsi,.txt";

export type StepSourceAndProjectSourceInput = {
  name: string;
  text: string;
  bytes: Uint8Array | null;
  sourceFromFile: boolean;
};

export type StepSourceAndProjectProps = {
  projects: Project[];
  targetProjectId: string;
  onTargetProjectChange: (projectId: string) => void;
  onCreateProject: () => void;
  sourceName: string;
  sourceText: string;
  sourceBytes: Uint8Array | null;
  sourceFromFile: boolean;
  onSourceChange: (input: StepSourceAndProjectSourceInput) => void;
  onDownloadTemplate: () => void;
  onNext: () => void;
  pending?: boolean;
};

export function StepSourceAndProject({
  projects,
  targetProjectId,
  onTargetProjectChange,
  onCreateProject,
  sourceName,
  sourceText,
  sourceBytes,
  sourceFromFile,
  onSourceChange,
  onDownloadTemplate,
  onNext,
  pending = false
}: StepSourceAndProjectProps) {
  const projectControlId = useId();
  const readStatusId = useId();
  const activeReader = useRef<FileReader | null>(null);
  const [fileRead, setFileRead] = useState<{ status: "reading" | "failed"; name: string } | null>(null);
  const cancelFileRead = useCallback(() => {
    const previous = activeReader.current;
    activeReader.current = null;
    previous?.abort();
  }, []);

  useEffect(() => cancelFileRead, [cancelFileRead]);

  const [pasteDialogOpen, setPasteDialogOpen] = useState(false);
  const hasUploadedFile = sourceFromFile && Boolean(sourceName);
  const hasPastedContent = !sourceFromFile && sourceText.trim().length > 0;
  const uploadedTextLength = sourceFromFile ? sourceText.trim().length : 0;

  const handleFileChange = (file: File | undefined) => {
    if (!file || pending) {
      return;
    }
    cancelFileRead();
    // Commit the replacement only after a successful read. The original remains recoverable.
    const reader = new FileReader();
    activeReader.current = reader;
    setFileRead({ status: "reading", name: file.name });

    const fail = () => {
      if (activeReader.current !== reader) return;
      activeReader.current = null;
      setFileRead({ status: "failed", name: file.name });
    };
    reader.onerror = fail;
    reader.onabort = fail;
    reader.onload = () => {
      if (activeReader.current !== reader) return;
      const result = reader.result;
      if (!(result instanceof ArrayBuffer)) {
        fail();
        return;
      }
      const bytes = new Uint8Array(result);
      const isXlsx = file.name.toLowerCase().endsWith(".xlsx") ||
        (bytes.length >= 2 && bytes[0] === 0x50 && bytes[1] === 0x4b);
      let text = "";
      try {
        if (!isXlsx) text = new TextDecoder().decode(bytes);
      } catch {
        fail();
        return;
      }
      activeReader.current = null;
      setFileRead(null);
      onSourceChange({ name: file.name, text, bytes: isXlsx ? bytes : null, sourceFromFile: true });
    };
    try {
      reader.readAsArrayBuffer(file);
    } catch {
      fail();
    }
  };

  const handlePasteChange = (value: string) => {
    cancelFileRead();
    setFileRead(null);
    onSourceChange({
      name: value.trim() ? "pasted-import.txt" : "",
      text: value,
      bytes: null,
      sourceFromFile: false
    });
  };

  const openPasteDialog = () => {
    cancelFileRead();
    setFileRead(null);
    setPasteDialogOpen(true);
  };

  const clearPastedContent = () => {
    handlePasteChange("");
  };

  const canProceed = !fileRead && Boolean(targetProjectId) && (sourceText.trim().length > 0 || Boolean(sourceBytes));
  const contentByteLength =
    sourceBytes?.byteLength ?? (sourceText ? new TextEncoder().encode(sourceText).byteLength : 0);
  const showServerParseHint =
    Boolean(sourceName.toLowerCase().match(/\.dtsi?$/)) ||
    sourceText.includes("/dts-v1/") ||
    sourceText.includes("/{");
  const needsServerParse = showServerParseHint && shouldUseServerDtsParse(contentByteLength);

  return (
    <DesignProvider><section className="parameter-import-wizard-step" aria-label="选择来源与目标项目">
      <div className="parameter-import-wizard-grid">
        <label htmlFor={projectControlId}>
          <span>目标项目</span>
          <ProjectSelectControl id={projectControlId} ariaLabel="目标项目" value={targetProjectId} onValueChange={onTargetProjectChange} options={[
            { value: "", label: "请选择目标项目", disabled: true },
            ...projects.map((project) => ({ value: project.id, platformNames: project.platformNames, label: `${project.name}（${project.code}）` }))
          ]} />
        </label>
        <div className="parameter-import-wizard-new-project">
          <Button {...actionStyle("outline")} htmlType="button" disabled={pending} onClick={onCreateProject}>
            + 新建项目
          </Button>
        </div>
        <div className="parameter-import-wizard-sources">
        <div className="parameter-import-wizard-file-field">
          <span>导入文件</span>
          <FileDropZone
            label={hasUploadedFile ? "更换导入文件" : "选择导入文件"}
            accept={IMPORT_SOURCE_FILE_ACCEPT}
            disabled={pending}
            invalid={fileRead?.status === "failed"}
            describedBy={fileRead ? readStatusId : undefined}
            hint={hasUploadedFile
              ? sourceName + (uploadedTextLength ? ` · ${uploadedTextLength} 个字符` : "")
              : "支持 .xlsx、.csv、.json、.dts、.dtsi、.txt"}
            onSelect={([file]) => handleFileChange(file)}
            onRemove={() => handlePasteChange("")}
          />
          {fileRead?.status === "reading" ? (
            <p id={readStatusId} role="status" className="parameter-import-wizard-empty-hint">正在读取 {fileRead.name}…</p>
          ) : fileRead ? (
            <p id={readStatusId} role="alert" className="parameter-import-wizard-errors">
              无法读取 {fileRead.name}，请重新选择文件或粘贴导入内容。
            </p>
          ) : null}
          {fileRead?.status === "failed" && (hasPastedContent || hasUploadedFile) ? (
            <Button {...actionStyle("outline", "sm")} htmlType="button" disabled={pending} onClick={() => setFileRead(null)}>
              继续使用原内容
            </Button>
          ) : null}
        </div>
        <div className="parameter-import-wizard-paste-field">
          <span>粘贴导入内容（可选）</span>
          {hasPastedContent ? (
            <div className="parameter-import-wizard-paste-summary">
              <div className="parameter-import-wizard-paste-summary__copy">
                <ClipboardPaste size={18} aria-hidden="true" />
                <div>
                  <strong>已粘贴导入内容</strong>
                  <span>{sourceText.trim().length} 个字符</span>
                </div>
              </div>
              <div className="parameter-import-wizard-paste-summary__actions">
                <Button {...actionStyle("outline")} htmlType="button" disabled={pending} onClick={openPasteDialog}>
                  编辑
                </Button>
                <Button {...actionStyle("outline")} htmlType="button" disabled={pending} onClick={clearPastedContent}>
                  清除
                </Button>
              </div>
            </div>
          ) : (
            <Button
              {...actionStyle("outline")}
              htmlType="button"
              className="parameter-import-wizard-paste-entry"
              aria-label="粘贴 JSON / CSV / DTS 内容"
              disabled={pending}
              onClick={openPasteDialog}
            >
              <ClipboardPaste size={22} strokeWidth={2} aria-hidden="true" />
              <strong className="parameter-import-wizard-paste-entry__title">粘贴 JSON / CSV / DTS 内容</strong>
              <span className="parameter-import-wizard-paste-entry__hint">适合小段文本或剪贴板内容</span>
            </Button>
          )}
        </div>
        </div>
      </div>
      <PasteImportContentDialog
        open={pasteDialogOpen}
        initialValue={sourceFromFile ? "" : sourceText}
        onClose={() => setPasteDialogOpen(false)}
        onConfirm={(value) => {
          handlePasteChange(value);
          setPasteDialogOpen(false);
        }}
      />
      {needsServerParse ? (
        <p className="parameter-import-wizard-server-parse-hint" role="status">
          文件超过 2MB，{DTS_SERVER_PARSE_HINT}（完整 DTS 不会在本地伪解析）。
        </p>
      ) : showServerParseHint && contentByteLength > 0 ? (
        <p className="parameter-import-wizard-server-parse-hint" role="status">
          完整 DTS {DTS_SERVER_PARSE_HINT}，以保持与服务端 CST 一致。
        </p>
      ) : null}
      <div className="dialog-actions">
        <Button {...actionStyle("outline")} htmlType="button" onClick={onDownloadTemplate}>
          下载导入模板
        </Button>
        <Button {...actionStyle("primary")} htmlType="button" disabled={pending || !canProceed}
          onClick={() => { if (!activeReader.current) onNext(); }}>
          {pending ? "正在解析…" : "下一步"}
        </Button>
      </div>
      {pending ? <p role="status">正在解析来源并匹配项目参数，请稍候。</p> : null}
    </section></DesignProvider>
  );
}

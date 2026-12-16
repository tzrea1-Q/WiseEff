import { useScopeChanged, useScopeKey } from "@/hooks/useScopeKey";
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { ArrowLeft, Edit3, ExternalLink, MessageSquarePlus, Paperclip, RefreshCw, RotateCcw, Send, Trash2 } from "lucide-react";
import type { ProductFeedbackRepository } from "@/application/ports/ProductFeedbackRepository";
import type { SettingsLeaveRequest } from "@/application/settingsFormNavigation";
import type { ProductFeedback } from "@/domain/productFeedback/types";
import { productFeedbackTypeLabels } from "@/domain/productFeedback/types";
import { Button, Input } from "antd";
import { DesignProvider } from "@/components/design-system/DesignProvider";
import { actionStyle } from "@/components/design-system/actionStyle";
import { FilePicker } from "@/components/common/FileDropZone";
import { ConfirmDialog } from "@/components/common/ConfirmDialog";
import { SearchField } from "@/components/common/SearchField";
import { SelectControl } from "@/components/common/SelectControl";
import { presentError } from "@/infrastructure/http/presentError";
import { formatAbsolute, formatRelativeOrAbsolute } from "@/domain/format/formatDateTime";
import { FeedbackProgressTimeline } from "./FeedbackProgressTimeline";
import { FeedbackStatusBadge, getFeedbackDisplayStatus, type FeedbackDisplayStatus } from "./FeedbackStatusBadge";
import { acceptFeedbackFiles, FeedbackAttachments, feedbackImageAccept, feedbackImageHint, feedbackAttachmentQuota } from "./FeedbackAttachments";
import "./feedback-user.css";
import { withOrganizationScope } from "@/infrastructure/http/organizationScope";

const statusOptions = [
  { value: "all", label: "全部状态" }, { value: "draft", label: "草稿" }, { value: "open", label: "待处理" },
  { value: "in_progress", label: "处理中" }, { value: "resolved", label: "已解决" }, { value: "closed", label: "已关闭" }
];
const dateFormatter = new Intl.DateTimeFormat("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
function formatDateTime(value: string) { return dateFormatter.format(new Date(value)); }
function summary(feedback: ProductFeedback) { return feedback.description.trim().split("\n")[0]?.slice(0, 100) || "未填写描述的草稿"; }

type MyFeedbackViewProps = {
  productFeedbackRepository: ProductFeedbackRepository;
  onEditDraft: (draft: ProductFeedback) => void;
  onFeedbackCountChange?: (count: number) => void;
  selectedId?: string | null;
  onSelectedIdChange?: (id: string | null) => void;
  onStateChange?: (state: { dirty: boolean; pending: boolean }) => void;
  active?: boolean;
  guardNavigation?: boolean;
};

export function MyFeedbackView(props: MyFeedbackViewProps) {
  const scope = useScopeKey(props.productFeedbackRepository);
  return <FeedbackHistory key={scope} {...props} />;
}

function FeedbackHistory({ productFeedbackRepository, onEditDraft, onFeedbackCountChange, selectedId, onSelectedIdChange, onStateChange, active = true, guardNavigation = true }: MyFeedbackViewProps) {
  const [items, setItems] = useState<ProductFeedback[]>([]);
  const itemsRef = useRef<ProductFeedback[]>([]);
  const requests = useRef({ list: 0, detail: 0, reply: 0, edit: 0 });
  const [nextCursor, setNextCursor] = useState<string | undefined>();
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState<"all" | FeedbackDisplayStatus>("all");
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [errorMessage, setErrorMessage] = useState("");
  const [pendingCleanup, setPendingCleanup] = useState(0);
  const [cleaningUploads, setCleaningUploads] = useState(false);
  const [cleanupNotice, setCleanupNotice] = useState("");
  const [detailId, setDetailId] = useState<string | null>(selectedId ?? null);
  const [loadedDetail, setSelectedFeedback] = useState<ProductFeedback | null>(null);
  const [readingDetail, setDetailLoading] = useState(Boolean(detailId));
  const [readError, setDetailError] = useState("");
  const [deleteTarget, setDeleteTarget] = useState<ProductFeedback | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState("");
  const [replyMessage, setReplyMessage] = useState("");
  const [replyFiles, setReplyFiles] = useState<File[]>([]);
  const [reopen, setReopen] = useState(false);
  const [replyPending, setReplyPending] = useState(false);
  const [replyError, setReplyError] = useState("");
  const [replySuccess, setReplySuccess] = useState("");
  const [replyOpen, setReplyOpen] = useState(false);
  const [editingDraftId, setEditingDraftId] = useState<string | null>(null);
  const [leaveOpen, setLeaveOpen] = useState(false);
  const leaveTarget = useRef<{ id?: string | null; href?: string } | null>(null);
  const leaveDecision = useRef<{ promise: Promise<boolean>; resolve: (allowed: boolean) => void } | null>(null);
  const navigationConfirmed = useRef(false);
  const replyDirty = Boolean(replyMessage.trim() || replyFiles.length);
  const onEditDraftRef = useRef(onEditDraft);
  const operationPending = replyPending || Boolean(editingDraftId) || deleting;
  const replyId = useId();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const replyInputRef = useRef<React.ComponentRef<typeof Input.TextArea>>(null);
  const replyTriggerRef = useRef<HTMLButtonElement>(null);
  const replyWasOpen = useRef(false);

  const loadMyFeedback = useCallback(async (cursor?: string) => {
    if (!productFeedbackRepository.listMine) { setLoading(false); return; }
    const request = ++requests.current.list;
    if (cursor) setLoadingMore(true); else { setLoading(true); setItems([]); itemsRef.current = []; }
    setErrorMessage("");
    try {
      const response = await productFeedbackRepository.listMine({ cursor, limit: 30, q: query.trim() || undefined, status: status === "all" ? undefined : status });
      if (request !== requests.current.list) return;
      const next = cursor ? [...itemsRef.current, ...response.items.filter((item) => !itemsRef.current.some((current) => current.id === item.id))] : response.items;
      itemsRef.current = next;
      setItems(next);
      setNextCursor(response.nextCursor);
      setPendingCleanup(response.pendingAttachmentCleanupCount ?? 0);
      if (response.pendingAttachmentCleanupCount) setCleanupNotice("");
      onFeedbackCountChange?.(next.length);
    } catch (error) {
      if (request === requests.current.list) setErrorMessage(presentError(error, "加载我的反馈失败，请稍后重试。"));
    } finally {
      if (request === requests.current.list) { setLoading(false); setLoadingMore(false); }
    }
  }, [productFeedbackRepository, query, status, onFeedbackCountChange]);
  useEffect(() => {
    if (!active) return;
    const current = requests.current;
    const timer = window.setTimeout(() => void loadMyFeedback(), query ? 250 : 0);
    return () => { window.clearTimeout(timer); ++current.list; };
  }, [loadMyFeedback, query, active]);
  useEffect(() => { onStateChange?.({ dirty: replyDirty, pending: operationPending }); }, [replyDirty, operationPending, onStateChange]);
  useEffect(() => () => { onStateChange?.({ dirty: false, pending: false }); }, [onStateChange]);

  useEffect(() => { onEditDraftRef.current = onEditDraft; }, [onEditDraft]);
  const activeChanged = useScopeChanged(active);
  if (activeChanged && !active) setEditingDraftId(null);
  useEffect(() => {
    const current = requests.current;
    return () => { ++current.edit; };
  }, [active, detailId]);
  useEffect(() => {
    if (replyOpen) replyInputRef.current?.focus();
    else if (replyWasOpen.current) replyTriggerRef.current?.focus();
    replyWasOpen.current = replyOpen;
  }, [replyOpen]);

  const applySelection = (id: string | null) => { setDetailId(id); onSelectedIdChange?.(id); };
  const selectFeedback = (id: string | null) => {
    if (operationPending) return;
    if (replyDirty) { leaveTarget.current = { id }; setLeaveOpen(true); }
    else applySelection(id);
  };
  useEffect(() => {
    if (!guardNavigation || (!replyDirty && !operationPending)) return;
    const guardLeave = (event: Event) => {
      if (event.defaultPrevented) return;
      event.preventDefault();
      if (operationPending) return;
      if (!leaveDecision.current) {
        let resolve!: (allowed: boolean) => void;
        const promise = new Promise<boolean>((complete) => { resolve = complete; });
        leaveDecision.current = { promise, resolve };
      }
      (event as CustomEvent<SettingsLeaveRequest>).detail.decision = leaveDecision.current.promise;
      leaveTarget.current = null; setLeaveOpen(true);
    };
    const guardUnload = (event: BeforeUnloadEvent) => {
      if (!navigationConfirmed.current) { event.preventDefault(); event.returnValue = ""; }
    };
    window.addEventListener("wiseeff:settings-before-leave", guardLeave);
    window.addEventListener("beforeunload", guardUnload);
    return () => {
      window.removeEventListener("wiseeff:settings-before-leave", guardLeave);
      window.removeEventListener("beforeunload", guardUnload);
      leaveDecision.current?.resolve(false); leaveDecision.current = null;
    };
  }, [replyDirty, operationPending, guardNavigation]);
  const finishLeave = (allowed: boolean) => {
    if (operationPending) return;
    leaveDecision.current?.resolve(allowed); leaveDecision.current = null;
    setLeaveOpen(false);
    if (allowed) {
      setReplyMessage(""); setReplyFiles([]); setReopen(false); setReplyOpen(false);
      if (leaveTarget.current?.href) { navigationConfirmed.current = true; window.location.assign(leaveTarget.current.href); }
      else if (leaveTarget.current && "id" in leaveTarget.current) applySelection(leaveTarget.current.id ?? null);
    }
    leaveTarget.current = null;
  };
  if (useScopeChanged(selectedId) && selectedId !== undefined) setDetailId(selectedId);
  const detailChanged = useScopeChanged(detailId);
  if (detailChanged) {
    setEditingDraftId(null);
    setDeleteTarget(null); setDeleteError(""); setDeleting(false);
    setReplyPending(false);
    setSelectedFeedback(null);
    setReplyMessage(""); setReplyFiles([]); setReopen(false); setReplyOpen(false); setReplyError(""); setReplySuccess("");
  }
  if (detailChanged || (activeChanged && active)) {
    setDetailError("");
    setDetailLoading(Boolean(detailId));
  }

  const selectedFeedback = productFeedbackRepository.getMine ? loadedDetail
    : items.find((item) => item.id === detailId) ?? null;
  const detailLoading = productFeedbackRepository.getMine ? readingDetail : loading;
  const detailError = readError || (detailId && !detailLoading && !selectedFeedback ? "此反馈不存在或当前账号无权查看。" : "");
  const readDetail = useCallback((id: string) => {
    if (!productFeedbackRepository.getMine) return;
    const request = ++requests.current.detail;
    return productFeedbackRepository.getMine(id).then((fresh) => {
      if (request !== requests.current.detail) return;
      setSelectedFeedback(fresh?.id === id ? fresh : null);
    }).catch((error: unknown) => {
      if (request === requests.current.detail) setDetailError(presentError(error, "加载反馈详情失败，请重试。"));
    }).finally(() => { if (request === requests.current.detail) setDetailLoading(false); });
  }, [productFeedbackRepository]);
  const loadDetail = (id: string) => {
    setDetailLoading(true);
    setDetailError("");
    return productFeedbackRepository.getMine ? readDetail(id) : loadMyFeedback();
  };
  useEffect(() => {
    const current = requests.current;
    if (active && detailId) void readDetail(detailId);
    return () => { ++current.detail; };
  }, [active, detailId, readDetail]);
  useEffect(() => {
    const current = requests.current;
    return () => { ++current.reply; };
  }, [detailId]);

  const selection = useRef<AbortController | null>(null);
  useLayoutEffect(() => {
    const session = new AbortController();
    selection.current = session;
    return () => session.abort();
  }, [detailId]);
  const handleDeleteDraft = async () => {
    const session = selection.current;
    if (!session || session.signal.aborted) return;
    if (!deleteTarget || !productFeedbackRepository.deleteDraft || deleting) return;
    setDeleting(true); setDeleteError("");
    try {
      await productFeedbackRepository.deleteDraft(deleteTarget.id);
      if (session.signal.aborted) return;
      const remaining = itemsRef.current.filter((item) => item.id !== deleteTarget.id);
      itemsRef.current = remaining; setItems(remaining); onFeedbackCountChange?.(remaining.length);
      if (detailId === deleteTarget.id) applySelection(null);
      setDeleteTarget(null);
      void loadMyFeedback();
    } catch (error) { if (!session.signal.aborted) setDeleteError(presentError(error, "删除草稿失败，请稍后重试。")); }
    finally { if (!session.signal.aborted) setDeleting(false); }
  };
  const editDraft = async (draft: ProductFeedback) => {
    if (editingDraftId) return;
    const request = ++requests.current.edit;
    setEditingDraftId(draft.id);
    try {
      const fresh = productFeedbackRepository.getMine ? await productFeedbackRepository.getMine(draft.id) : draft;
      if (request !== requests.current.edit) return;
      if (!fresh || getFeedbackDisplayStatus(fresh) !== "draft") throw new Error("此草稿已提交或不存在，请刷新列表后重试。");
      onEditDraftRef.current(fresh);
    } catch (error) {
      if (request !== requests.current.edit) return;
      const message = presentError(error, "加载草稿失败，请重试。");
      if (detailId) setDetailError(message); else setErrorMessage(message);
    } finally { if (request === requests.current.edit) setEditingDraftId(null); }
  };
  const addReplyFiles = (files: File[]) => {
    if (replyPending || !selectedFeedback) return;
    const result = acceptFeedbackFiles(files, replyFiles.length, replyFiles.reduce((sum, file) => sum + file.size, 0));
    setReplyFiles((current) => [...current, ...result.accepted]); setReplyError(result.error); setReplySuccess("");
  };
  const openReply = (reopenIntent: boolean) => {
    if (operationPending) return;
    setReopen(reopenIntent); setReplyOpen(true); setReplyError(""); setReplySuccess("");
  };
  const cancelReply = () => {
    if (replyPending) return;
    setReplyMessage(""); setReplyFiles([]); setReopen(false); setReplyOpen(false); setReplyError(""); setReplySuccess("");
  };
  const handleReply = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!selectedFeedback || !productFeedbackRepository.replyToMine || replyPending || !replyMessage.trim() || (selectedFeedback.status === "closed" && !reopen) || (reopen && selectedFeedback.status !== "resolved" && selectedFeedback.status !== "closed")) return;
    ++requests.current.detail;
    setDetailLoading(false);
    setReplyPending(true); setReplyError(""); setReplySuccess("");
    const request = ++requests.current.reply;
    try {
      const updated = await productFeedbackRepository.replyToMine(selectedFeedback.id, { message: replyMessage.trim(), files: replyFiles, reopen });
      if (request !== requests.current.reply) return;
      ++requests.current.detail;
      setSelectedFeedback(updated); setReplyMessage(""); setReplyFiles([]); setReopen(false); setReplyOpen(false);
      setReplySuccess(reopen ? "反馈已重新打开，团队会继续跟进。" : "补充说明已发送。");
      void loadMyFeedback();
    } catch (error) { if (request === requests.current.reply) { setReplyError(presentError(error, "发送补充说明失败，请重试。")); void loadMyFeedback(); } }
    finally { if (request === requests.current.reply) setReplyPending(false); }
  };
  const isDraft = selectedFeedback && getFeedbackDisplayStatus(selectedFeedback) === "draft";
  const descriptionLines = selectedFeedback?.description.trim().split("\n") ?? [];
  const descriptionBody = selectedFeedback && descriptionLines[0] === summary(selectedFeedback)
    ? descriptionLines.slice(1).join("\n").trim() : selectedFeedback?.description.trim();
  const canReopen = selectedFeedback?.status === "resolved" || selectedFeedback?.status === "closed";
  const deleteAttachment = productFeedbackRepository.deleteAttachment && selectedFeedback && !isDraft ? async (attachmentId: string) => {
    const updated = await productFeedbackRepository.deleteAttachment!(selectedFeedback.id, attachmentId);
    setSelectedFeedback((current) => current?.id === updated.id ? updated : current);
    setItems((current) => current.map((item) => item.id === updated.id ? updated : item));
    itemsRef.current = itemsRef.current.map((item) => item.id === updated.id ? updated : item);
  } : undefined;
  const replyIntentValid = selectedFeedback?.status === "closed" ? reopen : !reopen || canReopen;

  return (
    <DesignProvider><div className={`feedback-mine${detailId ? " feedback-mine-detail" : ""}`} onClickCapture={(event) => {
      if (event.defaultPrevented) return;
      const link = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>('a[href^="/feedback"]') : null;
      if (!link) return;
      if (operationPending) { event.preventDefault(); return; }
      if (replyDirty) { event.preventDefault(); leaveTarget.current = { href: link.getAttribute("href") ?? "/feedback" }; setLeaveOpen(true); }
    }}>
      {pendingCleanup > 0 && <div role="status" className="feedback-mine-error">有 {pendingCleanup} 个未完成上传对象待核对清理，历史消息和已提交截图不受影响。
        {productFeedbackRepository.retryAttachmentCleanup && <Button {...actionStyle("outline", "sm")} htmlType="button" disabled={cleaningUploads || replyPending} onClick={() => {
          setCleaningUploads(true); setErrorMessage(""); setCleanupNotice("");
          void productFeedbackRepository.retryAttachmentCleanup!().then((result) => {
            setPendingCleanup(result.pendingAttachmentCleanupCount);
            if (!result.pendingAttachmentCleanupCount) setCleanupNotice("未完成上传对象已清理。");
          })
            .catch((error: unknown) => setErrorMessage(presentError(error, "存储清理失败，请稍后重试。"))).finally(() => setCleaningUploads(false));
        }}>{cleaningUploads ? "正在核对清理…" : "重试上传清理"}</Button>}
      </div>}
      {cleanupNotice ? <p role="status" className="feedback-mine-sent">{cleanupNotice}</p> : null}
      {detailId && errorMessage ? <p role="alert" className="feedback-mine-error">{errorMessage}</p> : null}
      {detailId ? <>
        <div className="feedback-mine-detail-toolbar">
          <Button {...actionStyle("ghost", "sm")} htmlType="button" disabled={operationPending} aria-label="返回反馈列表" onClick={() => selectFeedback(null)}><ArrowLeft size={16} />返回列表</Button>
          <div className="feedback-mine-detail-tools">
            {selectedFeedback && <a className="feedback-download" aria-label="反馈详情链接" aria-disabled={operationPending || undefined} href={withOrganizationScope(`/feedback?id=${encodeURIComponent(selectedFeedback.id)}`, selectedFeedback.organizationId)}><ExternalLink size={14} />链接</a>}
            <Button {...actionStyle("ghost", "sm")} htmlType="button" aria-label="刷新详情" disabled={detailLoading || operationPending}
            onClick={() => void loadDetail(detailId)}><RefreshCw size={14} /></Button>
            {isDraft && selectedFeedback && <><Button {...actionStyle("outline", "sm")} htmlType="button" disabled={Boolean(editingDraftId)} onClick={() => void editDraft(selectedFeedback)}><Edit3 size={14} />继续编辑</Button>
              <Button {...actionStyle("ghost", "sm")} htmlType="button" disabled={operationPending} onClick={() => { setDeleteTarget(selectedFeedback); setDeleteError(""); }}><Trash2 size={14} />删除草稿</Button></>}
          </div>
        </div>
        {detailError && <p className="feedback-mine-error" role="alert">{detailError}</p>}
        {detailLoading && <p className="feedback-mine-status" role="status">正在加载最新详情…</p>}
        {replySuccess && <p role="status" className="feedback-mine-sent">{replySuccess}</p>}
        {selectedFeedback && <>
          <header className="feedback-mine-detail-header">
            <div className="feedback-mine-card__meta"><FeedbackStatusBadge status={getFeedbackDisplayStatus(selectedFeedback)} resolutionCode={selectedFeedback.resolutionCode} />
              <span>{productFeedbackTypeLabels[selectedFeedback.feedbackType]}</span></div>
            <div className="feedback-mine-detail-heading"><h2>{summary(selectedFeedback)}</h2>
              {!isDraft && productFeedbackRepository.replyToMine && !replyOpen && <div className="feedback-mine-detail-actions">
                {selectedFeedback.status === "resolved" && <Button {...actionStyle("ghost", "sm")} htmlType="button" disabled={operationPending} onClick={() => openReply(true)}><RotateCcw size={14} />问题仍未解决</Button>}
                <Button {...actionStyle("primary", "sm")} htmlType="button" ref={replyTriggerRef} disabled={operationPending} onClick={() => openReply(selectedFeedback.status === "closed")}>
                  {selectedFeedback.status === "closed" ? <RotateCcw size={14} /> : <MessageSquarePlus size={14} />}{selectedFeedback.status === "closed" ? "补充并重新打开" : "补充说明"}
                </Button></div>}
            </div>
            <div className="feedback-mine-detail-context"><span>{selectedFeedback.pageTitle}</span><code title={selectedFeedback.pagePath}>{selectedFeedback.pagePath}</code>
              <time dateTime={selectedFeedback.submittedAt ?? selectedFeedback.updatedAt} title={formatAbsolute(selectedFeedback.submittedAt ?? selectedFeedback.updatedAt)}>
                {isDraft ? "更新于 " : "提交于 "}{formatRelativeOrAbsolute(selectedFeedback.submittedAt ?? selectedFeedback.updatedAt)}</time></div>
          </header>
          {descriptionBody && <section className="feedback-mine-section" aria-label="问题详情"><p className="feedback-mine-description">{descriptionBody}</p></section>}
          {selectedFeedback.attachments.some((item) => !item.messageId) && <section className="feedback-mine-section"><h3>{isDraft ? "草稿截图" : "历史截图（无法确认所属消息）"}</h3>
            <FeedbackAttachments feedbackId={selectedFeedback.id} attachments={selectedFeedback.attachments.filter((item) => !item.messageId)}
              getAttachmentObjectUrl={productFeedbackRepository.getMineAttachmentObjectUrl ?? productFeedbackRepository.getAttachmentObjectUrl} onDelete={deleteAttachment} /></section>}
          {!isDraft && productFeedbackRepository.replyToMine && replyOpen && <form className="feedback-mine-reply" aria-label={reopen ? "补充并重新打开反馈" : "补充反馈说明"} onSubmit={handleReply} onPaste={(event) => {
            const files = Array.from(event.clipboardData.files ?? []); if (files.length) { event.preventDefault(); addReplyFiles(files); }
          }} onDragOver={(event) => event.preventDefault()} onDrop={(event) => { event.preventDefault(); addReplyFiles(Array.from(event.dataTransfer.files)); }}>
            <div className="feedback-field-heading"><label htmlFor={`${replyId}-message`} className="font-semibold">{reopen ? "说明仍未解决的原因" : "补充说明"}</label><span>{replyMessage.length} / 2000</span></div>
            {selectedFeedback.status === "closed" && !reopen && <div className="feedback-mine-reply-intent"><p className="feedback-help">此反馈刚刚被关闭。补充内容已保留，发送前需重新打开反馈。</p>
              <Button {...actionStyle("outline", "sm")} htmlType="button" disabled={replyPending} onClick={() => { setReopen(true); replyInputRef.current?.focus(); }}><RotateCcw size={14} />改为补充并重新打开</Button></div>}
            {reopen && !canReopen && <div className="feedback-mine-reply-intent"><p className="feedback-help">此反馈已重新打开，无需重复操作。补充内容已保留。</p>
              <Button {...actionStyle("outline", "sm")} htmlType="button" disabled={replyPending} onClick={() => { setReopen(false); replyInputRef.current?.focus(); }}><MessageSquarePlus size={14} />改为普通补充</Button></div>}
            {reopen && canReopen && <p className="feedback-help">发送后将重新打开反馈，团队会继续跟进。</p>}
            <Input.TextArea ref={replyInputRef} id={`${replyId}-message`} value={replyMessage} maxLength={2000} rows={4} disabled={replyPending}
              onChange={(event) => { setReplyMessage(event.target.value); setReplyError(""); setReplySuccess(""); }} placeholder={reopen ? "说明仍未解决的现象，可补充复现步骤或新截图。" : "补充复现步骤、处理结果或新的截图。"} required />
            <FilePicker ref={fileInputRef} accept={feedbackImageAccept} multiple aria-label="选择补充截图" disabled={replyPending}
              onChange={(event) => { addReplyFiles(Array.from(event.target.files ?? [])); event.target.value = ""; }} />
            <div className="feedback-mine-reply-attachments"><Button {...actionStyle("ghost", "sm")} htmlType="button" disabled={replyPending} onClick={() => fileInputRef.current?.click()}><Paperclip size={14} />添加截图</Button>
              <span className="feedback-help">本次回复：{feedbackAttachmentQuota(replyFiles.length, replyFiles.reduce((sum, file) => sum + file.size, 0))}</span><details className="feedback-mine-upload-help"><summary>附件要求</summary><p>{feedbackImageHint} 历史附件不占本次额度，也可拖入或粘贴图片。</p></details></div>
            {replyFiles.map((file, index) => <div className="feedback-mine-toolbar" key={`${file.name}-${index}`}><span className="feedback-help">{file.name}</span>
              <Button {...actionStyle("ghost", "sm")} htmlType="button" disabled={replyPending} aria-label={`移除补充截图 ${file.name}`} onClick={() => {
                setReplyFiles((files) => files.filter((_, itemIndex) => itemIndex !== index)); setReplyError(""); setReplySuccess("");
              }}><Trash2 size={14} />移除</Button></div>)}
            {replyError && <p role="alert" className="feedback-mine-error">{replyError}</p>}
            <div className="feedback-mine-reply-actions"><Button {...actionStyle("ghost")} htmlType="button" disabled={replyPending} onClick={cancelReply}>取消补充</Button>
              <Button {...actionStyle("primary")} htmlType="submit" disabled={replyPending || !replyMessage.trim() || !replyIntentValid}><Send size={14} />{replyPending ? "发送中…" : reopen ? "发送并重新打开" : "发送补充"}</Button></div>
          </form>}
          {!isDraft && <section className="feedback-mine-section"><h3>处理记录</h3><FeedbackProgressTimeline events={selectedFeedback.progressEvents} isAdmin={false} initialVisibleCount={4}
            attachments={selectedFeedback.attachments} getAttachmentObjectUrl={productFeedbackRepository.getMineAttachmentObjectUrl ?? productFeedbackRepository.getAttachmentObjectUrl} onDeleteAttachment={deleteAttachment} /></section>}
        </>}
      </> : <>
        <div className="feedback-mine-toolbar"><SearchField className="feedback-mine-search" ariaLabel="搜索我的反馈" placeholder="搜索问题描述或来源页面" value={query} onValueChange={setQuery} />
          <div className="feedback-mine-filter"><SelectControl ariaLabel="筛选反馈状态" value={status} onValueChange={(value) => setStatus(value as typeof status)} options={statusOptions} /></div>
          <Button {...actionStyle("outline", "sm")} htmlType="button" onClick={() => void loadMyFeedback()} disabled={loading || loadingMore}><RefreshCw size={14} />刷新</Button></div>
        {errorMessage && <div><p className="feedback-mine-error" role="alert">{errorMessage}</p><Button {...actionStyle("ghost")} htmlType="button" onClick={() => void loadMyFeedback()}>重试加载</Button></div>}
        {loading ? <p className="feedback-mine-empty" role="status">正在加载反馈记录…</p> : items.length === 0 ? <div className="feedback-mine-empty">{query || status !== "all" ? "没有符合条件的反馈，试试调整搜索或状态。" : "暂无提交记录或草稿"}</div> : <>
          <p className="feedback-mine-status">我的反馈记录 · 已显示 {items.length} 条{nextCursor ? "，下方可继续加载" : ""}</p>
          <div className="feedback-mine-list">{items.map((item) => <article key={item.id} className="feedback-mine-card">
            <Button {...actionStyle("ghost")} htmlType="button" className="feedback-mine-card__open" disabled={operationPending} onClick={() => selectFeedback(item.id)} aria-label={`查看反馈：${summary(item)}`}>
              <span className="feedback-mine-card__meta"><FeedbackStatusBadge status={getFeedbackDisplayStatus(item)} resolutionCode={item.resolutionCode} /><span>{productFeedbackTypeLabels[item.feedbackType]}</span><time>{formatDateTime(item.submittedAt ?? item.updatedAt)}</time></span>
              <span className="feedback-mine-card__title">{summary(item)}</span><span className="feedback-mine-card__context">{item.pageTitle}</span>
              {item.latestPublicProgress && getFeedbackDisplayStatus(item) !== "draft" && <span className="feedback-mine-card__progress">{item.latestPublicProgress}</span>}
            </Button>
            {getFeedbackDisplayStatus(item) === "draft" && <div className="feedback-mine-card__actions"><Button {...actionStyle("outline", "sm")} htmlType="button" disabled={Boolean(editingDraftId)} onClick={() => void editDraft(item)}><Edit3 size={14} />继续编辑</Button>
              <Button {...actionStyle("ghost", "sm")} htmlType="button" disabled={operationPending} onClick={() => { setDeleteTarget(item); setDeleteError(""); }}><Trash2 size={14} />删除</Button></div>}
          </article>)}</div>
          {nextCursor && <Button {...actionStyle("outline")} htmlType="button" disabled={loadingMore} onClick={() => void loadMyFeedback(nextCursor)}>{loadingMore ? "加载中…" : "加载更多反馈"}</Button>}
        </>}
      </>}
      <ConfirmDialog open={deleteTarget !== null} title="确认删除草稿？" description={<p>删除后该草稿将无法恢复。确认删除？</p>}
        confirmLabel="确认删除" cancelLabel="取消" tone="danger" pending={deleting} error={deleteError}
        onCancel={() => setDeleteTarget(null)} onConfirm={() => void handleDeleteDraft()} />
      <ConfirmDialog open={leaveOpen} title="放弃未发送的补充？" description={<p>本次补充说明和新添加的截图尚未发送，离开后将丢失。已提交的反馈不会受到影响。</p>}
        confirmLabel="放弃并离开" cancelLabel="继续填写" tone="danger" pending={operationPending} onConfirm={() => finishLeave(true)} onCancel={() => finishLeave(false)} />
    </div></DesignProvider>
  );
}

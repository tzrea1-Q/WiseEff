import { Button, Empty, Input } from "antd";
import { DesignProvider } from "@/components/design-system/DesignProvider";
import { actionStyle } from "@/components/design-system/actionStyle";
import { useEffect, useMemo, useState } from "react";
import { Plus, Search } from "lucide-react";

import { KnowledgeRevisionConflictError, type KnowledgeRepository } from "@/application/ports/KnowledgeRepository";
import { renderMarkdownPreview } from "@/domain/knowledge/markdown";
import type { KnowledgeEntry, KnowledgeParameterReference, KnowledgeReferenceSuggestion } from "@/domain/knowledge/types";
import { definitionReferenceLifecycleLabels } from "@/domain/knowledge/types";
import { presentError, presentErrorMessage } from "@/infrastructure/http/presentError";
import { ModalDialog } from "@/components/common/ModalDialog";
import { SettingsLeaveGuard } from "@/components/layout/SettingsFormPage";
import { requestSettingsLeave } from "@/application/settingsFormNavigation";
import { SearchField } from "@/components/common/SearchField";
import { KnowledgeParameterReferenceChips, referenceDisplayName } from "./KnowledgeParameterReferenceChips";
import { useKnowledgePagination } from "./KnowledgePagination";

export type KnowledgeEditorSubmit = {
  title: string;
  tags: string[];
  contentMarkdown: string;
  /** Present when editing; undefined when creating. */
  expectedHeadRevisionNumber?: number;
};

/** One exact canonical Definition returned by CatalogRead. */
export type KnowledgeDefinitionPickerOption = {
  definitionId: string;
  propertyKey: string;
  displayName: string | null;
  driverModule: string | null;
  lifecycle: "active" | "deprecated" | "retired";
  recommendedDefinition?: { propertyKey: string; displayName: string };
};

export type KnowledgeDefinitionPickerPage = {
  items: KnowledgeDefinitionPickerOption[];
  nextCursor: string | null;
  catalogReleaseId: string;
};

/**
 * Reference editing seam: add/remove are immediate audited API calls (not
 * part of the save payload) and resolve to the entry's updated reference list.
 * Absent when the caller cannot search definitions (`parameter:view`).
 */
export type KnowledgeParameterReferencePicker = {
  search: (q: string, cursor?: string, catalogReleaseId?: string) => Promise<KnowledgeDefinitionPickerPage>;
  onAdd: (entryId: string, definitionId: string) => Promise<KnowledgeParameterReference[]>;
  onRemove: (entryId: string, reference: KnowledgeParameterReference) => Promise<KnowledgeParameterReference[]>;
};

export type KnowledgeEntryEditorDialogProps = {
  open: boolean;
  /** null creates a new markdown entry; an entry edits it in place. */
  entry: KnowledgeEntry | null;
  onSubmit: (input: KnowledgeEditorSubmit) => Promise<void>;
  readOnly?: boolean;
  referencesOnly?: boolean;
  parameterReferencePicker?: KnowledgeParameterReferencePicker;
  suggestionRepository?: Pick<KnowledgeRepository, "listReferenceSuggestions" | "acceptReferenceSuggestion" | "dismissReferenceSuggestion" | "batch">;
  onReferenceUpdate?: (entry: KnowledgeEntry) => void;
  onClose: () => void;
};

export function parseTagsInput(value: string): string[] {
  return Array.from(
    new Set(
      value
        .split(/[,，;；\s]+/)
        .map((tag) => tag.trim())
        .filter(Boolean)
    )
  );
}

/**
 * Split edit/preview markdown editor (design D17). Saves carry the expected
 * head revision so a concurrent save surfaces as a readable conflict instead
 * of a silent overwrite. Parameter-definition references are edited here too,
 * as immediate audited calls independent of the markdown save.
 */
export function KnowledgeEntryEditorDialog(props: KnowledgeEntryEditorDialogProps) {
  return props.open ? <EntryEditor key={JSON.stringify([props.entry?.id, props.entry?.headRevisionNumber])} {...props} /> : null;
}

function EntryEditor({
  open,
  entry,
  onSubmit,
  readOnly = false,
  referencesOnly = false,
  parameterReferencePicker: picker,
  suggestionRepository: suggestionsSource,
  onReferenceUpdate,
  onClose
}: KnowledgeEntryEditorDialogProps) {
  const parameterReferencePicker = readOnly ? undefined : picker;
  const suggestionRepository = readOnly ? undefined : suggestionsSource;
  const requestClose = () => { const decision = requestSettingsLeave(); if (decision instanceof Promise) void decision.then((allowed) => { if (allowed) onClose(); }); else if (decision) onClose(); };
  const [title, setTitle] = useState(entry?.title ?? "");
  const [tagsText, setTagsText] = useState(() => entry?.tags.join(", ") ?? "");
  const [content, setContent] = useState(entry?.contentMarkdown ?? "");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [conflict, setConflict] = useState<KnowledgeRevisionConflictError | null>(null);
  const [references, setReferences] = useState<KnowledgeParameterReference[]>(entry?.parameterReferences ?? []);
  const [specQuery, setSpecQuery] = useState("");
  const [specOptions, setSpecOptions] = useState<KnowledgeDefinitionPickerOption[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [catalogReleaseId, setCatalogReleaseId] = useState<string | null>(null);
  const [specSearchRan, setSpecSearchRan] = useState(false);
  const [specSearching, setSpecSearching] = useState(false);
  const [referenceError, setReferenceError] = useState("");
  const [referencePendingSpecId, setReferencePendingSpecId] = useState<string | null>(null);
  const [suggestions, setSuggestions] = useState<KnowledgeReferenceSuggestion[]>([]);
  const [suggestionLoading, setSuggestionLoading] = useState(Boolean(entry && suggestionRepository));
  const [suggestionPending, setSuggestionPending] = useState(false);
  const [suggestionError, setSuggestionError] = useState("");
  const [suggestionReload, setSuggestionReload] = useState(0);
  const groupedSuggestions = useMemo(() => {
    const groups = new Map<string, KnowledgeReferenceSuggestion[]>();
    for (const item of suggestions) {
      const group = groups.get(item.propertyKey);
      if (group) group.push(item);
      else groups.set(item.propertyKey, [item]);
    }
    return Array.from(groups.values()).flat();
  }, [suggestions]);
  const { page, visible, pager, reset } = useKnowledgePagination(groupedSuggestions, "建议关联分页");

  const [suggestionSource, setSuggestionSource] = useState(suggestionRepository);
  if (suggestionSource !== suggestionRepository) {
    setSuggestionSource(suggestionRepository);
    reset();
    setSuggestions([]);
    setSuggestionError("");
    setSuggestionLoading(Boolean(entry && suggestionRepository));
  }
  const retrySuggestions = () => {
    reset();
    setSuggestions([]);
    setSuggestionError("");
    setSuggestionLoading(true);
    setSuggestionReload((value) => value + 1);
  };
  useEffect(() => {
    if (!open || !entry || !suggestionRepository) return;
    let cancelled = false;
    void suggestionRepository.listReferenceSuggestions(entry.id).then((items) => {
      if (!cancelled) setSuggestions(items);
    }).catch((error: unknown) => {
      if (!cancelled) setSuggestionError(presentError(error, "建议读取失败，请重试。"));
    }).finally(() => { if (!cancelled) setSuggestionLoading(false); });
    return () => { cancelled = true; };
  }, [open, entry, suggestionRepository, suggestionReload]);

  async function decideSuggestions(item?: KnowledgeReferenceSuggestion, accept = true) {
    if (!entry || !suggestionRepository || suggestionPending) return;
    setSuggestionPending(true);
    setSuggestionError("");
    try {
      let updated: KnowledgeEntry | undefined;
      if (!item) {
        const batch = await suggestionRepository.batch({ action: "accept_suggestions", entryIds: [entry.id] });
        const result = batch.results[0];
        if (result?.status !== "succeeded" || !result.entry) throw new Error(result?.error?.message ?? "建议处理失败，请重试。");
        updated = result.entry;
        if (batch.summaryError) setSuggestionError(presentErrorMessage(batch.summaryError, "服务暂时不可用，请稍后重试。"));
      } else if (accept) {
        updated = await suggestionRepository.acceptReferenceSuggestion(entry.id, item.definitionId);
      } else {
        await suggestionRepository.dismissReferenceSuggestion(entry.id, item.definitionId);
      }
      if (updated) {
        setReferences(updated.parameterReferences);
        onReferenceUpdate?.(updated);
      }
      setSuggestions((current) => item ? current.filter((candidate) => candidate.definitionId !== item.definitionId) : []);
    } catch (error) {
      setSuggestionError(presentError(error, "建议处理失败，请重试。"));
    } finally { setSuggestionPending(false); }
  }

  const previewHtml = useMemo(() => renderMarkdownPreview(content), [content]);
  const referencedDefinitionIds = useMemo(() => new Set(references
    .filter((reference) => reference.kind === "definition")
    .map((reference) => reference.definitionId)), [references]);
  const showReferenceSection = Boolean(parameterReferencePicker);

  const runSpecSearch = async () => {
    if (!parameterReferencePicker) return;
    const q = specQuery.trim();
    setSpecSearching(true);
    setReferenceError("");
    try {
      const page = await parameterReferencePicker.search(q);
      setSpecOptions(page.items);
      setNextCursor(page.nextCursor);
      setCatalogReleaseId(page.catalogReleaseId);
      setSpecSearchRan(true);
    } catch (searchError) {
      setReferenceError(presentError(searchError, "参数定义检索失败，请稍后重试。"));
    } finally {
      setSpecSearching(false);
    }
  };

  const loadMoreDefinitions = async () => {
    if (!parameterReferencePicker || !nextCursor || !catalogReleaseId) return;
    setSpecSearching(true);
    setReferenceError("");
    try {
      const page = await parameterReferencePicker.search(specQuery.trim(), nextCursor, catalogReleaseId);
      if (page.catalogReleaseId !== catalogReleaseId) throw new Error("目录发布已变化，请重新检索。");
      setSpecOptions((current) => {
        const displayed = new Set(current.map((item) => item.definitionId));
        return [...current, ...page.items.filter((item) => !displayed.has(item.definitionId))];
      });
      setNextCursor(page.nextCursor);
    } catch (searchError) {
      setReferenceError(presentError(searchError, "后续定义加载失败，请重新检索。"));
    } finally {
      setSpecSearching(false);
    }
  };

  const addReference = async (definitionId: string) => {
    if (!parameterReferencePicker || !entry || referencePendingSpecId !== null) return;
    setReferencePendingSpecId(definitionId);
    setReferenceError("");
    try {
      setReferences(await parameterReferencePicker.onAdd(entry.id, definitionId));
    } catch (addError) {
      setReferenceError(presentError(addError, "添加引用失败，请稍后重试。"));
    } finally {
      setReferencePendingSpecId(null);
    }
  };

  const removeReference = async (reference: KnowledgeParameterReference) => {
    if (!parameterReferencePicker || !entry || referencePendingSpecId !== null) return;
    setReferencePendingSpecId(reference.kind === "definition" ? reference.definitionId : reference.specId);
    setReferenceError("");
    try {
      setReferences(await parameterReferencePicker.onRemove(entry.id, reference));
    } catch (removeError) {
      setReferenceError(presentError(removeError, "移除引用失败，请稍后重试。"));
    } finally {
      setReferencePendingSpecId(null);
    }
  };

  const submit = async () => {
    if (readOnly || pending) return;
    if (!title.trim()) {
      setError("请填写条目标题。");
      return;
    }
    setPending(true);
    setError("");
    setConflict(null);
    try {
      await onSubmit({
        title: title.trim(),
        tags: parseTagsInput(tagsText),
        contentMarkdown: content,
        ...(entry ? { expectedHeadRevisionNumber: entry.headRevisionNumber } : {})
      });
      onClose();
    } catch (submitError) {
      if (submitError instanceof KnowledgeRevisionConflictError) {
        setConflict(submitError);
      } else {
        setError(presentError(submitError, "保存失败，请稍后重试。"));
      }
    } finally {
      setPending(false);
    }
  };

  const saving = pending || suggestionPending || referencePendingSpecId !== null;
  return (
    <DesignProvider><SettingsLeaveGuard dirty={open && !referencesOnly && (title !== (entry?.title ?? "") || tagsText !== (entry?.tags.join(", ") ?? "") || content !== (entry?.contentMarkdown ?? ""))} saving={saving} />
    <ModalDialog
      open={open}
      onDismiss={saving ? undefined : requestClose}
      className="knowledge-editor-dialog flex max-h-[min(920px,calc(100dvh-48px))] w-[min(1080px,calc(100vw-48px))] flex-col gap-4 overflow-y-auto rounded-xl bg-card p-5 shadow-xl"
      backdropClassName="knowledge-modal-backdrop"
      describedBy
    >
      {({ titleId, descriptionId }) => (
        <>
          <div>
            <h2 id={titleId} className="text-base font-semibold text-foreground">
              {referencesOnly ? "更正参数关联" : entry?.contentForm === "file" ? "关联参数定义" : entry ? "编辑知识条目" : "新建 Markdown 条目"}
            </h2>
            <p id={descriptionId} className="mt-0.5 text-xs text-muted-foreground">
              {referencesOnly ? `「${entry?.title}」保持归档，仍不进入知识检索。` : entry?.contentForm === "file" ? "接受建议或手动关联参数定义，操作立即生效。" : entry
                ? `每次保存都会产生新的不可变修订（当前修订 #${entry.headRevisionNumber}）。`
                : "新条目以草稿创建；发布后才进入检索。"}
            </p>
          </div>

          {!referencesOnly && entry?.contentForm !== "file" ? <div className="flex flex-wrap items-center gap-2">
            <Input
              aria-label="条目标题"
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              placeholder="条目标题"
              style={{ minWidth: 256, flex: 1 }} disabled={pending} readOnly={readOnly}
            />
            <Input
              aria-label="标签（逗号分隔）"
              value={tagsText}
              onChange={(event) => setTagsText(event.target.value)}
              placeholder="标签，逗号分隔（可含项目标签）"
              style={{ width: 288 }} disabled={pending} readOnly={readOnly}
            />
          </div> : null}

          {!referencesOnly && entry?.contentForm !== "file" ? <div className="grid min-h-48 flex-1 grid-cols-1 gap-3 overflow-y-auto md:grid-cols-2">
            <Input.TextArea
              aria-label="Markdown 内容"
              value={content}
              onChange={(event) => setContent(event.target.value)}
              placeholder="以 Markdown 撰写知识内容…"
              style={{ minHeight: "12rem", resize: "none", fontFamily: "var(--font-mono)", lineHeight: 1.625 }} disabled={pending} readOnly={readOnly}
            />
            <div
              aria-label="预览"
              role="region"
              className="knowledge-markdown-preview min-h-48 overflow-auto rounded-md border border-border bg-muted/20 p-3 text-sm leading-relaxed"
              dangerouslySetInnerHTML={{ __html: previewHtml || "<p class='text-muted-foreground'>预览区</p>" }}
            />
          </div> : null}

          {entry && suggestionRepository ? (
            <section aria-label="建议关联" aria-busy={suggestionPending || suggestionLoading || undefined} className="flex max-h-56 shrink-0 flex-col gap-2 rounded-md border border-border p-3">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-sm font-medium">建议关联</h3>
                <Button {...actionStyle("outline", "sm")} htmlType="button" disabled={suggestionLoading || suggestionPending || suggestions.length === 0}
                  onClick={() => void decideSuggestions()}>全部接受{pager ? `（${suggestions.length} 条）` : ""}</Button>
              </div>
              {suggestionLoading ? <p role="status" className="text-xs text-muted-foreground">加载建议中…</p> : null}
              {suggestionError ? <div role="alert" className="text-sm text-destructive">{suggestionError}
                <Button {...actionStyle("ghost", "sm")} htmlType="button" disabled={suggestionPending} onClick={retrySuggestions}>重试</Button>
              </div> : null}
              {!suggestionLoading && !suggestionError && suggestions.length === 0 ? <Empty image={<Search />} styles={{ image: { height: 24 } }} description="暂无建议关联。" /> : null}
              <div key={page} className="min-h-0 space-y-2 overflow-y-auto">
                {visible.map((item, index) => (
                  <div key={item.definitionId} className="space-y-2">
                    {visible[index - 1]?.propertyKey !== item.propertyKey ? <h4 className="break-all text-sm font-medium">{item.propertyKey}</h4> : null}
                    <div data-definition-id={item.definitionId} className="flex items-start justify-between gap-3 rounded-md bg-muted/30 p-2 text-sm">
                      <div className="min-w-0 space-y-1 break-words">
                        <p>{item.driverModule}{item.displayName ? ` · ${item.displayName}` : ""}{item.lifecycle === "deprecated" ? " · 已弃用" : ""}</p>
                        <p className="text-xs text-muted-foreground">提及 {item.mentionCount} 次{item.page ? ` · 第 ${item.page} 页` : ""}</p>
                        <p className="whitespace-pre-wrap break-all text-xs text-muted-foreground">{item.snippet}</p>
                      </div>
                      <div className="flex shrink-0 gap-1">
                        <Button {...actionStyle("outline", "sm")} htmlType="button" disabled={suggestionPending} onClick={() => void decideSuggestions(item, true)}>接受</Button>
                        <Button {...actionStyle("ghost", "sm")} htmlType="button" disabled={suggestionPending} onClick={() => void decideSuggestions(item, false)}>忽略</Button>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
              {pager}
            </section>
          ) : null}

          {showReferenceSection ? (
            <section
              className="flex shrink-0 flex-col gap-2 rounded-md border border-border bg-muted/10 p-3"
              aria-label="关联参数定义"
              data-testid="knowledge-reference-picker"
            >
              <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
                <span className="text-sm font-medium text-foreground">关联参数定义</span>
                <span className="text-xs text-muted-foreground">
                  {entry ? "添加/移除立即生效并写入审计；引用绑定定义本体，退役后仍保留。" : "先创建草稿，再关联参数定义。"}
                </span>
              </div>

              {entry ? (
                <>
                  <KnowledgeParameterReferenceChips
                    references={references}
                    onRemove={(reference) => void removeReference(reference)}
                    removePendingSpecId={referencePendingSpecId}
                    removeDefinitionsOnly={referencesOnly}
                  />
                  {references.length === 0 ? (
                    <p className="text-xs text-muted-foreground">尚未关联参数定义。</p>
                  ) : null}

                  <form
                    className="flex flex-wrap items-center gap-2"
                    onSubmit={(event) => {
                      event.preventDefault();
                      void runSpecSearch();
                    }}
                  >
                    <SearchField
                      className="knowledge-spec-search"
                      ariaLabel="检索参数定义"
                      value={specQuery}
                      onValueChange={(value) => {
                        setSpecQuery(value);
                        setSpecOptions([]);
                        setSpecSearchRan(false);
                        setNextCursor(null);
                        setCatalogReleaseId(null);
                      }}
                      placeholder="按属性键 / 模块检索参数定义"
                      loading={specSearching}
                    />
                    <Button {...actionStyle("outline", "sm")} htmlType="submit" disabled={specSearching} aria-busy={specSearching || undefined}>
                      <Search size={14} aria-hidden="true" />
                      检索定义
                    </Button>
                  </form>

                  {specSearchRan ? (
                    <ul className="flex max-h-56 flex-col gap-1 overflow-y-auto pr-1" aria-label="参数定义检索结果">
                      {specOptions.map((option) => {
                        const alreadyReferenced = referencedDefinitionIds.has(option.definitionId);
                        const name = referenceDisplayName(option);
                        return (
                          <li
                            key={option.definitionId}
                            className="flex items-center justify-between gap-2 rounded-md border border-border bg-background px-3 py-1.5"
                          >
                            <span className="min-w-0 truncate text-sm text-foreground">
                              {name}
                              {option.driverModule ? (
                                <span className="ml-1 text-xs text-muted-foreground">· {option.driverModule}</span>
                              ) : null}
                              <span className="ml-1 text-xs text-muted-foreground">
                                ({definitionReferenceLifecycleLabels[option.lifecycle]})
                              </span>
                              {option.recommendedDefinition ? <span className="ml-1 text-xs text-muted-foreground">
                                · 推荐后继 {option.recommendedDefinition.displayName || option.recommendedDefinition.propertyKey}
                              </span> : null}
                            </span>
                            <Button {...actionStyle("outline", "sm")} htmlType="button"
                              disabled={alreadyReferenced || option.lifecycle === "retired" || referencePendingSpecId !== null}
                              aria-busy={referencePendingSpecId === option.definitionId || undefined}
                              onClick={() => void addReference(option.definitionId)}
                            >
                              <Plus size={14} aria-hidden="true" />
                              {alreadyReferenced ? "已关联" : option.lifecycle === "retired" ? "不可关联" : "关联"}
                            </Button>
                          </li>
                        );
                      })}
                      {!specSearching && specOptions.length === 0 ? (
                        <li><Empty image={<Search />} styles={{ image: { height: 24 } }} description="没有匹配的参数定义。" /></li>
                      ) : null}
                    </ul>
                  ) : null}
                  {nextCursor ? (
                    <Button {...actionStyle("outline", "sm")} htmlType="button" disabled={specSearching}
                      onClick={() => void loadMoreDefinitions()}>
                      加载更多定义
                    </Button>
                  ) : null}

                  {referenceError ? (
                    <p className="rounded-md bg-destructive/10 px-3 py-2 text-xs text-destructive" role="alert">
                      {referenceError}
                    </p>
                  ) : null}
                </>
              ) : null}
            </section>
          ) : null}

          {conflict ? (
            <div className="rounded-md bg-[var(--warning-soft)] px-3 py-2 text-sm text-[var(--warning)]" role="alert">
              保存冲突：当前条目已被其他保存更新到修订 #{conflict.currentHeadRevisionNumber}
              （你基于修订 #{conflict.expectedHeadRevisionNumber}）。请复制你的改动，刷新条目后重试。
            </div>
          ) : null}
          {error ? (
            <p className="rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive" role="alert">
              {error}
            </p>
          ) : null}

          <div className="sticky bottom-0 flex shrink-0 items-center justify-end gap-2 bg-card">
            {readOnly ? <span className="mr-auto text-sm text-muted-foreground" role="status">编辑权限已失效，当前输入已保留，无法保存。</span> : null}
            <Button {...actionStyle("outline", "sm")} htmlType="button" onClick={requestClose} disabled={saving}>
              {referencesOnly || entry?.contentForm === "file" ? "关闭" : "取消"}
            </Button>
            {!referencesOnly && entry?.contentForm !== "file" ? <Button {...actionStyle("primary", "sm")} htmlType="button" onClick={() => void submit()} disabled={saving || readOnly} aria-busy={pending || undefined}>
              {pending ? "保存中…" : entry ? "保存为新修订" : "创建草稿"}
            </Button> : null}
          </div>
        </>
      )}
    </ModalDialog></DesignProvider>
  );
}

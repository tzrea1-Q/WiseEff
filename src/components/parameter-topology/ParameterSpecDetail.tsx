import { presentError } from "@/infrastructure/http/presentError";
import { useEffect, useRef, useState } from "react";
import { Button } from "antd";
import { DesignProvider } from "@/components/design-system/DesignProvider";
import { actionStyle } from "@/components/design-system/actionStyle";
import { SearchField } from "@/components/common/SearchField";
import { ModalDialog } from "@/components/common/ModalDialog";

/** Published knowledge entry referencing this definition (相关知识). */
export type SpecRelatedKnowledgeItem = {
  entryId: string;
  title: string;
  excerpt: string;
  updatedAt: string;
};

/**
 * Injected only when the caller holds `knowledge:view`; the section is hidden
 * otherwise. The list is published-only server-side (drafts never appear).
 */
export type SpecRelatedKnowledgeSource = {
  load: (specId: string) => Promise<SpecRelatedKnowledgeItem[]>;
  onOpenEntry?: (entryId: string) => void;
  link?: {
    search: (q: string) => Promise<{ entryId: string; title: string }[]>;
    add: (entryId: string, definitionId: string) => Promise<void>;
  };
};

type RelatedKnowledgeProps = {
  specId: string;
  source: SpecRelatedKnowledgeSource;
  allowLink?: boolean;
};

export function SpecRelatedKnowledgeSection(props: RelatedKnowledgeProps) {
  // An old write must never dismiss a new picker after the target or access changes.
  const scope = JSON.stringify([props.specId, Boolean(props.allowLink && props.source.link)]);
  return <DesignProvider><RelatedKnowledge key={scope} {...props} /></DesignProvider>;
}

function RelatedKnowledge({ specId, source, allowLink }: RelatedKnowledgeProps) {
  const [items, setItems] = useState<SpecRelatedKnowledgeItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [pickerOpen, setPickerOpen] = useState(false);
  const [refresh, setRefresh] = useState(0);

  const [request, setRequest] = useState({ source, refresh });
  if (request.source !== source || request.refresh !== refresh) {
    setRequest({ source, refresh });
    setLoading(true);
    setError("");
  }
  useEffect(() => {
    let cancelled = false;
    source
      .load(specId)
      .then((loaded) => {
        if (!cancelled) setItems(loaded);
      })
      .catch((loadError: unknown) => {
        if (!cancelled) {
          setError(presentError(loadError, "相关知识加载失败，请稍后重试。"));
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [source, specId, refresh]);

  return (
    <fieldset className="def-group" data-testid="spec-related-knowledge">
      <legend>相关知识</legend>
      <div className="def-group-fields def-group-fields--stack">
        {allowLink && source.link ? <Button {...actionStyle("outline")} htmlType="button" onClick={() => setPickerOpen(true)}>关联已有知识</Button> : null}
        {loading ? (
          <p className="muted small">正在加载相关知识…</p>
        ) : error ? (
          <div className="form-error" role="alert">
            {error}
            <Button {...actionStyle("link", "sm")} htmlType="button" onClick={() => setRefresh(value => value + 1)}>重试</Button>
          </div>
        ) : items.length === 0 ? (
          <p className="muted small">暂无引用该定义的已发布知识条目。</p>
        ) : (
          <ul className="param-admin-related-knowledge-list">
            {items.map((item) => {
              const content = <>
                <span className="param-admin-related-knowledge-item__title">{item.title}</span>
                {item.excerpt ? <span className="param-admin-related-knowledge-item__excerpt">{item.excerpt}</span> : null}
              </>;
              return <li key={item.entryId}>
                {source.onOpenEntry ? <Button
                  {...actionStyle("outline")} htmlType="button"
                  className="param-admin-related-knowledge-item"
                  onClick={() => source.onOpenEntry?.(item.entryId)}
                >
                  {content}
                </Button> : <div className="flex w-full flex-col gap-1 rounded-md border bg-card px-3 py-2">{content}</div>}
              </li>;
            })}
          </ul>
        )}
        <p className="muted small">仅显示已发布条目；草稿与已归档不出现。</p>
      </div>
      {pickerOpen && source.link ? <ExistingKnowledgePicker link={source.link} definitionId={specId}
        onClose={() => setPickerOpen(false)} onLinked={() => { setPickerOpen(false); setRefresh((value) => value + 1); }} /> : null}
    </fieldset>
  );
}

function ExistingKnowledgePicker({ link, definitionId, onClose, onLinked }: {
  link: NonNullable<SpecRelatedKnowledgeSource["link"]>;
  definitionId: string;
  onClose: () => void;
  onLinked: () => void;
}) {
  const [q, setQ] = useState("");
  const [search, setSearch] = useState({ q: "" });
  const [items, setItems] = useState<{ entryId: string; title: string }[]>([]);
  const [loading, setLoading] = useState(true);
  const [pending, setPending] = useState(false);
  const submitting = useRef(false);
  const searchRef = useRef<HTMLInputElement>(null);
  const [error, setError] = useState("");
  const [request, setRequest] = useState({ link, search });
  if (request.link !== link || request.search !== search) {
    setRequest({ link, search });
    setLoading(true);
    setItems([]);
    setError("");
  }
  useEffect(() => {
    let cancelled = false;
    link.search(search.q).then((loaded) => { if (!cancelled) setItems(loaded); })
      .catch((failure: unknown) => { if (!cancelled) setError(presentError(failure, "知识条目加载失败，请重试。")); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [link, search]);
  async function add(entryId: string) {
    if (submitting.current || loading) return;
    submitting.current = true;
    setPending(true);
    setError("");
    try {
      await link.add(entryId, definitionId);
      onLinked();
    } catch (failure) {
      submitting.current = false;
      setPending(false);
      setError(presentError(failure, "关联失败，请重试。"));
    }
  }
  return <ModalDialog open initialFocusRef={searchRef} onDismiss={pending ? undefined : onClose} backdropClassName="param-admin-modal-backdrop param-admin-modal-backdrop--nested"
    className="submission-dialog modal-card--md flex min-w-0 flex-col gap-4" describedBy>
    {({ titleId, descriptionId }) => <>
      <div className="submission-dialog-head"><div>
        <h2 id={titleId}>关联已有知识</h2>
        <p id={descriptionId}>选择可管理的未归档条目。草稿发布后才会显示在相关知识中。</p>
      </div></div>
      <form className="flex gap-2" onSubmit={(event) => {
        event.preventDefault();
        event.stopPropagation();
        if (submitting.current || (loading && search.q === q.trim())) return;
        setSearch({ q: q.trim() });
        searchRef.current?.focus();
      }}>
        <SearchField ref={searchRef} className="min-w-0 flex-1" ariaLabel="搜索已有知识" placeholder="输入知识标题或关键词"
          value={q} onValueChange={setQ} disabled={pending} loading={loading} />
        <Button {...actionStyle("primary")} htmlType="submit" disabled={pending || (loading && search.q === q.trim())}>搜索</Button>
      </form>
      {error ? <p role="alert" className="form-error">{error}</p> : null}
      <div className="min-h-0 overflow-y-auto" aria-busy={loading || pending}>
        {loading ? <p role="status">正在加载知识条目…</p> : items.length === 0 ? error ? null : <p role="status">没有可关联的知识条目，请调整搜索条件。</p> :
          <ul className="param-admin-related-knowledge-list">{items.map((item) => <li key={item.entryId}>
            <Button {...actionStyle("outline")} htmlType="button" className="param-admin-related-knowledge-item" aria-disabled={pending} onClick={() => void add(item.entryId)}>
              <span className="param-admin-related-knowledge-item__title">{item.title}</span>
            </Button>
          </li>)}</ul>}
      </div>
      <div className="dialog-actions">
        {pending && <span role="status">正在关联…</span>}
        <Button {...actionStyle("outline")} htmlType="button" disabled={pending} onClick={onClose}>取消</Button>
      </div>
    </>}
  </ModalDialog>;
}

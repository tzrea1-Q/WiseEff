import { Button } from "antd";
import { actionStyle } from "@/components/design-system/actionStyle";
import { DesignProvider } from "@/components/design-system/DesignProvider";
import { knowledgeEntryHref } from "@/domain/knowledge/citations";
import { useEffect, useState } from "react";
import { BookOpen } from "lucide-react";

import type { KnowledgeRepository } from "@/application/ports/KnowledgeRepository";
import type { KnowledgeSearchResult } from "@/domain/knowledge/types";
import { PanelHeader } from "@/workbenchUi";
import { presentError } from "@/infrastructure/http/presentError";

/**
 * Related published knowledge for a completed log-analysis record. The parent
 * renders this only for completed analyses and `knowledge:view` holders; the
 * section itself owns loading/error/empty honesty and the citation deep links.
 */
export function RelatedKnowledgeSection({
  logId,
  repository,
  onNavigate
}: {
  logId: string;
  repository: Pick<KnowledgeRepository, "relatedToLog">;
  onNavigate?: (path: string) => void;
}) {
  const [items, setItems] = useState<KnowledgeSearchResult[]>([]);
  const [phase, setPhase] = useState<"loading" | "ready" | "error">("loading");
  const [errorMessage, setErrorMessage] = useState("");
  const [reloadToken, setReloadToken] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setPhase("loading");
    setErrorMessage("");
    repository.relatedToLog(logId).then(
      (response) => {
        if (cancelled) return;
        setItems(response.items);
        setPhase("ready");
      },
      (error: unknown) => {
        if (cancelled) return;
        setErrorMessage(presentError(error, "服务暂时不可用，请稍后重试。"));
        setPhase("error");
      }
    );
    return () => {
      cancelled = true;
    };
  }, [logId, reloadToken, repository]);

  if (phase === "ready" && items.length === 0) return null;

  return (
    <DesignProvider><section
      className="analysis-card logs-v2-analysis logs-related-knowledge"
      aria-label="相关知识"
      data-testid="related-knowledge-section"
    >
      <PanelHeader title="相关知识" />
      {phase === "loading" ? (
        <p className="logs-related-knowledge__state" role="status">
          正在检索相关知识...
        </p>
      ) : phase === "error" ? (
        <div className="logs-related-knowledge__state logs-related-knowledge__state--error" role="alert">
          <span>{errorMessage}</span>
          <Button {...actionStyle("outline")} onClick={() => setReloadToken((token) => token + 1)}>
            重试
          </Button>
        </div>
      ) : (
        <ul className="logs-related-knowledge__list">
          {items.map((item) => (
            <li key={item.entryId}>
              {onNavigate ? <Button {...actionStyle("link")}
                className="logs-related-knowledge__entry"
                onClick={() => onNavigate(knowledgeEntryHref({ entryId: item.entryId }))}
              >
                <BookOpen size={14} aria-hidden />
                <span>{item.title}</span>
              </Button> : <span className="inline-flex items-center gap-1 font-semibold">
                <BookOpen size={14} aria-hidden />
                <span>{item.title}</span>
              </span>}
              <p className="logs-related-knowledge__excerpt">{item.excerpt}</p>
            </li>
          ))}
        </ul>
      )}
    </section></DesignProvider>
  );
}

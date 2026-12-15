import { type XiaozePromptDebugSnapshot } from "@wiseeff/xiaoze-protocol";
import { useEffect, useState, type MouseEvent } from "react";
import { Button } from "antd";
import { DesignProvider } from "@/components/design-system/DesignProvider";
import { actionStyle } from "@/components/design-system/actionStyle";
import { Check, ChevronDown, Code2, Copy } from "lucide-react";
import { formatLlmMessageBody, formatLlmMessageRole, formatPromptDebugCopyText } from "./xiaozePromptDebugFormat";

type XiaozePromptDebugPanelProps = {
  snapshot: XiaozePromptDebugSnapshot;
};

function DebugSection({ title, children }: { title: string; children: string }) {
  return (
    <section className="xiaoze-prompt-debug__section">
      <h4 className="xiaoze-prompt-debug__section-title">{title}</h4>
      <pre className="xiaoze-prompt-debug__pre" role="region" aria-label={title}
        tabIndex={0 /* eslint-disable-line jsx-a11y/no-noninteractive-tabindex -- Prompt sections scroll by keyboard. */}>{children}</pre>
    </section>
  );
}

function LlmMessageTrace({ messages }: { messages: unknown[] }) {
  if (messages.length === 0) {
    return <DebugSection title="LLM 交互 (0 条)" children="(empty)" />;
  }

  return (
    <section className="xiaoze-prompt-debug__section">
      <h4 className="xiaoze-prompt-debug__section-title">LLM 交互 ({messages.length} 条)</h4>
      <ol className="xiaoze-prompt-debug__trace">
        {messages.map((message, index) => {
          const role = formatLlmMessageRole(message);
          const body = formatLlmMessageBody(message);
          return (
            <li key={`${index}-${role}`} className="xiaoze-prompt-debug__trace-item">
              <div className="xiaoze-prompt-debug__trace-header">
                <span className="xiaoze-prompt-debug__trace-index">#{index + 1}</span>
                <span className="xiaoze-prompt-debug__trace-role">{role}</span>
              </div>
              <pre className="xiaoze-prompt-debug__pre" role="region" aria-label={`${role} #${index + 1}`}
                tabIndex={0 /* eslint-disable-line jsx-a11y/no-noninteractive-tabindex -- Long traces scroll by keyboard. */}>{body || "(empty)"}</pre>
            </li>
          );
        })}
      </ol>
    </section>
  );
}

export function XiaozePromptDebugPanel({ snapshot }: XiaozePromptDebugPanelProps) {
  return <PromptDetails key={snapshot.threadId} snapshot={snapshot} />;
}

function PromptDetails({ snapshot }: XiaozePromptDebugPanelProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [copyState, setCopyState] = useState<"idle" | "pending" | "copied" | "failed">("idle");
  const copied = copyState === "copied";
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopyState("idle"), 1600);
    return () => window.clearTimeout(timer);
  }, [copied]);

  async function handleCopy(event: MouseEvent<HTMLElement>) {
    event.stopPropagation();
    if (copyState === "pending") return;
    setCopyState("pending");
    try {
      await navigator.clipboard.writeText(formatPromptDebugCopyText(snapshot));
      setCopyState("copied");
    } catch {
      setCopyState("failed");
    }
  }

  return (
    <section className="xiaoze-prompt-debug">
      <DesignProvider>
        <div className="xiaoze-prompt-debug__header">
          <Button
            {...actionStyle("ghost", "sm")}
            htmlType="button"
            className="xiaoze-prompt-debug__toggle"
            aria-expanded={isOpen}
            onClick={() => setIsOpen((open) => !open)}
          >
            <span className="xiaoze-prompt-debug__icon" aria-hidden="true">
              <Code2 size={14} />
            </span>
            <span className="xiaoze-prompt-debug__label">完整提示词</span>
            <ChevronDown size={16} className={isOpen ? "xiaoze-prompt-debug__chevron is-open" : "xiaoze-prompt-debug__chevron"} />
          </Button>
          <Button
            {...actionStyle("outline", "sm")}
            htmlType="button"
            aria-disabled={copyState === "pending"}
            className="xiaoze-prompt-debug__copy"
            aria-label={copied ? "已复制完整提示词" : "复制完整提示词"}
            title={copied ? "已复制" : "复制完整提示词"}
            onClick={(event) => void handleCopy(event)}
          >
            {copied ? <Check size={14} /> : <Copy size={14} />}
          </Button>
        </div>
      </DesignProvider>
      {copyState === "failed" && <p role="alert">复制失败，请重试或展开后手动复制。</p>}
      {isOpen ? (
        <div className="xiaoze-prompt-debug__body">
          {snapshot.model ? <DebugSection title="Model" children={snapshot.model} /> : null}
          <DebugSection title="User message" children={snapshot.userMessage} />
          <DebugSection title="Page context" children={JSON.stringify(snapshot.context, null, 2)} />
          <DebugSection title="System policy" children={snapshot.system.policy} />
          <DebugSection title="Tool catalog" children={snapshot.system.toolCatalog} />
          <DebugSection title="Tool definitions" children={JSON.stringify(snapshot.tools, null, 2)} />
          <LlmMessageTrace messages={snapshot.llmMessages} />
        </div>
      ) : null}
    </section>
  );
}

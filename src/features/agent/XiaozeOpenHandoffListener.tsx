import { useCopilotChatConfiguration } from "@copilotkit/react-core/v2";
import { useEffect } from "react";
import { XIAOZE_OPEN_HANDOFF_EVENT, type XiaozeOpenHandoffDetail } from "./xiaozeOpenHandoff";
import { writeXiaozePopupOpenSession } from "./xiaozePopupOpenState";

export function XiaozeOpenHandoffListener({ onInputChange, inputValue }: {
  onInputChange?: (value: string) => void;
  inputValue?: string;
}) {
  const configuration = useCopilotChatConfiguration();
  const setModalOpen = configuration?.setModalOpen;

  useEffect(() => {
    const handler = (event: Event) => {
      writeXiaozePopupOpenSession(true);
      setModalOpen?.(true);

      const customEvent = event as CustomEvent<XiaozeOpenHandoffDetail>;
      const detail = customEvent.detail;
      let promptText = "";

      if (detail?.text) {
        promptText = detail.text;
      } else if (detail?.preset) {
        if (detail.preset === "knowledge-ask") {
          promptText = "请问当前知识库中有哪些相关规约或排查经验？";
        } else if (detail.preset === "log-domain-governance") {
          promptText = "请协助排查并治理当前日志领域的未分类模式。";
        } else {
          promptText = detail.preset;
        }
      }

      // Fill the current controlled composer directly. A delayed DOM query can
      // land in another thread or overwrite a question the user already typed.
      if (promptText && !inputValue?.trim()) onInputChange?.(promptText);
      if (!document.querySelector(".xiaoze-approval-backdrop")) {
        document.querySelector<HTMLTextAreaElement>('[data-testid="copilot-chat-textarea"]')?.focus();
      }
    };

    window.addEventListener(XIAOZE_OPEN_HANDOFF_EVENT, handler);
    return () => window.removeEventListener(XIAOZE_OPEN_HANDOFF_EVENT, handler);
  }, [setModalOpen, inputValue, onInputChange]);

  return null;
}

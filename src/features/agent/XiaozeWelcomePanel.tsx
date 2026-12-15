import { BookOpenCheck, ShieldCheck, Sparkles } from "lucide-react";
import { Button } from "antd";
import { DesignProvider } from "@/components/design-system/DesignProvider";
import { actionStyle } from "@/components/design-system/actionStyle";
import { dispatchXiaozeOpenHandoff } from "./xiaozeOpenHandoff";

const CAPABILITIES = [
  {
    icon: BookOpenCheck,
    title: "页面感知答疑",
    description: "解读您有权查看的参数、日志和调试结果。"
  },
  {
    icon: Sparkles,
    title: "行动建议",
    description: "给出处理建议，并列出参考依据。"
  },
  {
    icon: ShieldCheck,
    title: "审批后执行",
    description: "写入或操作设备前须经您批准，原有审核仍生效。"
  }
] as const;

const STARTER_PROMPTS = [
  "如何申请参数修改权限？",
  "帮我分析最近一条错误日志",
  "检查当前页面相关服务状态"
] as const;

export function XiaozeWelcomePanel() {
  const handlePromptClick = (prompt: string) => {
    dispatchXiaozeOpenHandoff(prompt);
  };

  return (
    <section className="xiaoze-welcome" aria-label="小泽欢迎引导" data-testid="xiaoze-welcome-panel">
      <div className="xiaoze-welcome__hero">
        <p className="xiaoze-welcome__eyebrow">WiseEff 智能助手</p>
        <h2 className="xiaoze-welcome__title">有什么可以帮您的？</h2>
        <p className="xiaoze-welcome__subtitle">
          我是小泽，可以结合当前页面帮您排查问题。
        </p>
      </div>
      <ul className="xiaoze-welcome__capabilities">
        {CAPABILITIES.map((item) => {
          const Icon = item.icon;
          return (
            <li key={item.title} className="xiaoze-welcome__capability">
              <span className="xiaoze-welcome__capability-icon" aria-hidden="true">
                <Icon size={16} />
              </span>
              <span className="xiaoze-welcome__capability-copy">
                <strong>{item.title}</strong>
                <span>{item.description}</span>
              </span>
            </li>
          );
        })}
      </ul>
      <div className="xiaoze-welcome__prompts" data-testid="xiaoze-starter-prompts">
        <p className="xiaoze-welcome__prompt-title">您可以试着问我</p>
        <DesignProvider>
          <div className="xiaoze-welcome__prompt-pills">
            {STARTER_PROMPTS.map((prompt) => (
              <Button
                {...actionStyle("outline", "sm")}
                key={prompt}
                htmlType="button"
                className="xiaoze-welcome__prompt-pill"
                onClick={() => handlePromptClick(prompt)}
              >
                <Sparkles size={13} aria-hidden="true" />
                <span>{prompt}</span>
              </Button>
            ))}
          </div>
        </DesignProvider>
      </div>
    </section>
  );
}

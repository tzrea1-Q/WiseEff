import { useEffect, useState, type ComponentProps } from "react";
import { ConfirmDialog } from "./common/ConfirmDialog";

const loadWizard = () => import("../ProjectParameterInitializationWizard");
type WizardModule = Awaited<ReturnType<typeof loadWizard>>;
type Props = ComponentProps<WizardModule["ProjectParameterInitializationWizard"]>;

// Keep the shell and any unsaved work mounted if the on-demand chunk fails.
export function ProjectInitializationLoader({ load = loadWizard, ...props }: Props & { load?: typeof loadWizard }) {
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<WizardModule | "failed" | null>(null);
  useEffect(() => {
    let active = true;
    load().then(module => { if (active) setResult(module); }, () => { if (active) setResult("failed"); });
    return () => { active = false; };
  }, [attempt, load]);

  if (result && result !== "failed") return <result.ProjectParameterInitializationWizard {...props} />;
  const failed = result === "failed";
  return <ConfirmDialog open title="打开项目初始化向导"
    description={failed ? "暂时无法打开向导，请检查网络后重试。" : "正在加载项目初始化向导…"}
    confirmLabel={failed ? "重试" : "加载中…"} confirmDisabled={!failed}
    onConfirm={() => { setResult(null); setAttempt(value => value + 1); }}
    onCancel={props.onClose} />;
}

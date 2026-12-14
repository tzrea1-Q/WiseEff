import { Button } from "antd";
import { actionStyle } from "@/components/design-system/actionStyle";
import { DesignProvider } from "@/components/design-system/DesignProvider";
import { Activity, PanelRight, Rows3 } from "lucide-react";

import type { InspectorLevel } from "./workbenchInspectorModel";

export type WorkbenchShellChromeProps = {
  opsError: string | null;
  opsMessage: string | null;
  canAdmin: boolean;
  narrowViewport: boolean;
  inspectorOpen: boolean;
  inspectorLevel: InspectorLevel;
  onOpenActivity: () => void;
  onInspectorToggle: () => void;
  tasksOpen: boolean;
  onTasksToggle: () => void;
};

export function WorkbenchShellChrome({
  opsError,
  opsMessage,
  narrowViewport,
  inspectorOpen,
  inspectorLevel,
  onOpenActivity,
  onInspectorToggle,
  tasksOpen,
  onTasksToggle
}: WorkbenchShellChromeProps) {
  return (
    <DesignProvider>
      {opsError ? (
        <p className="configuration-workbench__ops-banner" role="alert">
          {opsError}
        </p>
      ) : null}
      {opsMessage ? (
        <p className="configuration-workbench__ops-banner" role="status">
          {opsMessage}
        </p>
      ) : null}
      {narrowViewport ? (
        <nav className="configuration-workbench__mobile-tools" aria-label="工作台区域">
          <Button {...actionStyle("outline")} htmlType="button" className="configuration-workbench__mobile-tool"
            aria-label="活动"
            aria-pressed={inspectorOpen && inspectorLevel === "activity"}
            onClick={onOpenActivity}
          >
            <Activity size={16} aria-hidden="true" />
            活动
          </Button>
          <Button {...actionStyle("outline")} htmlType="button" className="configuration-workbench__mobile-tool"
            aria-label="检查器"
            aria-expanded={inspectorOpen}
            onClick={onInspectorToggle}
          >
            <PanelRight size={16} aria-hidden="true" />
            检查器
          </Button>
          <Button {...actionStyle("outline")} htmlType="button" className="configuration-workbench__mobile-tool"
            aria-label="任务面板"
            aria-expanded={tasksOpen}
            onClick={onTasksToggle}
          >
            <Rows3 size={16} aria-hidden="true" />
            任务
          </Button>
        </nav>
      ) : null}
    </DesignProvider>
  );
}

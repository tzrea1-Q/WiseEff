import { Upload } from "lucide-react";
import { Button } from "antd";
import { DesignProvider } from "@/components/design-system/DesignProvider";
import { actionStyle } from "@/components/design-system/actionStyle";
import { useContext, useMemo, useState, type Dispatch } from "react";
import type { AppAction } from "@/application/state/appState";
import type { ParameterPageActions } from "@/app/routes";
import type { WiseEffRuntimeMode } from "@/infrastructure/http/runtimeMode";
import type { ParameterRecord, Project } from "@/domain/prototype/types";
import { ParameterImportWizard } from "@/components/ParameterImportWizard/ParameterImportWizard";
import { TopBarActionsContext, useTopBarActions } from "@/components/layout";
import { useRefreshParameterAdminRecentAudits } from "./useRefreshParameterAdminRecentAudits";
import type { ApiClient } from "@/infrastructure/http/apiClient";

type ProjectValueBulkImportActionProps = {
  onProjectCreated?: () => void;
  apiClient?: ApiClient;
  projects: Project[];
  parameters: ParameterRecord[];
  activeProjectId: string;
  dispatch: Dispatch<AppAction>;
  onNavigate: (path: string) => void;
  parameterActions?: ParameterPageActions;
  runtimeMode?: WiseEffRuntimeMode;
};

export function ProjectValueBulkImportAction({
  onProjectCreated,
  apiClient,
  projects,
  parameters,
  activeProjectId,
  dispatch,
  onNavigate,
  parameterActions,
  runtimeMode = "mock"
}: ProjectValueBulkImportActionProps) {
  const refreshRecentAudits = useRefreshParameterAdminRecentAudits(apiClient);
  const topBarContext = useContext(TopBarActionsContext);
  const [open, setOpen] = useState(false);

  const wrappedActions = useMemo((): ParameterPageActions | undefined => {
    if (!parameterActions) {
      return undefined;
    }
    return {
      ...parameterActions,
      async applyImportBatch(input) {
        const result = await parameterActions.applyImportBatch(input);
        await refreshRecentAudits(activeProjectId);
        return result;
      }
    };
  }, [activeProjectId, parameterActions, refreshRecentAudits]);

  const importButton = (
    <DesignProvider><Button
      {...actionStyle("primary")} htmlType="button"
      icon={<Upload size={16} aria-hidden="true" />}
      aria-label="打开项目值批量导入"
      onClick={() => setOpen(true)}
    >
      项目值批量导入
    </Button></DesignProvider>
  );

  useTopBarActions(importButton, []);

  return (
    <>
      {!topBarContext ? (
        <div className="param-admin-project-actions" role="region" aria-label="项目值批量导入">
          {importButton}
        </div>
      ) : null}

      <ParameterImportWizard
        onProjectCreated={onProjectCreated}
        apiClient={apiClient}
        open={open}
        onClose={() => setOpen(false)}
        projects={projects}
        parameters={parameters}
        activeProjectId={activeProjectId}
        parameterActions={wrappedActions}
        dispatch={dispatch}
        onNavigate={onNavigate}
        runtimeMode={runtimeMode}
      />
    </>
  );
}

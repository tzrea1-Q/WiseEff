import { ProjectSelectControl, ProjectTree } from "@/components/common/ProjectTree";
import { ModalDialog } from "@/components/common/ModalDialog";
import { Button } from "antd";
import { actionStyle } from "@/components/design-system/actionStyle";
import { DesignProvider } from "@/components/design-system/DesignProvider";

type ProjectOption = { value: string; label: string; code?: string; platformNames?: readonly string[] };

export default function ProjectDestinationDialog({ projectOptions, onClose, onChoose }: {
  projectOptions: ProjectOption[];
  onClose: () => void;
  onChoose: (value: string) => void;
}) {
  return (
    <DesignProvider>
      <ModalDialog open onDismiss={onClose} className="confirm-dialog grid gap-3" describedBy>
        {({ titleId, descriptionId }) => (
          <>
            <h2 className="text-lg font-semibold" id={titleId}>选择要查看的项目</h2>
            <p className="muted" id={descriptionId}>当前卡片汇总全部授权项目。请选择要查看参数的项目。</p>
            {projectOptions.length >= 20 ? (
              <ProjectSelectControl ariaLabel="选择项目" value="" placeholder="选择项目"
                options={projectOptions} onValueChange={onChoose} />
            ) : projectOptions.length === 0 ? <p>当前没有可查看的项目。</p> : (
              <div className="max-h-80 overflow-auto">
                <ProjectTree items={projectOptions} projectId={project => project.value} platformNames={project => project.platformNames}>{project => (
                  <Button {...actionStyle("outline")} key={project.value} htmlType="button" title={project.label}
                    className="max-w-full" onClick={() => onChoose(project.value)}>
                    <span className="truncate">{project.label}</span>
                  </Button>
                )}</ProjectTree>
              </div>
            )}
            <div className="dialog-actions">
              <Button {...actionStyle("outline")} htmlType="button" onClick={onClose}>取消</Button>
            </div>
          </>
        )}
      </ModalDialog>
    </DesignProvider>
  );
}

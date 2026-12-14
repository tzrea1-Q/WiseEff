import { Button } from "antd";
import { DesignProvider } from "@/components/design-system/DesignProvider";
import { actionStyle } from "@/components/design-system/actionStyle";

export type WorkbenchSetupGateProps = {
  configSetsLoading: boolean;
  configSetsError: string;
  onConfigSetsRetry: () => void;
  selectedConfigSet: { id: string } | null;
  canAdmin: boolean;
  onCreateConfigSet?: () => void;
  onImportPackage?: () => void;
};

export function WorkbenchSetupGate({
  configSetsLoading,
  configSetsError,
  onConfigSetsRetry,
  selectedConfigSet,
  canAdmin,
  onCreateConfigSet,
  onImportPackage
}: WorkbenchSetupGateProps) {
  if (configSetsLoading) {
    return (
      <div className="configuration-workbench__setup-state" role="status">
        正在加载配置…
      </div>
    );
  }

  if (configSetsError) {
    return (
      <DesignProvider><div className="configuration-workbench__setup-state" role="alert">
        <strong>配置加载失败</strong>
        <p>{configSetsError}</p>
        <Button {...actionStyle("outline")} htmlType="button" onClick={onConfigSetsRetry}>
          重试配置
        </Button>
      </div></DesignProvider>
    );
  }

  if (!selectedConfigSet) {
    return (
      <DesignProvider><div className="configuration-workbench__setup-state" role="status">
        <strong>项目还没有配置</strong>
        {canAdmin ? (
          <>
            <p>先创建配置，再添加需要管理的文件。</p>
            {onCreateConfigSet ? <Button {...actionStyle("primary")} htmlType="button" onClick={onCreateConfigSet}>新建配置</Button> : <p>在「配置」菜单中选择「新建配置…」。</p>}
            {onImportPackage ? <Button {...actionStyle("outline")} htmlType="button" onClick={onImportPackage}>导入完整配置…</Button> : null}
          </>
        ) : (
          <p>请联系项目管理员创建配置并添加文件。</p>
        )}
      </div></DesignProvider>
    );
  }

  return null;
}

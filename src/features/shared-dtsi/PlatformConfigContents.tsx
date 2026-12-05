import { useId, useState } from "react";
import type { DtsPlatformVersionInput } from "@wiseeff/dto-schemas";
import { buildTexts } from "@/application/project-configuration/dtsBuildSettings";
import { WorkbenchDtsEditor } from "@/components/project-configuration-workbench/WorkbenchDtsEditor";
import { PinLabel } from "@/components/project-configuration-workbench/WorkbenchInitialPinsDialog";
import type { createSharedDtsiClient } from "@/infrastructure/http/sharedDtsiClient";
import "./platform-config-contents.css";

type Props = {
  value: DtsPlatformVersionInput;
  shared: ReturnType<typeof createSharedDtsiClient>;
  sourceExpanded?: boolean;
  sourceHref?: (resourceId: string, versionId: string) => string;
};

export function PlatformConfigContents({ value, shared, sourceExpanded = false, sourceHref }: Props) {
  const [open, setOpen] = useState(sourceExpanded);
  const editorId = useId();
  const build = buildTexts(value.buildInputs);
  return <div className="platform-config-contents">
    <details open={open} onToggle={event => setOpen(event.currentTarget.open)} className="platform-config-contents__source">
      <summary>config.dts 源码</summary>
      {open && <div className="shared-dtsi-source"><WorkbenchDtsEditor sessionKey={editorId} resetKey={value.configSource}
        text={value.configSource} ariaLabel="config.dts 源码" readOnly /></div>}
    </details>
    <div className="platform-config-contents__settings">
      <section aria-label="固定 DTSI 资源包">
        <h2>固定 DTSI 资源包</h2>
        {value.pins.length > 1 && <p>优先级从低到高</p>}
        {value.pins.length ? <ol>{value.pins.map(pin => {
          const label = <PinLabel pin={pin} client={shared} />;
          return <li key={pin.versionId}>{sourceHref
            ? <a href={sourceHref(pin.resourceId, pin.versionId)} target="_blank" rel="noreferrer">{label}</a>
            : label}
            <span>挂载目录 · {pin.mountPath || "资源原路径"}</span>
          </li>;
        })}</ol> : <p>未引用资源包</p>}
      </section>
      <section aria-label="构建设置">
        <h2>构建设置</h2>
        {!!value.projectProvidedPaths?.length && <><h3>由项目提供的源码</h3><ul>{value.projectProvidedPaths.map(path => <li key={path}><code>{path}</code></li>)}</ul></>}
        {build.paths || build.defines ? <dl>
          {build.paths && <><dt>头文件搜索目录</dt><dd>{build.paths}</dd></>}
          {build.defines && <><dt>预处理宏</dt><dd>{build.defines}</dd></>}
        </dl> : <p>使用默认设置</p>}
      </section>
    </div>
  </div>;
}

import { sharedDtsiPlatformIncludeKey, type SharedDtsiPlatformInclude } from "@wiseeff/dto-schemas";
import { DesignProvider } from "@/components/design-system/DesignProvider";
import { actionStyle } from "@/components/design-system/actionStyle";
import { Button } from "antd";

export function SharedDtsiPlatformIncludes({ includes, onRemove, sourceHref, disabled = false }: {
  includes?: SharedDtsiPlatformInclude[];
  onRemove?: (include: SharedDtsiPlatformInclude) => void;
  sourceHref?: (include: SharedDtsiPlatformInclude) => string;
  disabled?: boolean;
}) {
  if (!includes?.length) return null;
  return <DesignProvider><details open className="shared-dtsi-platform-includes">
    <summary>由平台提供的引用（{includes.length}）</summary>
    <ul>{includes.map(include => {
      const location = `${include.sourceName}:${include.line}:${include.column}`;
      return <li key={sharedDtsiPlatformIncludeKey(include)}>
        {sourceHref ? <a href={sourceHref(include)}>{location}</a> : <span>{location}</span>}
        <code>{include.directive} {include.quoted ? `"${include.target}"` : `<${include.target}>`}</code>
        {onRemove && <Button {...actionStyle("ghost", "sm")} htmlType="button" disabled={disabled}
          aria-label={`撤销 ${location} 的平台提供声明`} onClick={() => onRemove(include)}>撤销声明</Button>}
      </li>;
    })}</ul>
  </details></DesignProvider>;
}

export function SharedDtsiPartialSemantics({ entries, title = "待平台补全的语义检查" }: { entries?: string[]; title?: string }) {
  if (!entries?.length) return null;
  return <details className="shared-dtsi-platform-includes">
    <summary>{title}（{entries.length} 个入口）</summary>
    <ul>{entries.map(entry => <li key={entry}><code>{entry}</code></li>)}</ul>
  </details>;
}

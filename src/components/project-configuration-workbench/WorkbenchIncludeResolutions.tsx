import { Button } from "antd";
import { DesignProvider } from "@/components/design-system/DesignProvider";
import { actionStyle } from "@/components/design-system/actionStyle";
import { useState } from "react";
import { SearchField } from "@/components/common/SearchField";
import type { MemberAdditionPreview } from "@/infrastructure/http/canonicalMemberAdditionClient";

export function WorkbenchIncludeResolutions({items, expanded = false, organizationId}: {
  items: NonNullable<MemberAdditionPreview["includeResolutions"]>; expanded?: boolean; organizationId?: string;
}) {
  const [filter, setFilter] = useState(""), [offset, setOffset] = useState(0);
  const query = filter.trim().toLocaleLowerCase();
  const matches = !query ? items : items.filter(row => [row.entryFile, row.sourceName, row.requestedPath, row.targetSourceName]
    .some(value => value.toLocaleLowerCase().includes(query)));
  const pageSize = 30;
  return <DesignProvider><details open={expanded || undefined}>
    <summary>实际引用来源（{items.length}）</summary>
    {items.length > pageSize && <SearchField ariaLabel="筛选实际引用来源" placeholder="搜索引用路径" value={filter}
      onValueChange={value => {setFilter(value); setOffset(0);}} />}
    {matches.length ? <table className="workbench-platform-resolutions">
      <thead><tr><th scope="col">入口 / 引用位置</th><th scope="col">include 路径</th><th scope="col">实际来源</th></tr></thead>
      <tbody>{matches.slice(offset, offset + pageSize).map((row, index) => {
        const url = row.resourceId && row.versionId
          ? "/parameter-admin/sources?" + new URLSearchParams({resource: row.resourceId, version: row.versionId, ...(organizationId ? {organization:organizationId} : {})}) : undefined;
        return <tr key={offset + index}><td>{row.entryFile}<br /><code>{row.sourceName}:{row.line}</code></td><td><code>{row.requestedPath}</code></td>
          <td>{row.origin === "project" ? "本项目" : row.resourceName ? row.resourceName + (row.resourceVersion !== undefined ? " · v" + row.resourceVersion : "") : "平台来源"} · <code>{row.targetSourceName}</code>
            {url && <><br /><a href={url} target="_blank" rel="noreferrer">查看固定资源版本</a></>}
            {row.targetFileVersionId && <details><summary>文件版本</summary><code>{row.targetFileVersionId}</code></details>}
          </td></tr>;
      })}</tbody>
    </table> : <p>{items.length ? "未找到匹配的引用。" : "本次配置没有活跃的文件引用。"}</p>}
    {matches.length > pageSize && <nav aria-label="引用来源分页">
      <Button {...actionStyle("ghost", "sm")} htmlType="button" disabled={offset === 0} onClick={() => setOffset(offset - pageSize)}>上一页</Button>
      <span>{Math.floor(offset / pageSize) + 1} / {Math.ceil(matches.length / pageSize)}</span>
      <Button {...actionStyle("ghost", "sm")} htmlType="button" disabled={offset + pageSize >= matches.length} onClick={() => setOffset(offset + pageSize)}>下一页</Button>
    </nav>}
  </details></DesignProvider>;
}

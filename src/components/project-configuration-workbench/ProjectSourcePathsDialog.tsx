import { useState } from "react";
import { ModalDialog } from "@/components/common/ModalDialog";
import { SearchField } from "@/components/common/SearchField";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { isProjectSourcePath } from "@/domain/dts/projectSourcePath";
import { draftInputError, type EditableProjectSource, type ImportedProjectSource } from "./projectSourceFiles";

export type DirectorySelection = {name: string; members: ImportedProjectSource[]; ignored: number};
type Props = {
  selection: DirectorySelection | "prefix";
  files: EditableProjectSource[];
  required: string[];
  onCancel: () => void;
  onImport: (members: ImportedProjectSource[], ignored: number) => void;
  onRename: (files: EditableProjectSource[], required: string[], first: EditableProjectSource, count: number) => void;
};

export function ProjectSourcePathsDialog(props: Props) {
  const importing = props.selection !== "prefix";
  return <ModalDialog open describedBy onDismiss={props.onCancel} backdropClassName="param-admin-modal-backdrop"
    className="workbench-source-save-dialog workbench-source-save-dialog--save project-source-paths">
    {({titleId, descriptionId}) => <>
      <header className="workbench-source-save-dialog__header">
        <h2 id={titleId}>{importing ? "预览目录导入" : "批量添加前缀"}</h2>
        <p id={descriptionId}>{importing ? "确认后更新草稿中的同路径文件。保存草稿后才会上传。" :
          "勾选要移动的文件。同步更新必备路径，源码中的 include 由你核对。"}</p>
      </header>
      {props.selection === "prefix" ? <PrefixForm {...props} /> : <DirectoryForm {...props} selection={props.selection} />}
    </>}
  </ModalDialog>;
}

function DirectoryForm({selection, files, onCancel, onImport}: Props & {selection: DirectorySelection}) {
  const [keep, setKeep] = useState(true);
  const incoming = keep ? selection.members.map(file => ({...file, sourceName:selection.name + "/" + file.sourceName})) : selection.members;
  const existing = new Set(files.map(file => file.sourceName.normalize("NFC")));
  const seen = new Set<string>();
  const replacements: string[] = [], additions: string[] = [];
  let problem = "";
  for (const {sourceName} of incoming) {
    if (!isProjectSourcePath(sourceName)) problem ||= "无效的项目路径：" + sourceName;
    if (seen.has(sourceName)) problem ||= "目录中存在重复路径：" + sourceName;
    seen.add(sourceName);
    (existing.has(sourceName) ? replacements : additions).push(sourceName);
  }
  if (existing.size !== files.length) problem ||= "请先处理草稿中的重复路径。";
  return <>
    <div className="workbench-project-sources__body">
      <div className="workbench-project-sources__tools">
        <label><input type="radio" name="directory-mode" checked={keep} onChange={() => setKeep(true)} />保留所选目录</label>
        <label><input type="radio" name="directory-mode" checked={!keep} onChange={() => setKeep(false)} />仅导入目录内容</label>
      </div>
      <p role="status">{selection.name} · 新增 {additions.length} 个，覆盖 {replacements.length} 个，忽略 {selection.ignored} 项</p>
      <ul aria-label="导入路径" key={String(keep)}>
        {replacements.map((path, i) => <li key={"old-" + i}><strong>覆盖</strong><code>{path}</code></li>)}
        {additions.map((path, i) => <li key={"new-" + i}><span>新增</span><code>{path}</code></li>)}
      </ul>
      {problem && <p role="alert">{problem}</p>}
    </div>
    <footer className="workbench-source-save-dialog__footer">
      <Button variant="outline" onClick={onCancel}>取消</Button>
      <Button disabled={Boolean(problem)} onClick={() => onImport(incoming, selection.ignored)}>
        {replacements.length ? "确认导入并覆盖 " + replacements.length + " 个文件" : "确认导入"}
      </Button>
    </footer>
  </>;
}

function PrefixForm({files, required, onCancel, onRename}: Props) {
  const [prefix, setPrefix] = useState("");
  const [filter, setFilter] = useState("");
  const [checked, setChecked] = useState(new Set<string>());
  const visible = files.filter(file => file.sourceName.toLowerCase().includes(filter.trim().toLowerCase()));
  const all = visible.length > 0 && visible.every(file => checked.has(file.key));
  function toggle(rows: EditableProjectSource[], value: boolean) {
    const next = new Set(checked);
    for (const row of rows) {
      if (value) next.add(row.key);
      else next.delete(row.key);
    }
    setChecked(next);
  }
  const directory = prefix.trim().replace(/\/$/u, "");
  const targets = new Map<string,string>();
  const members = files.map(file => {
    if (!checked.has(file.key)) return file;
    const sourceName = directory + "/" + file.sourceName;
    targets.set(file.sourceName, sourceName);
    return {...file, sourceName};
  });
  const nextRequired = [...new Set(required.map(path => targets.get(path) ?? path))];
  const first = members.find(file => checked.has(file.key));
  const problem = !directory || !first ? "" : draftInputError(files, required) || draftInputError(members, nextRequired);
  return <>
    <div className="workbench-project-sources__body">
      <label>目录前缀<Input value={prefix} placeholder="例如 lcdkit3.0" maxLength={240} onChange={event => setPrefix(event.target.value)} /></label>
      <SearchField ariaLabel="筛选待移动文件" placeholder="按原路径筛选" value={filter} onValueChange={setFilter} />
      <div className="workbench-project-sources__heading">
        <label><input type="checkbox" checked={all} disabled={!visible.length} onChange={() => toggle(visible, !all)} />全选筛选结果（{visible.length}）</label>
        <span>已选 {checked.size} 个文件</span>
      </div>
      <ul aria-label="待移动文件">
        {visible.map(file => <li key={file.key}><label>
          <input type="checkbox" aria-label={file.sourceName} checked={checked.has(file.key)} onChange={event => toggle([file], event.target.checked)} />
          <code>{directory && checked.has(file.key) && <b>{directory}/</b>}{file.sourceName}</code>
        </label></li>)}
        {!visible.length && <li>未找到匹配的路径。</li>}
      </ul>
      {problem && <p role="alert">{problem}</p>}
    </div>
    <footer className="workbench-source-save-dialog__footer">
      <Button variant="outline" onClick={onCancel}>取消</Button>
      <Button disabled={!first || !directory || Boolean(problem)} onClick={() => first && onRename(members, nextRequired, first, checked.size)}>应用前缀</Button>
    </footer>
  </>;
}

import { useScopeChanged } from "@/hooks/useScopeKey";
import { Button, Input, Radio } from "antd";
import { DesignProvider } from "@/components/design-system/DesignProvider";
import { actionStyle } from "@/components/design-system/actionStyle";
import { useEffect, useRef, useState } from "react";
import { ModalDialog } from "@/components/common/ModalDialog";
import { FileDropZone } from "@/components/common/FileDropZone";
import { SelectControl } from "@/components/common/SelectControl";
import { SectionError, SectionSkeleton } from "@/components/common/SectionState";
import { WiseEffApiError } from "@/infrastructure/http/apiClient";
import { mockSkillTemplates } from "@/infrastructure/mock/logSkills";
import type { LogDomain } from "@/domain/logs/types";
import type { SkillAuthoringRepository, SkillTemplate } from "./types";
import "./skill-workspace.css";

export function CreateSkillDialog({ repository, apiMode, skills, onDismiss, onNavigate }: {
  repository?: Partial<SkillAuthoringRepository>; apiMode: boolean; skills: LogDomain[];
  onDismiss: () => void; onNavigate: (path: string) => void;
}) {
  const [templates, setTemplates] = useState<SkillTemplate[] | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [start, setStart] = useState("generic-text");
  const [copyId, setCopyId] = useState("");
  const [sample, setSample] = useState<File>();
  const [createdId, setCreatedId] = useState<string>();
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const nameRef = useRef<HTMLInputElement>(null);
  if (useScopeChanged(repository, apiMode, attempt)) {
    setLoadError(false);
    setTemplates(null);
  }
  useEffect(() => {
    let active = true;
    const load = apiMode ? repository?.listSkillTemplates?.() ?? Promise.reject(new Error("unavailable")) : Promise.resolve(mockSkillTemplates);
    void load.then((items) => { if (active) setTemplates(items); }).catch(() => { if (active) setLoadError(true); });
    return () => { active = false; };
  }, [apiMode, repository, attempt]);
  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!apiMode || pending) return;
    if (!name.trim()) { setError("请输入名称。"); nameRef.current?.focus(); return; }
    if (start === "copy" && !copyId) { setError("请选择要复制的技能。"); return; }
    if (sample && sample.size > 2 * 1024 * 1024) { setError("样例日志不能超过 2 MB。"); return; }
    setPending(true); setError("");
    let id = createdId;
    try {
      if (!id) {
        const skill = await repository!.createLogSkill!({ name: name.trim(), status: "draft", ...(description.trim() ? { description: description.trim() } : {}),
          startingPoint: start === "copy" ? { copyFromSkillId: copyId } : { templateId: start } });
        id = skill.id; setCreatedId(id);
      }
      if (sample) await repository!.replaceSkillSample!(id, sample);
      onNavigate(`/log-admin/skills/${encodeURIComponent(id)}`); onDismiss();
    } catch (cause) {
      setError(id ? "技能已创建，样例上传失败。请重试，或移除文件后打开技能。"
        : cause instanceof WiseEffApiError && cause.code === "CONFLICT" ? "已存在同名技能" : "创建技能失败，请重试。");
    } finally { setPending(false); }
  };
  return <DesignProvider><ModalDialog open onDismiss={pending ? undefined : onDismiss} initialFocusRef={nameRef} className="skill-authoring-dialog modal-card--md">
    {({ titleId }) => <form onSubmit={(event) => void submit(event)} noValidate>
      <h2 id={titleId}>新建技能</h2>
      <p>新技能先保存为未发布草稿，可编辑、测试，发布后用于分析。</p>
      <div className="grid gap-2"><label data-slot="label" className="text-sm font-medium" htmlFor="create-skill-name">名称</label><Input id="create-skill-name" ref={(control) => { nameRef.current = control?.input ?? null; }} required maxLength={120} value={name} disabled={pending || !!createdId}
        aria-invalid={error.includes("名称") || error === "已存在同名技能" || undefined} aria-describedby={error ? "create-skill-error" : undefined}
        onChange={(e) => setName(e.target.value)} /></div>
      <div className="grid gap-2"><label data-slot="label" className="text-sm font-medium" htmlFor="create-skill-description">描述（可选）</label><Input.TextArea id="create-skill-description" rows={2} maxLength={2000} value={description} disabled={pending || !!createdId} onChange={(e) => setDescription(e.target.value)} /></div>
      {loadError ? <SectionError message="无法加载技能模板" onRetry={() => setAttempt((n) => n + 1)} /> : !templates ? <SectionSkeleton label="正在加载技能模板" />
        : <fieldset disabled={pending || !!createdId}><legend className="text-sm font-medium">起点</legend>
          <div className="skill-template-grid">
          {[...templates, { id: "copy", label: "复制已有技能", description: "复制草稿，若无草稿则复制当前发布版本。" }].map((item) =>
            <Radio key={item.id} className="skill-template-choice" name="skill-start" value={item.id} checked={start === item.id} onChange={() => setStart(item.id)} disabled={pending || !!createdId}>
              <span className="skill-template-description"><strong>{item.label}</strong><small title={item.description}>{item.description}</small></span></Radio>)}
          </div>
          {start === "copy" ? <div className="grid gap-2"><label data-slot="label" className="text-sm font-medium" htmlFor="create-skill-source">来源技能</label><SelectControl id="create-skill-source" ariaLabel="来源技能" value={copyId} onValueChange={setCopyId} placeholder="请选择技能" disabled={pending || !!createdId}
            options={skills.map((skill) => ({ value: skill.id, label: skill.name }))} />{!skills.length ? <small>当前没有可复制的技能。</small> : null}</div> : null}
        </fieldset>}
      <div className="grid gap-2"><label data-slot="label" className="text-sm font-medium" htmlFor="create-skill-sample">样例日志（可选）</label>
        <FileDropZone id="create-skill-sample" label="样例日志（可选）" disabled={pending} files={sample ? [sample] : []}
          onSelect={(files) => setSample(files[0])} onRemove={() => setSample(undefined)} hint="请选择一个文本文件，最大 2 MB。" />
      </div>
      {!apiMode ? <p>演示模式仅供查看，请在 API 模式下新建技能。</p> : null}
      {error ? <p id="create-skill-error" role="alert">{error}</p> : null}
      <div className="dialog-actions"><Button {...actionStyle("outline")} htmlType="button" disabled={pending} onClick={onDismiss}>取消</Button>
        <Button {...actionStyle("primary")} htmlType="submit" disabled={!apiMode || pending || !templates || loadError} aria-busy={pending}>{pending ? "创建中…" : createdId ? "打开技能" : "创建技能"}</Button></div>
    </form>}
  </ModalDialog></DesignProvider>;
}

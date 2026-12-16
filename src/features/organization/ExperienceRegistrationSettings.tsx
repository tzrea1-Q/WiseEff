import { useScopeKey } from "@/hooks/useScopeKey";
import { useEffect, useState } from "react";
import { Checkbox } from "antd";
import { DesignProvider } from "@/components/design-system/DesignProvider";
import { FormDialog } from "@/components/design-system/FormDialog";
import { SectionError, SectionSkeleton } from "@/components/common/SectionState";
import { SelectControl } from "@/components/common/SelectControl";
import { presentError } from "@/infrastructure/http/presentError";
import type { PlatformOrganization, PlatformOrganizationsClient } from "@/infrastructure/http/platformOrganizationsClient";
import { SettingsLeaveGuard } from "@/components/layout/SettingsFormPage";
import { requestSettingsLeave } from "@/application/settingsFormNavigation";

type ExperienceRegistrationSettingsProps = { client: PlatformOrganizationsClient; local: boolean; onClose: () => void };

export function ExperienceRegistrationSettings(props: ExperienceRegistrationSettingsProps) {
  const key = useScopeKey(props.client);
  return <ExperienceRegistrationSettingsContent key={key} {...props} />;
}

function ExperienceRegistrationSettingsContent({ client, local, onClose }: ExperienceRegistrationSettingsProps) {
  const [settings, setSettings] = useState<Awaited<ReturnType<PlatformOrganizationsClient["getExperienceRegistration"]>> | null>(null);
  const [organizations, setOrganizations] = useState<PlatformOrganization[]>([]);
  const [enabled, setEnabled] = useState(false), [organizationId, setOrganizationId] = useState("");
  const [loading, setLoading] = useState(true), [saving, setSaving] = useState(false), [error, setError] = useState(""), [attempt, setAttempt] = useState(0), [notice, setNotice] = useState("");
  useEffect(() => {
    let cancelled = false;
    void Promise.all([client.getExperienceRegistration(), client.list()]).then(([item, rows]) => {
      if (cancelled) return;
      setSettings(item); setEnabled(item.enabled); setOrganizationId(item.organizationId ?? ""); setOrganizations(rows);
    }).catch((failure: unknown) => { if (!cancelled) setError(presentError(failure, "无法加载体验注册设置。")); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [client, attempt]);
  const dirty = Boolean(settings && (enabled !== settings.enabled || organizationId !== (settings.organizationId ?? "")));
  const dismiss = async () => { if (!saving && await requestSettingsLeave()) onClose(); };
  async function save() {
    setSaving(true); setError(""); setNotice("");
    try { setSettings(await client.updateExperienceRegistration({ enabled, organizationId: organizationId || null })); setNotice("体验注册设置已保存。"); }
    catch (failure: unknown) { setError(presentError(failure, "体验注册设置保存失败，请重试。")); }
    finally { setSaving(false); }
  }
  return <DesignProvider>
    <SettingsLeaveGuard dirty={dirty} saving={saving} />
    <FormDialog open size="sm" title="公开体验注册"
      description="仅向指定体验组织开放注册。正式组织通过邀请或管理员添加成员；关闭入口会保留现有成员和待审批申请。"
      saving={saving} onDismiss={() => void dismiss()}
      submit={local ? {
        label: "保存设置",
        pendingLabel: "正在保存…",
        disabled: loading || !settings || !dirty || (enabled && !organizationId),
        onSubmit: save
      } : undefined}>
      {loading ? <SectionSkeleton label="正在加载体验注册设置" /> : !settings ? <SectionError message={error} onRetry={() => { setLoading(true); setError(""); setAttempt((value) => value + 1); }} /> : <>
        <p>当前入口：{settings.enabled && settings.available && local ? "已开启" : "已关闭"}；配置来源：{settings.source === "platform" ? "平台设置" : settings.source === "environment" ? "部署环境" : "默认关闭"}。</p>
        <p>当前目标：{settings.organizationName ? `${settings.organizationName}（${settings.organizationId}）` : settings.organizationId ? `${settings.organizationId}（当前不可接纳）` : "未设置"}。</p>
        {!local ? <p role="status">当前认证方式不支持本地密码公开注册，请通过成员管理配置外部身份。</p> : <>
          <Checkbox disabled={saving} checked={enabled} onChange={(event) => setEnabled(event.target.checked)}>开启公开体验注册</Checkbox>
          <label className="grid min-w-0 gap-2">体验目标组织
            <SelectControl ariaLabel="体验目标组织" disabled={saving} value={organizationId} onValueChange={setOrganizationId}
              options={[{ value: "", label: "请选择目标组织" }, ...organizations.map((row) => ({
                value: row.id, label: `${row.name}${row.status !== "active" ? "（不可接纳新成员）" : ""}`, disabled: row.status !== "active"
              }))]} />
          </label>
        </>}
        {error ? <p role="alert">{error}</p> : null}{notice ? <p role="status">{notice}</p> : null}
      </>}
    </FormDialog>
  </DesignProvider>;
}

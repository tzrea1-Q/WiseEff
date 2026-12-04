import type { ComponentProps } from "react";
import { buildParameterAdminOrganizationPath } from "@/application/parameters/parameterAdminOrganizationPath";
import { ViewSwitch } from "@/components/ui/view-switch";
import { PlatformConfigPage } from "./PlatformConfigPage";
import { SharedDtsiPage } from "./SharedDtsiPage";

export function DeviceTreeResourcesPage(props: ComponentProps<typeof SharedDtsiPage>) {
  const { apiClient, canWrite, currentUserId, onNavigate, organizationId, search } = props;
  const params = new URLSearchParams(search);
  const selected = params.get("kind") === "platform" ? "platform" : "packages";
  if (selected === "packages" && params.get("resource")) return <SharedDtsiPage {...props} />;
  const scope = new URLSearchParams();
  for (const key of ["organizationId", "organization"]) {
    const value = params.get(key);
    if (value) scope.set(key, value);
  }
  const packages = buildParameterAdminOrganizationPath("sources", scope.toString());
  scope.set("kind", "platform");
  const platform = buildParameterAdminOrganizationPath("sources", scope.toString());

  return <>
    <ViewSwitch variant="section" ariaLabel="设备树资源类型" value={selected}
      items={[{ value: "packages", label: "DTSI 资源包", href: packages }, { value: "platform", label: "平台 config.dts", href: platform }]}
      onValueChange={value => onNavigate(value === "platform" ? platform : packages)} />
    {selected === "platform"
      ? <PlatformConfigPage key={JSON.stringify([organizationId, currentUserId])}
          apiClient={apiClient} canWrite={canWrite} search={search} onNavigate={onNavigate} />
      : <SharedDtsiPage {...props} />}
  </>;
}

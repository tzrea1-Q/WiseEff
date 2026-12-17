import { useId } from "react";
import { Radio } from "antd";
import { DesignProvider } from "@/components/design-system/DesignProvider";
import type { ProjectPermissions } from "@/domain/users/projectPermissions";

type Props = {
  value: ProjectPermissions;
  onChange: (value: ProjectPermissions) => void;
  disabled?: boolean;
  inactive?: ProjectPermissions;
  dutiesUnavailable?: boolean;
};

export function ProjectPermissionFields({ value, onChange, disabled, inactive, dutiesUnavailable }: Props) {
  const id = useId();
  return <DesignProvider><div className="project-permission-fields">
    <div className="member-details__section">
      <h3>参数编辑</h3>
      <Radio.Group name={id + "-edit"} aria-label="参数编辑" value={value.editAll} disabled={disabled}
        onChange={event => onChange({ ...value, editAll: event.target.value })}>
        <Radio value={false}>无</Radio>
        <Radio value={true} disabled={inactive && !inactive.editAll ? true : undefined}>全部参数</Radio>
      </Radio.Group>
    </div>
    <div className="member-details__section">
      <h3>硬件审核权限</h3>
      <Radio.Group name={id + "-hardware"} aria-label="硬件审核权限" value={dutiesUnavailable ? null : value.hardwareReview}
        disabled={disabled || dutiesUnavailable} onChange={event => onChange({ ...value, hardwareReview: event.target.value })}>
        <Radio value={false}>无</Radio>
        <Radio value={true} disabled={inactive && !inactive.hardwareReview ? true : undefined}>有</Radio>
      </Radio.Group>
    </div>
    <div className="member-details__section">
      <h3>软件权限</h3>
      <Radio.Group name={id + "-software"} aria-label="软件权限" value={dutiesUnavailable ? null : value.software}
        disabled={disabled || dutiesUnavailable} onChange={event => onChange({ ...value, software: event.target.value })}>
        <Radio value="none">无</Radio>
        <Radio value="merge" disabled={inactive?.software === "none" ? true : undefined}>仅合入</Radio>
        <Radio value="review" disabled={inactive && inactive.software !== "review" ? true : undefined}>审核与合入</Radio>
      </Radio.Group>
    </div>
  </div></DesignProvider>;
}

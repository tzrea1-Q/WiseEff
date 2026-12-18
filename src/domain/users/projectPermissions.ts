export type ProjectPermissions = {
  editAll: boolean;
  hardwareReview: boolean;
  software: "none" | "merge" | "review";
};

/** Editing and workflow bindings use different stores, including in older rosters. */
export function projectPermissions(memberRoles: readonly string[], workflowRoles: readonly string[]): ProjectPermissions {
  return {
    editAll: memberRoles.length > 0,
    hardwareReview: workflowRoles.includes("hardware-committer"),
    software: workflowRoles.includes("software-committer") ? "review"
      : workflowRoles.includes("software-user") ? "merge" : "none"
  };
}

export function sameProjectPermissions(a: ProjectPermissions, b: ProjectPermissions): boolean {
  return a.editAll === b.editAll && a.hardwareReview === b.hardwareReview && a.software === b.software;
}

export function permissionLabels(value: ProjectPermissions): string[] {
  const labels: string[] = [];
  if (value.editAll) labels.push("编辑全部参数");
  if (value.hardwareReview) labels.push("硬件审核");
  if (value.software === "review") labels.push("软件审核");
  if (value.software !== "none") labels.push("软件合入");
  return labels;
}

export type ProjectDto = {
  id: string;
  name: string;
  code: string;
  platformNames?: string[];
};

export type ProjectAdminSummaryDto = ProjectDto & {
  /** Ops lifecycle: typically `initialized` | `maintenance`. */
  status: string;
  moduleCount: number;
  parameterCount: number;
  openConflictCount: number;
  releasedBaselineCount: number;
  canonicalOwned: boolean;
  updatedAt: string;
};

export type ProjectAdminDetailDto = ProjectAdminSummaryDto & {
  modules: ProjectModuleDto[];
};

export type ProjectModuleDto = {
  id: string;
  projectId: string;
  name: string;
  sortOrder: number;
  parentId?: string | null;
  path?: string;
  depth?: number;
  parameterModuleId?: string | null;
};

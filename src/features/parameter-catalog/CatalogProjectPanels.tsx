import { CATALOG_READ_PAGE_PATH, serializeCatalogUrlAnchor, type CatalogUrlAnchor } from "@/application/parameter-catalog/urlAnchor";
import type { ParameterCatalogRepository } from "@/application/ports/ParameterCatalogRepository";
import type { ProjectSummary } from "@/application/ports/ParameterRepository";
import { ProjectPlatformProvider } from "@/components/common/ProjectTree";
import { TabPanel } from "@/components/ui/tab-panel";
import type { CatalogDefinitionResponse } from "@/infrastructure/http/parameterCatalogDtos";
import { ProjectComparison } from "./ProjectComparison";
import { ProjectConfigurations } from "./ProjectConfigurations";

type CatalogProjectPanelsProps = {
  activeTab: "definition" | "configurations" | "compare";
  anchor: CatalogUrlAnchor;
  commitAnchor: (next: CatalogUrlAnchor, mode: "push" | "replace") => void;
  definition: CatalogDefinitionResponse["item"];
  projects?: ProjectSummary[];
  organizationId?: string;
  repository: ParameterCatalogRepository;
  onOpenProject?: (href: string) => void;
};

export function CatalogProjectPanels({
  activeTab, anchor, commitAnchor, definition, projects, organizationId, repository, onOpenProject
}: CatalogProjectPanelsProps) {
  const scope = `${organizationId ?? ""}:${definition.id}`;
  const openProject = onOpenProject ? (row: { bindingId: string; projectId: string; configSetId: string }) => {
    const returnPath = CATALOG_READ_PAGE_PATH + serializeCatalogUrlAnchor({
      ...anchor, sourceReturn: undefined, createDefinition: false, reviewItemId: null
    });
    const params = new URLSearchParams({
      project: row.projectId,
      bindingId: row.bindingId,
      definitionId: definition.id,
      configSetId: row.configSetId,
      returnTo: returnPath
    });
    onOpenProject(`/parameters?${params}`);
  } : undefined;
  const shared = { repository, organizationId, definitionId: definition.id, onOpenProject: openProject };

  return (["configurations", "compare"] as const).map((tab) => (
    <TabPanel key={tab} className="parameter-library-detail__panel" hidden={activeTab !== tab}
      id={`library-panel-${tab}`} aria-labelledby={`library-tab-${tab}`}>
      {activeTab === tab ? (
        <ProjectPlatformProvider projects={projects ?? []}>
          <div className="parameter-library-detail__section-heading">
            <h2>{tab === "compare" ? "跨项目对比" : "当前项目配置"}</h2>
            <span className="parameter-catalog__muted">{`最新定义修订 #${definition.currentRevision.revisionNumber}`}</span>
          </div>
          {tab === "compare" ? (
            <ProjectComparison
              key={scope}
              {...shared}
              baselineId={anchor.baseline}
              targetId={anchor.target}
              onChange={(update, mode = "push") => commitAnchor({ ...anchor, ...update }, mode)}
            />
          ) : (
            <ProjectConfigurations
              key={scope}
              {...shared}
              cursor={anchor.instanceCursor}
              selectedId={anchor.instance}
              projectId={anchor.configProjectId}
              configSetId={anchor.configSetId}
              search={anchor.configSearch}
              includeUnconfigured={anchor.includeUnconfigured}
              onChange={(update) => commitAnchor({ ...anchor, ...update }, "push")}
            />
          )}
        </ProjectPlatformProvider>
      ) : null}
    </TabPanel>
  ));
}

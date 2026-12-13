import type { CatalogProjectConfigurationsResponse } from "@/infrastructure/http/parameterCatalogDtos";

// Inventory pages can include archived projects missing from the active
// project directory. Omitted metadata preserves the previous page's entry,
// while an explicit empty array means the project is no longer bound.
export function configurationPlatforms(
  projects: CatalogProjectConfigurationsResponse["projects"],
  previous?: ReadonlyMap<string, readonly string[]>
) {
  const platforms = new Map(previous);
  for (const project of projects ?? []) {
    if (project.platformNames !== undefined) platforms.set(project.id, project.platformNames);
  }
  return platforms;
}

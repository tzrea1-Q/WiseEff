import type {
  AddConfigSetFileInput,
  CompareBaselineOptions,
  CreateBaselineInput,
  CreateConfigSetInput,
  DtsCompareBaselineResult,
  DtsConfigSet,
  DtsConfigSetMemberFile,
  DtsConfigSetFile,
  DtsExportConfigSetResult,
  DtsNavigationScope,
  DtsReleaseBaseline,
  DtsReleaseBaselineResult,
  DtsReleaseReadiness,
  DtsRestorePreviewResult,
  DtsRollbackBaselineResult,
  DtsSearchQuery,
  DtsSearchResult,
  DtsStructureResult,
  DtsStructuredRepository,
  DtsStructuredSubmissionRound,
  DtsSubmitStructuredEditsInput,
  ReleaseBaselineInput
} from "@/application/ports/DtsStructuredRepository";
import { createApiClient } from "./apiClient";
import { createDefaultApiClient } from "./defaultApiClient";

type ItemsEnvelope<T> = { items: T[] };
type ItemEnvelope<T> = { item: T };
type ReleaseEnvelope = { item: DtsReleaseBaseline; gate: DtsReleaseBaselineResult["gate"] };
type ApiClient = ReturnType<typeof createApiClient>;

function routeProject(projectId: string) {
  return `/api/v1/projects/${encodeURIComponent(projectId)}`;
}

function routeStructure(projectId: string, fileId: string, versionId: string, options?: DtsNavigationScope) {
  const suffix = options?.navigationScope ? `?navigationScope=${options.navigationScope}` : "";
  return `${routeProject(projectId)}/parameter-files/${encodeURIComponent(fileId)}/versions/${encodeURIComponent(versionId)}/structure${suffix}`;
}

function routeSearch(projectId: string, query: DtsSearchQuery) {
  const params = new URLSearchParams();
  params.set("q", query.q);
  if (query.by) {
    params.set("by", query.by);
  }
  if (query.navigationScope) params.set("navigationScope", query.navigationScope);
  return `${routeProject(projectId)}/dts-search?${params.toString()}`;
}

function routeConfigSets(projectId: string) {
  return `${routeProject(projectId)}/config-sets`;
}

function routeConfigSetFiles(projectId: string, configSetId: string) {
  return `${routeConfigSets(projectId)}/${encodeURIComponent(configSetId)}/files`;
}

function routeConfigSetFile(projectId: string, configSetId: string, fileId: string) {
  return `${routeConfigSetFiles(projectId, configSetId)}/${encodeURIComponent(fileId)}`;
}

function routeBaselines(projectId: string, configSetId: string) {
  return `${routeConfigSets(projectId)}/${encodeURIComponent(configSetId)}/baselines`;
}

function routeReleaseReadiness(projectId: string, configSetId: string) {
  return `${routeConfigSets(projectId)}/${encodeURIComponent(configSetId)}/release-readiness`;
}

function routeBaseline(projectId: string, baselineId: string) {
  return `${routeProject(projectId)}/baselines/${encodeURIComponent(baselineId)}`;
}

function routeBaselineCompare(projectId: string, baselineId: string) {
  return `${routeBaseline(projectId, baselineId)}/compare`;
}

function routeBaselineRestorePreview(projectId: string, baselineId: string) {
  return `${routeBaseline(projectId, baselineId)}/restore-preview`;
}

function routeBaselineRollback(projectId: string, baselineId: string) {
  return `${routeBaseline(projectId, baselineId)}/rollback`;
}

function routeBaselineRelease(projectId: string, baselineId: string) {
  return `${routeBaseline(projectId, baselineId)}/release`;
}

function routeExport(projectId: string, configSetId: string) {
  return `${routeConfigSets(projectId)}/${encodeURIComponent(configSetId)}/export`;
}

function routeStructuredEditsSubmit(projectId: string) {
  return `${routeProject(projectId)}/dts-structured-edits/submit`;
}

export function createDtsStructuredClient(client: ApiClient = createDefaultApiClient()): DtsStructuredRepository {
  return {
    async getStructure(projectId, fileId, versionId, options) {
      return client.get<DtsStructureResult>(routeStructure(projectId, fileId, versionId, options));
    },
    async search(projectId, query) {
      const response = await client.get<DtsSearchResult>(routeSearch(projectId, query));
      return { hits: response.hits };
    },
    async listConfigSets(projectId) {
      const response = await client.get<ItemsEnvelope<DtsConfigSet>>(routeConfigSets(projectId));
      return response.items;
    },
    async listConfigSetFiles(projectId, configSetId) {
      const response = await client.get<ItemsEnvelope<DtsConfigSetMemberFile>>(
        routeConfigSetFiles(projectId, configSetId)
      );
      return response.items;
    },
    async createConfigSet(projectId, input: CreateConfigSetInput) {
      const response = await client.post<ItemEnvelope<DtsConfigSet>>(routeConfigSets(projectId), input);
      return response.item;
    },
    async addConfigSetFile(projectId, configSetId, input: AddConfigSetFileInput) {
      const response = await client.post<ItemEnvelope<DtsConfigSetFile>>(routeConfigSetFiles(projectId, configSetId), input);
      return response.item;
    },
    async removeConfigSetFile(projectId, configSetId, fileId) {
      await client.delete(routeConfigSetFile(projectId, configSetId, fileId));
    },
    async listBaselines(projectId, configSetId) {
      const response = await client.get<ItemsEnvelope<DtsReleaseBaseline>>(routeBaselines(projectId, configSetId));
      return response.items;
    },
    async getBaseline(projectId, baselineId) {
      return client.get<{
        item: DtsReleaseBaseline;
        members: Array<{ baselineId: string; fileId: string; fileName?: string; fileVersionId: string; versionNumber: number }>;
      }>(routeBaseline(projectId, baselineId));
    },
    async getReleaseReadiness(projectId, configSetId, options) {
      const query = new URLSearchParams();
      if (options?.acknowledgedWarningIds?.length) {
        query.set("acknowledgedWarningIds", options.acknowledgedWarningIds.join(","));
      }
      const suffix = query.toString() ? `?${query.toString()}` : "";
      const path = `${routeReleaseReadiness(projectId, configSetId)}${suffix}`;
      const headers: Record<string, string> = {};
      if (options?.progressId) headers["X-Request-Id"] = options.progressId;
      if (options?.cachedOnly) headers["X-WiseEff-Cached-Only"] = "1";
      const response = Object.keys(headers).length
        ? await client.get<ItemEnvelope<DtsReleaseReadiness | null>>(path, { headers })
        : await client.get<ItemEnvelope<DtsReleaseReadiness>>(path);
      if (!response.item) throw new Error("当前配置没有可复用的校验结果，请重新检查。");
      return response.item;
    },
    async createBaseline(projectId, configSetId, input: CreateBaselineInput) {
      const response = await client.post<ItemEnvelope<DtsReleaseBaseline>>(routeBaselines(projectId, configSetId), input);
      return response.item;
    },
    async compareBaseline(projectId, baselineId, options?: CompareBaselineOptions) {
      const query = new URLSearchParams();
      if (options?.against) {
        query.set("against", options.against);
      }
      const suffix = query.toString() ? `?${query.toString()}` : "";
      const response = await client.get<ItemEnvelope<DtsCompareBaselineResult>>(
        `${routeBaselineCompare(projectId, baselineId)}${suffix}`
      );
      return response.item;
    },
    async previewRestoreBaseline(projectId, baselineId, input) {
      const response = await client.get<ItemEnvelope<DtsRestorePreviewResult>>(
        `${routeBaselineRestorePreview(projectId, baselineId)}${input ? `?${new URLSearchParams(input).toString()}` : ""}`
      );
      return response.item;
    },
    async rollbackBaseline(projectId, baselineId, input) {
      const response = await client.post<ItemEnvelope<DtsRollbackBaselineResult>>(routeBaselineRollback(projectId, baselineId), input ?? {});
      return response.item;
    },
    async releaseBaseline(projectId, baselineId, input: ReleaseBaselineInput) {
      const response = await client.post<ReleaseEnvelope>(routeBaselineRelease(projectId, baselineId), input);
      return { item: response.item, gate: response.gate };
    },
    async exportConfigSet(projectId, configSetId) {
      return client.get<DtsExportConfigSetResult>(routeExport(projectId, configSetId));
    },
    async submitStructuredEdits(projectId, input: DtsSubmitStructuredEditsInput) {
      const response = await client.post<ItemEnvelope<DtsStructuredSubmissionRound>>(
        routeStructuredEditsSubmit(projectId),
        input
      );
      return response.item;
    }
  };
}

export type DtsStructuredClient = ReturnType<typeof createDtsStructuredClient>;

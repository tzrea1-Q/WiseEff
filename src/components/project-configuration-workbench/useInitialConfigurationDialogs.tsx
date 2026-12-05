import { useEffect, useMemo, useRef, useState } from "react";
import type { DtsConfigSetMemberFile } from "@/application/ports/DtsStructuredRepository";
import type { ParameterFileRepository } from "@/application/ports/ParameterFileRepository";
import type { ApiClient } from "@/infrastructure/http/apiClient";
import { createInitialConfigurationClient } from "@/infrastructure/http/initialConfigurationClient";
import type { createSharedDtsiClient } from "@/infrastructure/http/sharedDtsiClient";
import { WorkbenchInitialPinsDialog } from "./WorkbenchInitialPinsDialog";
import type { PinSelection } from "./WorkbenchInitialPinPicker";
import { WorkbenchInitialSourceDialog, type InitialSourceTarget } from "./WorkbenchInitialSourceDialog";

export function useInitialConfigurationDialogs({ api, sharedClient, organizationId, projectId, userId, configSetId, configName, canManage, empty, search,
  repository, refreshWorkspace, onSourceSaved, onPinsSaved }: {
  api?: ApiClient; sharedClient?: ReturnType<typeof createSharedDtsiClient>; organizationId: string | null; projectId: string; userId: string;
  configSetId?: string; configName?: string; canManage: boolean; empty: boolean; search: string; repository: ParameterFileRepository;
  refreshWorkspace: () => void; onSourceSaved: (plugin: boolean) => void; onPinsSaved: () => void;
}) {
  const client = useMemo(() => createInitialConfigurationClient(api), [api]);
  const scope = useMemo(() => ({ api, organizationId, projectId, configSetId, userId, canManage }), [api, organizationId, projectId, configSetId, userId, canManage]);
  const [source, setSource] = useState<{ scope: typeof scope; target: InitialSourceTarget; fromRootPreview: boolean } | null>(null);
  const [pins, setPins] = useState<{ scope: typeof scope; seed?: PinSelection } | null>(null);
  const [sourceDirty, setSourceDirty] = useState(false);
  const consumedLink = useRef("");
  const active = Boolean(canManage && configSetId && organizationId && api && sharedClient);
  const canStart = active && empty;
  const params = new URLSearchParams(search);
  const resourceId = params.get("initialSharedResource"), versionId = params.get("initialSharedVersion");
  const matchingLink = params.get("configSet") === configSetId && params.get("initialSharedTarget") === configSetId && params.get("organization") === organizationId && Boolean(resourceId && versionId);
  useEffect(() => {
    if (!matchingLink) consumedLink.current = "";
  }, [matchingLink]);

  const openSource = (member: DtsConfigSetMemberFile, options?: { loadedText?: string; fromRootPreview?: boolean }) => {
    if (!canStart || member.configSetId !== configSetId || !member.currentVersionId || member.sharedReference || member.format !== "dts") return;
    setSourceDirty(false);
    setSource({ scope, target: { fileId: member.fileId, versionId: member.currentVersionId, fileName: member.fileName, loadedText: options?.loadedText },
      fromRootPreview: options?.fromRootPreview === true });
  };
  const openPins = () => {
    if (!canStart) return;
    const link = JSON.stringify([organizationId, userId, projectId, configSetId, resourceId, versionId]);
    if (matchingLink && resourceId && versionId && consumedLink.current !== link) {
      consumedLink.current = link;
      setPins({ scope, seed: { resourceId, versionId } });
    } else setPins({ scope });
  };
  const sourceOpen = source?.scope === scope && active;
  const pinsOpen = pins?.scope === scope && canStart;
  const dialogs = configSetId && sharedClient ? <>
    {sourceOpen ? <WorkbenchInitialSourceDialog target={source.target} client={client} projectId={projectId} configSetId={configSetId}
      covered={pinsOpen} onDirtyChange={setSourceDirty} repository={repository}
      onManagePins={source.fromRootPreview ? openPins : undefined} onDismiss={() => setSource(null)}
      onStale={refreshWorkspace} onSaved={plugin => { setSource(null); refreshWorkspace(); onSourceSaved(plugin); }} /> : null}
    {pinsOpen ? <WorkbenchInitialPinsDialog projectId={projectId} configSetId={configSetId} configName={configName === "default" ? "默认配置" : configName ?? ""}
      client={client} sharedClient={sharedClient} seed={pins.seed} backgroundSourceDirty={sourceOpen && sourceDirty}
      onDismiss={() => setPins(null)} onSaved={() => { setPins(null); onPinsSaved(); }} /> : null}
  </> : null;
  return { canStart, openSource, openPins, pinsOpen, dialogs };
}

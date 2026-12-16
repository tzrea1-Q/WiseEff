import { useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ApiClient } from "@/infrastructure/http/apiClient";
import { createMemberAdditionIntentClient, type MemberAdditionIntent } from "@/infrastructure/http/memberAdditionIntentClient";
import { useScopeKey } from "@/hooks/useScopeKey";

export type MemberScope = {
  apiClient?: ApiClient;
  apiMode: boolean;
  canAdmin: boolean;
  currentUserId: string;
  organizationId: string | null;
  projectId: string;
  configSetId?: string;
};

export function useWorkbenchMemberIntents({
  apiClient, apiMode, canAdmin, currentUserId, organizationId, projectId, configSetId
}: MemberScope) {
  const client = useMemo(() => apiClient && organizationId && apiMode
    ? createMemberAdditionIntentClient(apiClient, organizationId) : null, [apiClient, organizationId, apiMode]);
  // Returning to the same project must not revive the first registration.
  const session = useScopeKey(apiClient, apiMode, canAdmin, currentUserId, organizationId, projectId, configSetId);
  const active = useRef<number | null>(null);
  const intent = useRef<MemberAdditionIntent | null>(null);
  const [refresh, setRefresh] = useState(0);
  const [focus, setFocus] = useState<{ session: number; target: { projectId: string; configSetId: string } }>();
  useLayoutEffect(() => {
    active.current = session;
    return () => { active.current = null; intent.current = null; };
  }, [session]);

  const canContinueOperation = () => apiMode && canAdmin && active.current === session;
  const refreshPending = () => {
    if (canContinueOperation()) setRefresh(count => count + 1);
  };
  const focusTarget = (targetId: string) => {
    if (!canContinueOperation()) return;
    setFocus({ session, target: { projectId, configSetId: targetId } });
    refreshPending();
  };

  async function register(registrationId: string, targetId: string) {
    if (!client || !canContinueOperation()) throw new Error("Missing operation scope");
    let registered: MemberAdditionIntent;
    try {
      registered = await client.register(projectId, targetId, registrationId);
      if (registered.projectId !== projectId || registered.configSetId !== targetId) throw new Error("Mismatched operation target");
    } catch (error) {
      focusTarget(targetId);
      throw error;
    }
    if (!canContinueOperation()) throw new Error("Operation scope changed");
    if (registered.status === "stopped" || registered.status === "applied" && !registered.result) {
      refreshPending();
      return { resolved: registered.status };
    }
    intent.current = registered;
    return registered.clientMutationId;
  }

  async function checkPending(targetId: string) {
    if (!client || !canContinueOperation()) throw new Error("Missing operation scope");
    const result = await client.target(projectId, targetId);
    if (!canContinueOperation()) throw new Error("Operation scope changed");
    if (result.total) focusTarget(targetId);
    return result.total > 0;
  }

  function onOperationResolved() {
    const done = intent.current;
    if (done && client && canContinueOperation()) {
      void client.acknowledge(done).catch(() => {}).finally(refreshPending);
    }
  }

  async function onDefinitiveRejection() {
    const current = intent.current;
    if (!current || !client || !canContinueOperation()) throw new Error("Missing operation");
    const stopped = await client.stop(current);
    if (!canContinueOperation() || stopped.status === "pending") throw new Error("Unconfirmed operation");
    if (stopped.status === "stopped") await client.acknowledge(stopped);
    refreshPending();
    return stopped.status;
  }

  return {
    session, refreshPending, register,
    pending: client && canAdmin ? {
      client, scope: JSON.stringify([currentUserId, organizationId]), refresh,
      focus: focus?.session === session ? focus.target : undefined, onClearFocus: () => setFocus(undefined)
    } : null,
    callbacks: { checkPending, canContinueOperation, onOperationResolved, onDefinitiveRejection }
  };
}

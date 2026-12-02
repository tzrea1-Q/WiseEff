import { createDefaultOidcAuthProvider, type BrowserOidcWindow } from "@/infrastructure/auth/oidcAuthProvider";
import { createApiClient } from "./apiClient";
import { getLocalApiAuthorization } from "./authClient";
import { resolveWiseEffApiBaseUrl, wiseEffApiAuthorization } from "./runtimeMode";

export type DefaultApiClientOptions = {
  baseUrl?: string;
  fetchImpl?: typeof fetch;
  oidcWindow?: BrowserOidcWindow;
  organizationId?: string;
};

export function createDefaultApiClient(options: DefaultApiClientOptions = {}) {
  const oidcProvider = createDefaultOidcAuthProvider(options.oidcWindow);
  return createApiClient({
    baseUrl: options.baseUrl ?? resolveWiseEffApiBaseUrl(),
    organizationId: options.organizationId,
    authorization: wiseEffApiAuthorization,
    getAuthorization: async () => {
      const localAuthorization = getLocalApiAuthorization();
      const oidcAuthorization = await oidcProvider?.getAuthorization();
      if (oidcAuthorization?.trim()) {
        return oidcAuthorization;
      }
      return localAuthorization;
    },
    onAuthorizationFailure: oidcProvider?.logout,
    fetchImpl: options.fetchImpl ?? fetch
  });
}

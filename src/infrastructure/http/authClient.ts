import { createDefaultApiClient } from "./defaultApiClient";

export type AuthContextDto = {
  user: {
    id: string;
    organizationId: string;
    name: string;
    email?: string;
    username?: string;
    title: string;
    isActive: boolean;
  };
  organization: {
    id: string;
    name: string;
    status?: "active" | "suspended";
  };
  roles: Array<{
    projectId: string | null;
    roleId: string;
  }>;
  permissions: string[];
  projectMemberships?: Array<{ projectId: string; roles: Array<"parameter-editor" | "hardware-user" | "software-user" | "hardware-committer" | "software-committer"> }>;
};

export type AuthSessionDto = {
  auth: AuthContextDto;
  token: string;
  expiresAt: string;
};

export type PendingRegistrationDto = {
  status: "pending_approval";
  user: AuthContextDto["user"];
  organization: AuthContextDto["organization"];
  requestedRoleId: string;
  assignedRoleId: string;
};

export type RegisterLocalAccountResponseDto = AuthSessionDto | PendingRegistrationDto;

export type RegisterLocalAccountInput = {
  organization?: string;
  name: string;
  username: string;
  roleId: string;
  password: string;
  organizationName?: string;
  title?: string;
};

export type LoginLocalAccountInput = {
  username: string;
  password: string;
};

export type UpdateCurrentUserProfileInput = {
  name?: string;
  title?: string;
};

export type ChangeCurrentUserPasswordInput = {
  currentPassword: string;
  newPassword: string;
};

export type LocalAuthPublicConfigDto = {
  provider: "local" | "oidc" | "hmac" | "development";
  selfRegisterEnabled: boolean;
  hasLocalAdmin: boolean;
  evaluationOrganizationName: string | null;
  oidcIssuer?: string;
  localUserImportEnabled?: boolean;
};

export const LOCAL_AUTH_TOKEN_STORAGE_KEY = "wiseeff.localAuthToken";
let localSessionReads: { token: string; controller: AbortController } | undefined;

function storageAvailable() {
  return typeof window !== "undefined" && typeof window.localStorage !== "undefined";
}

export function readLocalAuthToken() {
  if (!storageAvailable()) return undefined;
  const token = window.localStorage.getItem(LOCAL_AUTH_TOKEN_STORAGE_KEY);
  return token?.trim() || undefined;
}

function localReadSession() {
  const token = readLocalAuthToken();
  if (token !== localSessionReads?.token) {
    localSessionReads?.controller.abort();
    localSessionReads = token ? { token, controller: new AbortController() } : undefined;
  }
  return localSessionReads;
}

export function getLocalApiAuthorization() {
  const session = localReadSession();
  return session ? { value: `Bearer ${session.token}`, readSignal: session.controller.signal } : undefined;
}

export function writeLocalAuthToken(token: string) {
  if (!storageAvailable()) return;
  window.localStorage.setItem(LOCAL_AUTH_TOKEN_STORAGE_KEY, token);
  localReadSession();
}

export function clearLocalAuthToken() {
  if (!storageAvailable()) return;
  window.localStorage.removeItem(LOCAL_AUTH_TOKEN_STORAGE_KEY);
  localReadSession();
}

export function createAuthClient(apiClient = createDefaultApiClient()) {
  return {
    getCurrentAuthContext: () => apiClient.get<AuthContextDto>("/api/v1/me"),
    getLocalAuthConfig: () => apiClient.get<LocalAuthPublicConfigDto>("/api/v1/auth/local-config"),
    async register(input: RegisterLocalAccountInput) {
      const response = await apiClient.post<RegisterLocalAccountResponseDto>("/api/v1/auth/register", input);
      if ("token" in response) {
        writeLocalAuthToken(response.token);
      }
      return response;
    },
    async login(input: LoginLocalAccountInput) {
      const response = await apiClient.post<AuthSessionDto>("/api/v1/auth/login", input);
      writeLocalAuthToken(response.token);
      return response;
    },
    async logout() {
      const session = localReadSession();
      session?.controller.abort();
      try {
        await apiClient.post<{ ok: true }>("/api/v1/auth/logout", {});
      } finally {
        if (localReadSession() === session) clearLocalAuthToken();
      }
    },
    updateCurrentUserProfile: (input: UpdateCurrentUserProfileInput) => apiClient.patch<AuthContextDto>("/api/v1/me/profile", input),
    changePassword: (input: ChangeCurrentUserPasswordInput) => apiClient.post<{ ok: true }>("/api/v1/me/password", input)
  };
}

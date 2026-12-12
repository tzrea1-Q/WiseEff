import type { RouteRequest } from "../../shared/http/router";
import { ApiError } from "../../shared/http/errors";
import type { AuthContext } from "./types";
import type { TokenVerifier } from "./tokenVerifier";
import type { Database } from "../../shared/database/client";
import { getAuthContextForExternalIdentity } from "./repository";
import { isIntegrationAuthorization } from "./integrationCredentialResolver";
import { completeOidcTransferAuthentication } from "./oidcIdentity";

export type AuthMode = "development" | "production";

export type AuthContextResolver = (request: Pick<RouteRequest, "headers">) => Promise<AuthContext>;

export type AuthContextResolverOptions = {
  mode: AuthMode;
  verifier?: TokenVerifier;
  localAuthResolver?: (authorization: string | string[] | undefined) => Promise<AuthContext>;
  db?: Database;
  developmentAuthContext?: AuthContext;
  getDevelopmentAuthContext?: (request: Pick<RouteRequest, "headers">) => Promise<AuthContext> | AuthContext;
};

export function createAuthContextResolver(options: AuthContextResolverOptions): AuthContextResolver {
  const resolve = createUserAuthContextResolver(options);
  return async (request) => {
    if (isIntegrationAuthorization(request.headers.authorization)) {
      throw new ApiError("UNAUTHENTICATED", "A user credential is required.");
    }
    return resolve(request);
  };
}

function createUserAuthContextResolver(options: AuthContextResolverOptions): AuthContextResolver {
  if (options.mode === "production") {
    if (options.localAuthResolver) {
      return async (request) => {
        try {
          return await options.localAuthResolver!(request.headers.authorization);
        } catch (error) {
          if (error instanceof ApiError) {
            throw error;
          }
          throw new ApiError("SERVICE_UNAVAILABLE", "Session lookup is temporarily unavailable.");
        }
      };
    }

    if (!options.verifier) {
      throw new Error("Production auth verifier is required when AUTH_MODE=production.");
    }

    return async (request) => {
      let verifiedContext: Awaited<ReturnType<TokenVerifier["verify"]>>;
      try {
        verifiedContext = await options.verifier!.verify(request.headers.authorization);
      } catch (error) {
        if (error instanceof ApiError) throw error;
        throw new ApiError("UNAUTHENTICATED", error instanceof Error ? error.message : "Authentication failed.");
      }
      try {
        if (!options.db) {
          throw new ApiError("INTERNAL_ERROR", "Database-backed auth context is required when AUTH_MODE=production.");
        }
        const input = {
          issuer: verifiedContext.externalIdentity?.issuer,
          organizationId: verifiedContext.user.organizationId,
          subject: verifiedContext.user.id,
          issuedAt: verifiedContext.tokenIssuedAt,
          email: verifiedContext.user.emailVerified ? verifiedContext.user.email : undefined
        };
        const auth = await getAuthContextForExternalIdentity(options.db, input);
        return verifiedContext.externalIdentity?.provider === "oidc"
          ? await completeOidcTransferAuthentication(options.db, auth, { ...input, issuer: verifiedContext.externalIdentity.issuer }) : auth;
      } catch (error) {
        if (error instanceof ApiError) {
          throw error;
        }
        throw new ApiError("SERVICE_UNAVAILABLE", "Session lookup is temporarily unavailable.");
      }
    };
  }

  return async (request) => {
    if (options.getDevelopmentAuthContext) {
      return options.getDevelopmentAuthContext(request);
    }
    if (!options.developmentAuthContext) {
      throw new Error("Development auth context is required in development mode.");
    }
    return options.developmentAuthContext;
  };
}

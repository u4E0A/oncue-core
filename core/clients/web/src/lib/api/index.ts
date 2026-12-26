import { authApi } from "./auth";
import { integrationsApi } from "./integrations";
import { orgsApi } from "./orgs";
import { scopesApi } from "./scopes";
import { tasksApi } from "./tasks";

export {
  ApiProblemError,
  formatFriendlyError,
  formatLimitBytes,
  formatRetryAfterHint,
  getStoredToken,
  notifyUnauthorized,
  parseApiProblemResponse,
  parseRetryAfterSeconds,
  request,
  resolvePublicBaseUrl,
  setStoredToken,
  setUnauthorizedHandler,
  validateHttpUrlInput,
} from "./http";

export const api = {
  ...authApi,
  ...orgsApi,
  ...scopesApi,
  ...tasksApi,
  ...integrationsApi,
};

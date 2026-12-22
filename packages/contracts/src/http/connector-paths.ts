/**
 * The API route that finishes a connector's sign-in, under `API_BASE_PATH`.
 */
export const CONNECTOR_SIGN_IN_CALLBACK_PATH = "/connectors/oauth/callback";

/**
 * The callback path registered with authorization servers, under `API_BASE_PATH`.
 * It stays stable so a connector can reuse its OAuth client when signing in again.
 */
export const CONNECTOR_OAUTH_REDIRECT_PATH = "/connections/oauth/callback";

/**
 * The API's definition, for the server to implement and clients to call.
 */

export { API_BASE_PATH, Api } from "./api.ts";
export * from "./errors.ts";
export * from "./file-images.ts";
export { DesktopViewerApi, desktopViewerEndpoint } from "./groups/desktop-viewer.ts";
export { LiveDocumentApi, liveDocumentEndpoint } from "./groups/live-document.ts";
export * from "./middleware.ts";
export { type OperationGroup, operationGroups } from "./operation-groups.ts";
export * from "./served.ts";

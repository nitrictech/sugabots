export * as UnsentAttachments from "./unsent-attachments.ts";

import { Duration } from "effect";
import { ChatFileStore } from "./chat-file-store.ts";

/** How long an attachment may wait for its message to be sent before it is removed. */
export const unsentFor = Duration.hours(24);

/** Remove abandoned uploads when the oldest one's deadline arrives. */
export const sweep = ChatFileStore.Service.use((files) => files.removeUnsentAttachments(unsentFor));
export const layer = ChatFileStore.layer;

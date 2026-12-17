/**
 * The rows the workerd proof of concept's Vitest driver starts from, written
 * into the migrated database at `DATABASE_URL` with the repository's seed
 * helpers. Each call seeds a fresh workspace, so calls never collide.
 *
 * The driver calls `closeDatabase` from `@sugabots/core/database/testing` in
 * its `afterAll`, as any file seeding through these helpers does.
 */

import {
	seedBot,
	seedMember,
	seedModelProvider,
	seedProject,
	seedProjectChat,
	seedSession,
	seedWorkspace,
} from "@sugabots/core/authentication/seed.test-support";
import { bot, chatParticipant, modelProvider } from "@sugabots/core/database/schema";
import { onDatabase } from "@sugabots/core/database/testing";
import { Secrets } from "@sugabots/core/secrets/secrets";
import { eq } from "drizzle-orm";
import {
	DETERMINISTIC_BASE_URL,
	LEAD_MODEL,
	RECIPIENT_HANDLE,
	RECIPIENT_MODEL,
} from "./provider.ts";

/** A member the driver acts as: its id, and a session token to send as `Authorization: Bearer`. */
export interface SignedInMember {
	readonly memberId: string;
	readonly token: string;
}

export interface Fixture {
	readonly workspaceId: string;
	/** A private project the lead bot leads, with the recipient bot in it. */
	readonly projectId: string;
	/** The lead bot, on `LEAD_MODEL`. */
	readonly botId: string;
	/** The bot both `start_chat` calls brief, on `RECIPIENT_MODEL`; the allowed brief's chat starts in `projectId`. */
	readonly recipientBotId: string;
	/** An empty chat in the project, started by the asker, with the asker and the lead in it. */
	readonly chatId: string;
	/** An admin: in every project, and the one who sends the first message and decides the approvals. */
	readonly asker: SignedInMember;
	/** An editor added to the project, whom the asker may remove with `projects.removeMember`. */
	readonly listener: SignedInMember;
	/** An editor outside the private project, who cannot reach its chat. */
	readonly outsider: SignedInMember;
}

export async function fixture(): Promise<Fixture> {
	const key = process.env.SECRETS_ENCRYPTION_KEY;
	if (!key) throw new Error("Missing test encryption key");
	const workspaceId = await seedWorkspace();
	const asker = await seedMember(workspaceId, "admin");
	const listener = await seedMember(workspaceId, "editor");
	const outsider = await seedMember(workspaceId, "editor");

	const provider = await seedModelProvider(workspaceId, {
		models: [{ modelId: LEAD_MODEL }, { modelId: RECIPIENT_MODEL }],
	});
	await onDatabase((db) =>
		db
			.update(modelProvider)
			.set({
				baseUrl: DETERMINISTIC_BASE_URL,
				apiKeyEncrypted: Secrets.fromKey(key).encrypt("fixture"),
			})
			.where(eq(modelProvider.id, provider.id)),
	);

	const lead = await seedBot(workspaceId, { createdById: asker });
	await onDatabase((db) =>
		db
			.update(bot)
			.set({ name: "Lead", handle: "lead", model: LEAD_MODEL })
			.where(eq(bot.id, lead.id)),
	);
	const recipient = await seedBot(workspaceId, { createdById: asker });
	await onDatabase((db) =>
		db
			.update(bot)
			.set({ name: "Recipient", handle: RECIPIENT_HANDLE, model: RECIPIENT_MODEL })
			.where(eq(bot.id, recipient.id)),
	);

	const projectId = await seedProject(workspaceId, {
		leadBotId: lead.id,
		members: [listener],
		bots: [recipient.id],
		visibility: "private",
	});
	const chatId = await seedProjectChat(workspaceId, projectId, asker);
	// As `ChatStore` starts a project chat: its starter and the project's lead take part.
	await onDatabase((db) =>
		db.insert(chatParticipant).values([
			{ chatId, memberId: asker },
			{ chatId, botId: lead.id },
		]),
	);

	return {
		workspaceId,
		projectId,
		botId: lead.id,
		recipientBotId: recipient.id,
		chatId,
		asker: await signedIn(asker),
		listener: await signedIn(listener),
		outsider: await signedIn(outsider),
	};
}

async function signedIn(memberId: string): Promise<SignedInMember> {
	const { token } = await seedSession(memberId);
	return { memberId, token };
}

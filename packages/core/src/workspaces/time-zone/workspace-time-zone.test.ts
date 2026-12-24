import { afterAll, describe, expect, it } from "vitest";
import { anAutomationAdmin, automationsAs } from "../../chats/automations/testing.ts";
import { closeDatabase } from "../../database/testing.ts";
import { signedIn } from "../../operations/chats/testing.ts";
import { servedOperations } from "../../operations/testing.ts";

describe.skipIf(!process.env.DATABASE_URL)("workspace time zone", () => {
	afterAll(closeDatabase);

	it("leaves existing routines and their next runs alone when the workspace changes zones", async () => {
		const { memberId, workspaceId, ownProjectId: projectId } = await anAutomationAdmin();
		const call = await servedOperations();
		const member = await signedIn(memberId);
		const automations = automationsAs(call, memberId);
		const workspace = { workspace: workspaceId };
		const { timeZone } = await call(member, "workspaces.timeZone", workspace);
		const { automation } = await automations.create(
			{ projectId },
			{
				name: "Standup",
				instructions: "Ask.",
				triggers: [
					{
						kind: "routine",
						schedule: { repeat: "cron", expression: "0 9 * * *" },
						timezone: timeZone,
					},
				],
			},
		);

		await call(member, "workspaces.changeTimeZone", { ...workspace, timeZone: "Asia/Tokyo" });

		expect(await call(member, "workspaces.timeZone", workspace)).toEqual({
			timeZone: "Asia/Tokyo",
			automationsWithRoutines: 0,
		});
		expect(await automations.list({ projectId })).toMatchObject([
			{ id: automation.id, triggers: automation.triggers },
		]);
	});
});

import type { Bot } from "@sugabots/contracts";
import { Link, useRouter } from "@tanstack/react-router";
import { useAutomations } from "@/lib/automations.ts";
import { useLeave } from "@/lib/back-navigation.ts";
import { API_DID_NOT_ANSWER } from "@/lib/failure.ts";
import { botAutomationsLink } from "@/lib/links.ts";
import { usePanelKeys } from "@/lib/panel-keys.ts";
import {
	ownerLinkOptions,
	ownerName,
	type ResourceOwner,
	resourcePermissions,
	resourceProjectId,
	useNavigateToOwnerPage,
} from "@/lib/resource-owner.tsx";
import { useListedAutomations } from "@/shell/Automations.tsx";
import { Page } from "@/shell/Page.tsx";
import { EmptyState } from "@/ui/patterns/empty-state.tsx";
import { SettingsGroup, SettingsRow } from "@/ui/patterns/settings-page.tsx";
import { RowValue } from "@/ui/primitives/list-row.tsx";
import { NewAutomationPage } from "./AutomationEditor.tsx";
import { AutomationPanel } from "./AutomationPanel.tsx";

/*
 * Making automations among a bot's or a project's pages rather than in
 * settings: an automation belongs to a project, a bot's to its default one,
 * so the bot's or project's pages are where its automations are kept.
 */

/** An automation being made for `owner`, under its breadcrumb. Once made, its own page opens. */
export function NewAutomation({ owner }: { owner: ResourceOwner }) {
	const navigateToOwnerPage = useNavigateToOwnerPage();
	const { leave } = useLeave();
	// Leaving without making one goes back as Back does, so the automations' own Back doesn't
	// return here. With nothing before it, the bot's or project's page takes its place.
	const cancel = () => {
		leave(() => void navigateToOwnerPage(owner, { page: "home" }, { replace: true }));
	};
	return (
		<Page title="New automation" place={{ kind: "owner", owner, under: "automations" }}>
			{!resourcePermissions(owner).manageAutomations ? (
				<EmptyState title="No automation can be made here">
					Only members who manage {ownerName(owner)} can make one.
				</EmptyState>
			) : (
				<NewAutomationPage
					owner={owner}
					onCancel={cancel}
					onCreated={(automation) =>
						void navigateToOwnerPage(
							owner,
							{ page: "automation", automationId: automation.id },
							{ replace: true },
						)
					}
				/>
			)}
		</Page>
	);
}

/**
 * One of `owner`'s automations as its own page: how it is set up, under its
 * breadcrumb, with whether it runs and Start a run at the top. Somebody who
 * manages its automations without reaching the bot, as an administrator does
 * another member's personal bot, changes it the same way, but how it ran is
 * not theirs to read.
 */
export function AutomationSetup({
	owner,
	automationId,
}: {
	owner: ResourceOwner;
	automationId: string;
}) {
	const router = useRouter();
	const { leaveForPage } = useLeave();
	const backToList = () =>
		leaveForPage(router.buildLocation(ownerLinkOptions(owner, { page: "automations" })).href);
	const keys = usePanelKeys<HTMLElement>(backToList);
	const automations = useAutomations(resourceProjectId(owner));
	const listed = useListedAutomations(owner).automations?.find(
		(row) => row.automation.id === automationId,
	);
	const automation = automations.data?.find((one) => one.id === automationId);
	return (
		<section
			{...keys}
			aria-label={automation ? "Automation" : undefined}
			className="flex min-h-0 min-w-0 flex-1 flex-col"
		>
			{automation ? (
				<AutomationPanel
					owner={owner}
					chatId={listed?.chat?.id}
					standing={{
						id: automation.id,
						projectId: automation.projectId,
						state: automation.state,
						pausedAfterFailures: automation.pausedAfterFailures,
					}}
					onClose={undefined}
					onDeleted={backToList}
				/>
			) : (
				<Page
					label="Automation settings"
					title={listed?.automation.name ?? "Automation"}
					place={{ kind: "owner", owner, under: "automations" }}
					loading={automations.isPending}
				>
					{!automations.isPending && (
						<EmptyState
							title={automations.isError ? "Couldn't load this automation" : "Automation not found"}
						>
							{automations.isError ? API_DID_NOT_ANSWER : "It may have been removed."}
						</EmptyState>
					)}
				</Page>
			)}
		</section>
	);
}

/**
 * One bot's automations on its card, as how many it has. They are made and
 * changed on the bot's Automations page, which the row opens.
 */
export function BotAutomations({ bot }: { bot: Bot }) {
	const automations = useAutomations(bot.defaultProjectId);
	const count = automations.data?.length;
	return (
		<SettingsGroup>
			<SettingsRow
				label="Automations"
				sub={`What ${bot.name} does without being asked. Set up on its Automations page.`}
				trailing={count !== undefined && <RowValue>{count === 0 ? "None" : count}</RowValue>}
				chevron
				render={<Link {...botAutomationsLink(bot)} />}
			/>
		</SettingsGroup>
	);
}

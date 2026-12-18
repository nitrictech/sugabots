import type { Bot } from "@sugabots/contracts";
import { Link, useRouter } from "@tanstack/react-router";
import { useAutomations } from "@/lib/automations.ts";
import { useLeave } from "@/lib/back-navigation.ts";
import { API_DID_NOT_ANSWER } from "@/lib/failure.ts";
import { botAutomationsLink } from "@/lib/links.ts";
import {
	ownerLink,
	ownerLinkOptions,
	ownerName,
	type ResourceOwner,
	resourcePermissions,
	resourceProjectId,
	useNavigateToOwnerPage,
} from "@/lib/resource-owner.tsx";
import { useListedAutomations } from "@/shell/Automations.tsx";
import { CrumbSeparator, OwnerPageCrumb } from "@/shell/BotCrumb.tsx";
import { PageHeader } from "@/shell/Page.tsx";
import { type CloseStage, Stage } from "@/shell/Stage.tsx";
import { EmptyState } from "@/ui/patterns/empty-state.tsx";
import { SettingsGroup, SettingsRow } from "@/ui/patterns/settings-page.tsx";
import { Stack } from "@/ui/primitives/layout.tsx";
import { RowValue } from "@/ui/primitives/list-row.tsx";
import { PageBackBar } from "@/ui/primitives/page-actions.tsx";
import { Skeleton } from "@/ui/primitives/skeleton.tsx";
import { Surface } from "@/ui/primitives/surface.tsx";
import { Heading } from "@/ui/primitives/typography.tsx";
import { NewAutomationPage } from "./AutomationEditor.tsx";
import { AutomationPanel } from "./AutomationPanel.tsx";
import { PageBack } from "./page-back.tsx";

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
	// return here. With nothing before it, the bot's or project's page takes its place: its
	// automations would bring one with none straight back here.
	const cancel = () => {
		leave(() => void navigateToOwnerPage(owner, { page: "home" }, { replace: true }));
	};
	if (!resourcePermissions(owner).manageAutomations) {
		return (
			<EmptyState title="No automation can be made here">
				Only members who manage {ownerName(owner)} can make one.
			</EmptyState>
		);
	}
	return (
		<div className="tab-bar-clearance min-h-0 flex-1 overflow-y-auto">
			<BackToAutomations owner={owner} />
			<div className="max-md:hidden">
				<PageHeader
					title="New automation"
					parent={<OwnerPageCrumb owner={owner} page="automations" />}
					place={{ kind: "owner", owner }}
				/>
			</div>
			<NewAutomationPage
				headingLevel={2}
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
		</div>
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
	const automations = useAutomations(resourceProjectId(owner));
	const listed = useListedAutomations(owner).automations?.find(
		(row) => row.automation.id === automationId,
	);
	const router = useRouter();
	const { leaveForPage } = useLeave();
	const listHref = router.buildLocation(ownerLinkOptions(owner, { page: "automations" })).href;
	const navigation = <AutomationBreadcrumb owner={owner} />;
	const close: CloseStage = () => leaveForPage(listHref);
	if (automations.isPending) {
		const name = listed?.automation.name;
		return (
			<Stage
				headingLevel={1}
				label={name ?? "Automation"}
				navigation={navigation}
				icon={null}
				title={name ?? <span className="sr-only">Automation</span>}
				toolbar={
					<>
						<Skeleton aria-hidden className="h-5 w-16" />
						{resourcePermissions(owner).runAutomations && (
							<Skeleton aria-hidden className="h-7 w-24 max-md:size-11" />
						)}
					</>
				}
				onClose={close}
			>
				<span role="status" className="sr-only">
					Loading automation
				</span>
				<Surface aria-hidden variant="card" padding={6} className="mx-auto w-full max-w-3xl">
					<Stack gap={3}>
						<Skeleton className="mb-2 h-4 w-1/3" />
						<Skeleton className="h-2 w-3/4" />
						<Skeleton className="h-2 w-1/2" />
					</Stack>
				</Surface>
			</Stage>
		);
	}
	const automation = automations.data?.find((one) => one.id === automationId);
	if (!automation) {
		return (
			<Stage
				headingLevel={1}
				label="Automation"
				navigation={navigation}
				icon={null}
				title="Automation"
				onClose={close}
			>
				<EmptyState
					title={automations.isError ? "Couldn't load this automation" : "Automation not found"}
				>
					{automations.isError ? API_DID_NOT_ANSWER : "It may have been removed."}
				</EmptyState>
			</Stage>
		);
	}
	return (
		<AutomationPanel
			owner={owner}
			chatId={listed?.chat?.id}
			standing={{
				id: automation.id,
				projectId: automation.projectId,
				state: automation.state,
				pausedAfterFailures: automation.pausedAfterFailures,
			}}
			onClose={close}
			page={{ navigation }}
		/>
	);
}

function AutomationBreadcrumb({ owner }: { owner: ResourceOwner }) {
	return (
		<nav aria-label="Breadcrumb" className="hidden min-w-0 max-w-2/5 items-center gap-1.5 md:flex">
			<OwnerPageCrumb owner={owner} page="automations" />
			<CrumbSeparator />
		</nav>
	);
}

/** On a phone, where the new automation covers the list, the way back to the owner's automations. */
function BackToAutomations({ owner }: { owner: ResourceOwner }) {
	return (
		<PageBackBar compact className="md:hidden">
			<PageBack label="Automations" render={ownerLink(owner, { page: "automations" })} />
			<Heading level={1} variant="subpage" className="min-w-0 flex-1 truncate">
				New automation
			</Heading>
			<span aria-hidden className="size-11 shrink-0" />
		</PageBackBar>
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

import type { ChatDetails, MemberParticipant } from "@sugabots/contracts";
import type { ChatLocation } from "@/lib/chats.ts";
import { Breadcrumb, OwnerPageCrumb, ProjectCrumb } from "@/shell/BotCrumb.tsx";
import {
	AutomationFace,
	type BackTo,
	backToOwner,
	ChatHeader,
	type ChatPlace,
	type HeaderPlace,
	PlainChatHeader,
	type ResolvedToggle,
} from "./ChatHeader.tsx";
import { ProjectChatMenu, type ProjectChatToChange } from "./ProjectChatMenu.tsx";

/**
 * The bar across the top of a chat, as its kind has it: an automation's
 * feed's, under its project's or bot's automations; a project's chat's, under
 * its project, with its menu; or a bot's chat's, with its bot and who is in it.
 */
export function ChatKindHeader({
	chatLocation,
	details,
	chatId,
	place,
	detailsAvailable,
	projectChatName,
	projectChatToChange,
	resolved,
	onOpenDesktop,
}: {
	chatLocation: ChatLocation;
	/** The chat once loaded. */
	details: ChatDetails | undefined;
	chatId: string;
	place: ChatPlace;
	/** Whether Details may open beside the chat: not while something is open large there. */
	detailsAvailable: boolean;
	/** What a project's chat is called, as its project lists it. */
	projectChatName: string;
	/** Renaming a project's chat, for whoever may change the project. */
	projectChatToChange: ProjectChatToChange | undefined;
	/** Whether a project's chat is resolved, and how to change that; absent for any other chat. */
	resolved: ResolvedToggle | undefined;
	onOpenDesktop: () => void;
}) {
	const headerPlace = headerPlaceOf(place, {
		back: backToOwner(chatLocation),
		detailsAvailable,
	});
	if (details?.automation) {
		return (
			<PlainChatHeader
				{...headerPlace}
				title={details.chat.title}
				face={<AutomationFace />}
				crumbs={<OwnerPageCrumb owner={chatLocation} page="automations" />}
			/>
		);
	}
	if ("project" in chatLocation) {
		const { project } = chatLocation;
		return (
			<PlainChatHeader
				{...headerPlace}
				cards
				title={projectChatName}
				crumbs={
					<Breadcrumb>
						<ProjectCrumb project={project} />
					</Breadcrumb>
				}
				within={project.name}
				resolved={resolved}
				menu={projectChatToChange && <ProjectChatMenu {...projectChatToChange} />}
			/>
		);
	}
	return (
		<ChatHeader
			{...headerPlace}
			bot={chatLocation.bot}
			// A run's chat is stored under the automation's name and when the run began; it shows by the name.
			title={details?.automationRun?.automationName ?? details?.chat.title}
			resolved={resolved}
			members={details?.participants.filter(
				(participant): participant is MemberParticipant => participant.kind === "member",
			)}
			chatId={chatId}
			onOpenDesktop={onOpenDesktop}
		/>
	);
}

/**
 * What the header does around its title on the chat's own page: Back to
 * where it lives, and its Details.
 */
function headerPlaceOf(
	place: ChatPlace,
	{ back, detailsAvailable }: { back: BackTo; detailsAvailable: boolean },
): HeaderPlace {
	return {
		back,
		trailing: place.trailing,
		parent: place.parent,
		details: detailsAvailable
			? { open: place.detailsOpen, onChange: place.onDetailsChange }
			: undefined,
	};
}

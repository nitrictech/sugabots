import type {
	CurrentUser,
	ProjectMember,
	ProjectPermissions,
	ProjectRole,
	ResourcePermissions,
} from "@sugabots/contracts";

/** A roster entry for a project with one Manager. */
export function testProjectMember(
	{ id: memberId, name, email, image }: CurrentUser,
	role: ProjectRole,
	canBeManager = true,
): ProjectMember {
	return { memberId, name, email, image, role, canBeManager, removable: role !== "manager" };
}

const MANAGER_OF_RESOURCES: ResourcePermissions = {
	readHistory: true,
	resolveChats: true,
	editFiles: true,
	openSettings: true,
	deleteFiles: true,
	manageConnectors: true,
	manageComputer: true,
	useDesktop: true,
	manageAutomations: true,
	pauseAutomations: true,
	runAutomations: true,
};

const USER_OF_RESOURCES: ResourcePermissions = {
	...MANAGER_OF_RESOURCES,
	deleteFiles: false,
	manageConnectors: false,
	manageComputer: false,
	manageAutomations: false,
	pauseAutomations: false,
};

/** The only Manager of this project. */
export const MANAGER_IN_PROJECT: ProjectPermissions = {
	rename: true,
	addMembersAndBots: true,
	manageBotConnectors: true,
	manageMembers: true,
	manageBots: true,
	leave: false,
	join: false,
	delete: true,
	resources: MANAGER_OF_RESOURCES,
};

/** A Contributor in a Public project. */
export const CONTRIBUTOR_IN_PROJECT: ProjectPermissions = {
	...MANAGER_IN_PROJECT,
	manageBotConnectors: false,
	manageMembers: false,
	manageBots: false,
	rename: false,
	leave: true,
	delete: false,
	resources: USER_OF_RESOURCES,
};

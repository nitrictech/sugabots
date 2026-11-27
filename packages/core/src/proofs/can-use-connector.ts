import {
	type ConnectorAccess,
	type ConnectorTool,
	connectorToolWritesOrDeletes,
} from "@sugabots/contracts";
import { ActionForbidden, BotCannotReach, ResourceHidden } from "@sugabots/contracts/errors/proofs";
import { and, eq, inArray, type SQL, sql } from "drizzle-orm";
import { Effect, Result } from "effect";
import { type Executor, query } from "../database/database.ts";
import {
	type ConnectorRow,
	connector,
	placedChat,
	project,
	projectBotConnector,
	turn,
} from "../database/schema.ts";
import { isUuid } from "../ids/ids.ts";
import type { Principal } from "../principal.ts";
import { toolsOf } from "../providers/connectors/connector-store.ts";
import { toolAccessOf } from "../providers/connectors/tool-access.ts";
import { decideReach, mayInProjectAs, memberReaches, reachFacts, whoActs } from "./facts.ts";
import { defineProof, type Named, type Proof } from "./proof.ts";

export interface ReachesEnabledConnector<P, K> extends Proof<"ReachesEnabledConnector", [P, K]> {
	readonly principal: Named<P, Principal>;
	readonly connector: Named<K, string>;
	readonly workspace: string;
	readonly project: string;
	readonly revision: number;
	readonly handle: string;
	readonly connectorKind: ConnectorRow["kind"];
}

export interface CanUseConnector<P, K> extends Proof<"CanUseConnector", [P, K]> {
	readonly reach: ReachesEnabledConnector<P, K>;
	readonly tool: string;
	readonly writeOrDelete: boolean;
	readonly access: ConnectorAccess;
}

const ReachesEnabledConnectorProof = defineProof("ReachesEnabledConnector");
const CanUseConnectorProof = defineProof("CanUseConnector");

const connectorReach = <P, K>(principal: Named<P, Principal>, id: Named<K, string>) =>
	Effect.gen(function* () {
		const hidden = new ResourceHidden({ resource: "connector" });
		const [row] = isUuid(id.value)
			? yield* query((db) =>
					db
						.select({
							workspaceId: connector.workspaceId,
							projectId: connector.projectId,
							configurationRevision: connector.configurationRevision,
							handle: connector.handle,
							enabled: connector.enabled,
							kind: connector.kind,
							url: connector.url,
							tools: connector.tools,
							toolAccess: connector.toolAccess,
						})
						.from(connector)
						.where(eq(connector.id, id.value))
						.limit(1),
				)
			: [];
		if (!row?.enabled) return yield* hidden;
		const mayWrite = yield* connectorAccess(principal.value, id.value, row.projectId);
		const reach: ReachesEnabledConnector<P, K> = ReachesEnabledConnectorProof.prove(
			[principal, id],
			{
				principal,
				connector: id,
				workspace: row.workspaceId,
				project: row.projectId,
				revision: row.configurationRevision,
				handle: row.handle,
				connectorKind: row.kind,
			},
		);
		return { row, reach, mayWrite };
	});

const connectorToolSettings = {
	kind: connector.kind,
	url: connector.url,
	tools: connector.tools,
	toolAccess: connector.toolAccess,
};

function enabledConnectorRows(db: Executor, acting: Principal, selected: SQL | undefined) {
	const turn =
		acting._tag === "BotForAsker" || acting._tag === "AutomationRun" ? acting : undefined;
	return db
		.select({
			id: connector.id,
			workspaceId: connector.workspaceId,
			projectId: connector.projectId,
			configurationRevision: connector.configurationRevision,
			handle: connector.handle,
			...connectorToolSettings,
			workingProjectId: sql<string | null>`case
				when ${placedChat.projectId} = ${connector.projectId} or ${projectBotConnector.connectorId} is not null
				then ${placedChat.projectId}
			end`,
		})
		.from(connector)
		.leftJoin(placedChat, turn ? eq(placedChat.id, turn.chat) : sql`false`)
		.leftJoin(
			projectBotConnector,
			turn
				? and(
						eq(projectBotConnector.projectId, placedChat.projectId),
						eq(projectBotConnector.connectorId, connector.id),
						eq(projectBotConnector.botId, turn.bot),
						eq(projectBotConnector.addressRevision, connector.addressRevision),
					)
				: sql`false`,
		)
		.where(and(eq(connector.enabled, true), selected));
}

/** Reports why the current connector settings forbid the recorded call, if they do. */
export const checkConnectorCallSettings = (call: {
	readonly turnId: string;
	readonly connectorId: string;
	readonly connectorRevision: number | null;
	readonly remoteToolName: string | null;
}) =>
	Effect.gen(function* () {
		const { connectorRevision, remoteToolName } = call;
		if (connectorRevision === null || remoteToolName === null) return "connectorChanged";
		const [current] = yield* query((db) =>
			db
				.select({
					...connectorToolSettings,
					enabled: connector.enabled,
					revision: connector.configurationRevision,
					onInChatProject: sql<boolean>`(${connector.projectId} = ${placedChat.projectId}
						or ${projectBotConnector.connectorId} is not null)`,
				})
				.from(turn)
				.innerJoin(placedChat, eq(placedChat.id, turn.chatId))
				.innerJoin(connector, eq(connector.workspaceId, placedChat.workspaceId))
				.leftJoin(
					projectBotConnector,
					and(
						eq(projectBotConnector.projectId, placedChat.projectId),
						eq(projectBotConnector.connectorId, connector.id),
						eq(projectBotConnector.botId, turn.botId),
						eq(projectBotConnector.addressRevision, connector.addressRevision),
					),
				)
				.where(and(eq(turn.id, call.turnId), eq(connector.id, call.connectorId)))
				.limit(1),
		);
		if (!current) return "connectorChanged";
		if (!current.enabled || !current.onInChatProject) return "connectorOff";
		const { access } = readToolSettings(current, remoteToolName, {
			unlistedReadOnly: approval?.writeOrDelete === false ? true : null,
		});
		if (access === "off") return "connectorOff";
		return current.revision !== connectorRevision ||
			(approval && connectorApprovalNeedsRefresh(access, approval.approvalConnectorAccess))
			? "connectorChanged"
			: undefined;
	});

export const checkConnectorApprovalPermission = (
	memberId: string,
	call: { readonly connectorId: string; readonly turnId: string; readonly writeOrDelete: boolean },
) =>
	Effect.gen(function* () {
		const place = yield* query((db) =>
			reachFacts(
				db,
				sql`(select case when ${project.defaultOfBotId} = ${turn.botId}
					then ${placedChat.projectId} else ${connector.projectId} end
					from ${connector}
					inner join ${project} on ${project.id} = ${connector.projectId}
					inner join ${turn} on ${turn.id} = ${call.turnId}
					inner join ${placedChat} on ${placedChat.id} = ${turn.chatId}
					where ${connector.id} = ${call.connectorId}
						and ${connector.workspaceId} = ${placedChat.workspaceId})`,
				{ member: memberId },
			),
		);
		if (!place) return "connectorChanged" as const;
		if (
			!place.member ||
			!memberReaches(place.member, place.project) ||
			(call.writeOrDelete && !mayInProjectAs(place.member, place.project, "project.change"))
		)
			return yield* new ActionForbidden({ proof: "CanDecide" });
		return undefined;
	});

const connectorPlaces = (
	acting: Principal,
	{ projectId, workingProjectId }: { projectId: string; workingProjectId: string | null },
) =>
	Effect.gen(function* () {
		const who = whoActs(acting);
		const source = yield* query((db) => reachFacts(db, projectId, who));
		const own =
			source !== undefined &&
			(acting._tag === "BotForAsker" || acting._tag === "AutomationRun") &&
			acting.workspace === source.project.workspace &&
			source.project.defaultOf?.id === acting.bot;
		const working =
			own && workingProjectId && workingProjectId !== projectId
				? yield* query((db) => reachFacts(db, workingProjectId, who))
				: source;
		return { source, own, working };
	});

const connectorAccess = (
	acting: Principal,
	{ source, own, working }: Effect.Success<ReturnType<typeof connectorPlaces>>,
	workingProjectId: string | null,
) =>
	Effect.gen(function* () {
		const hidden = new ResourceHidden({ resource: "connector" });
		if (acting._tag === "WebhookCall") {
			if (acting.source.kind !== "github" || acting.source.connector !== id) return yield* hidden;
			return true;
		}
		const facts = yield* query((db) => reachFacts(db, projectId, whoActs(acting)));
		if (!facts) return yield* hidden;
		const botsOwn =
			(acting._tag === "BotForAsker" || acting._tag === "AutomationRun") &&
			acting.workspace === facts.project.workspace &&
			facts.project.defaultOf?.id === acting.bot;
		if (botsOwn) {
			if (acting._tag === "BotForAsker" && !memberReaches(facts.member, facts.project))
				return yield* hidden;
		} else {
			const decision = decideReach(acting, facts, undefined);
			if (decision.kind === "hidden") return yield* hidden;
			if (decision.kind === "botCannotReach")
				return yield* new BotCannotReach({ resource: "connector" });
			if (decision.as.kind === "webhook" || decision.as.kind === "systemWork")
				return yield* new ActionForbidden({ proof: "CanUseConnector" });
		}
		const member =
			acting._tag === "MemberSession" || acting._tag === "BotForAsker" ? facts.member : undefined;
		return (
			acting._tag === "AutomationRun" ||
			(member !== undefined && mayInProjectAs(member, facts.project, "project.change"))
		);
	});

export const proveCanReachConnector = <P, K>(
	principal: Named<P, Principal>,
	id: Named<K, string>,
) => connectorReach(principal, id).pipe(Effect.map(({ reach }) => reach));

export const proveCanUseConnector = <P, K>(
	principal: Named<P, Principal>,
	connectorId: Named<K, string>,
	tool: string,
	listed?: {
		readonly revision: number;
		readonly described: Pick<ConnectorTool, "name" | "readOnly" | "destructive"> & {
			readonly defaultAccess?: ConnectorAccess;
		};
	},
) =>
	Effect.gen(function* () {
		const { row, reach, mayWrite } = yield* connectorReach(principal, connectorId);
		if (listed && (listed.revision !== reach.revision || listed.described.name !== tool))
			return yield* new ResourceHidden({ resource: "connector" });
		const described = (row.kind === "mcp" ? listed?.described : undefined) ??
			toolsOf(row).find((described) => described.name === tool) ?? {
				name: tool,
				description: null,
				readOnly: null,
				destructive: null,
			};
		const writeOrDelete = connectorToolWritesOrDeletes(described);
		if (writeOrDelete && !mayWrite) return yield* new ActionForbidden({ proof: "CanUseConnector" });
		const proof: CanUseConnector<P, K> = CanUseConnectorProof.prove([principal, connectorId], {
			reach,
			tool,
			writeOrDelete,
			access: toolAccessOf(row.toolAccess, described),
		});
		return proof;
	});

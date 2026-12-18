import { BookOpen, Lock, X } from "lucide-react";
import { type FormEvent, useId, useState } from "react";
import { failureMessage } from "@/lib/failure.ts";
import {
	useConnectorRepositories,
	useMakeGitHubApp,
	usePrefetchReachableRepositories,
	useReachableRepositories,
} from "@/lib/github-connectors.ts";
import { noMatchesLabel, useSearchFilter } from "@/lib/search-filter.ts";
import { ConnectorMark } from "@/screens/connector-mark.tsx";
import { DirectoryBody, Page } from "@/shell/Page.tsx";
import {
	DialogFormBody,
	DialogFormFooter,
	DialogFormFrame,
	DialogFormHeader,
	DialogFormScroll,
	DialogFormStep,
} from "@/ui/patterns/dialog-form.tsx";
import { FilterField } from "@/ui/patterns/filter-field.tsx";
import {
	SettingsAddRow,
	SettingsControlRow,
	SettingsGroup,
	SettingsRow,
} from "@/ui/patterns/settings-page.tsx";
import { Alert } from "@/ui/primitives/alert.tsx";
import { Button } from "@/ui/primitives/button.tsx";
import { Dialog } from "@/ui/primitives/dialog.tsx";
import { IconButton } from "@/ui/primitives/icon-button.tsx";
import { Input } from "@/ui/primitives/input.tsx";
import { RowValue } from "@/ui/primitives/list-row.tsx";
import { PageBackLink } from "@/ui/primitives/page-actions.tsx";

/**
 * Connecting a project to GitHub: the project gets a private GitHub App of its
 * own, made on GitHub from Sugabots' manifest, owned by the organization named
 * or by the member, then installed there; its repositories are chosen on its
 * page once it is. A project connects to one account, since its computer can be
 * signed in to only one at GitHub.
 */
export function GitHubConnectStep({
	projectId,
	onBack,
}: {
	projectId: string;
	onBack: () => void;
}) {
	const id = useId();
	const make = useMakeGitHubApp(projectId);
	const [organization, setOrganization] = useState("");

	function submit(event: FormEvent) {
		event.preventDefault();
		make.mutate(organization.trim() || undefined);
	}

	return (
		<Page
			title="GitHub"
			back={
				<PageBackLink autoFocus label="Add connector" onClick={onBack} disabled={make.isPending} />
			}
		>
			<DirectoryBody>
				<form onSubmit={submit} className="flex flex-col gap-4">
					<SettingsGroup note="The organization whose repositories the project works on. Leave it empty for your own account. Making an app for an organization takes an owner or app manager there.">
						<SettingsRow
							icon={<ConnectorMark markId="github" name="GitHub" size="tile" />}
							label="GitHub"
							sub="The project gets a private GitHub App of its own: you make it on GitHub, then install it on the account it works on."
						/>
						<SettingsControlRow label="Organization" htmlFor={id}>
							<Input
								id={id}
								type="text"
								autoComplete="off"
								spellCheck={false}
								value={organization}
								onChange={(event) => setOrganization(event.target.value)}
								placeholder="Optional"
								className="flex-1"
							/>
						</SettingsControlRow>
					</SettingsGroup>
					{make.error && <Alert variant="destructive">{failureMessage(make.error)}</Alert>}
					<div className="flex justify-end gap-2">
						<Button type="submit" disabled={make.isPending}>
							Make on GitHub
						</Button>
					</div>
				</form>
			</DirectoryBody>
		</Page>
	);
}

/**
 * A GitHub connector's repositories, on its page: who added each, and, for
 * someone who manages the project's connectors, removing one or adding another
 * the connector's app reaches. Nothing until the app is installed.
 */
export function GitHubRepositoriesGroup({
	projectId,
	connectorId,
	appSettingsUrl,
	canManage,
}: {
	projectId: string;
	connectorId: string;
	/** Where the app's owner changes it on GitHub. */
	appSettingsUrl: string;
	canManage: boolean;
}) {
	const { repositories, add, remove } = useConnectorRepositories(projectId, connectorId);
	// Listing what the app reaches takes GitHub a while, so it starts before Add repository is chosen.
	usePrefetchReachableRepositories(
		projectId,
		connectorId,
		canManage && !!repositories.data?.account,
	);
	const [choosing, setChoosing] = useState(false);
	if (repositories.isPending) return null;
	if (repositories.isError)
		return <Alert variant="destructive">{failureMessage(repositories.error)}</Alert>;
	const { account, repositories: listed } = repositories.data;
	if (!account) return null;
	return (
		<>
			<SettingsGroup
				label="Repositories"
				// On the connector's page, straight under the page's own heading.
				headingLevel={2}
				note={
					<>
						The project's bots read these from its computer, and work on them with the tools below.
						They come from {account} on GitHub, through{" "}
						<a
							href={appSettingsUrl}
							target="_blank"
							rel="noreferrer"
							className="focus-ring rounded-sm font-medium text-primary"
						>
							the project's app
						</a>
						.
					</>
				}
			>
				{listed.length === 0 && <SettingsRow label="None yet" />}
				{listed.map((item) => (
					<SettingsRow
						key={item.repository}
						label={<span className="font-mono text-xs">{item.repository}</span>}
						sub={`Added by ${item.addedByName ?? "someone who has left"}`}
						trailing={
							canManage && (
								<IconButton
									label={`Remove ${item.repository}`}
									disabled={remove.isPending}
									onClick={() => remove.mutate(item.repository)}
								>
									<X size={16} />
								</IconButton>
							)
						}
					/>
				))}
				{canManage && <SettingsAddRow label="Add repository" onClick={() => setChoosing(true)} />}
			</SettingsGroup>
			{(add.error ?? remove.error) && (
				<Alert variant="destructive">{failureMessage(add.error ?? remove.error)}</Alert>
			)}
			<Dialog open={choosing} onOpenChange={setChoosing}>
				{choosing && (
					<AddRepositoryDialog
						projectId={projectId}
						connectorId={connectorId}
						account={account}
						accountRepositories={listed.map((one) => one.repository.toLowerCase())}
						onAdd={(repository) => add.mutateAsync(repository)}
						done={() => setChoosing(false)}
					/>
				)}
			</Dialog>
		</>
	);
}

/** Adding one of the repositories the connector's app reaches that the connector doesn't have yet. */
function AddRepositoryDialog({
	projectId,
	connectorId,
	account,
	accountRepositories,
	onAdd,
	done,
}: {
	projectId: string;
	connectorId: string;
	account: string;
	/** The connector's repositories, lowercased, which aren't offered again. */
	accountRepositories: readonly string[];
	onAdd: (repository: string) => Promise<unknown>;
	done: () => void;
}) {
	const reached = useReachableRepositories(projectId, connectorId);
	const [adding, setAdding] = useState<string>();
	const [error, setError] = useState<unknown>();
	const addable = (reached.data ?? []).filter(
		(one) => !accountRepositories.includes(one.repository.toLowerCase()),
	);
	const {
		query,
		setQuery,
		searching,
		matches: shown,
	} = useSearchFilter(addable, (one) => [one.repository]);

	async function addOne(repository: string) {
		setAdding(repository);
		setError(undefined);
		try {
			await onAdd(repository);
			done();
		} catch (cause) {
			setError(cause);
			setAdding(undefined);
		}
	}

	return (
		<DialogFormFrame>
			<DialogFormStep onSubmit={(event) => event.preventDefault()}>
				<DialogFormHeader title={`Add from ${account}`} />
				<DialogFormBody>
					<FilterField label="Filter repositories" value={query} onChange={setQuery} />
					{error !== undefined && <Alert variant="destructive">{failureMessage(error)}</Alert>}
					{reached.error && <Alert variant="destructive">{failureMessage(reached.error)}</Alert>}
					<DialogFormScroll height="repos">
						{shown.length > 0 ? (
							<SettingsGroup>
								{shown.map((choice) => (
									<SettingsRow
										key={choice.repository}
										icon={choice.private ? <Lock size={14} /> : <BookOpen size={14} />}
										label={<span className="font-mono text-xs">{choice.repository}</span>}
										sub={choice.private ? "Private" : "Public"}
										trailing={
											adding === choice.repository ? <RowValue>Adding…</RowValue> : undefined
										}
										onClick={
											adding === undefined ? () => void addOne(choice.repository) : undefined
										}
									/>
								))}
							</SettingsGroup>
						) : reached.isPending ? (
							<p className="m-0 px-1 text-muted-foreground text-xs">
								Finding the repositories the app reaches…
							</p>
						) : (
							!reached.isError && (
								<p className="m-0 px-1 text-muted-foreground text-xs">
									{!searching
										? `The connector has every repository the app reaches on ${account}.`
										: noMatchesLabel("repositories", query)}
								</p>
							)
						)}
					</DialogFormScroll>
				</DialogFormBody>
				<DialogFormFooter onCancel={done} cancelDisabled={adding !== undefined} />
			</DialogFormStep>
		</DialogFormFrame>
	);
}

import { ArrowUpRight, BookOpen, Lock, X } from "@nitric/suga-icons";
import { Link } from "@tanstack/react-router";
import { type FormEvent, type UIEvent, useId, useState } from "react";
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
	DialogForm,
	DialogFormBody,
	DialogFormFooter,
	DialogFormHeader,
	DialogFormScroll,
} from "@/ui/patterns/dialog-form.tsx";
import { FilterField } from "@/ui/patterns/filter-field.tsx";
import {
	SettingsAddRow,
	SettingsControlRow,
	SettingsGroup,
	SettingsRow,
} from "@/ui/patterns/settings-page.tsx";
import { Alert } from "@/ui/primitives/alert.tsx";
import { Button, buttonVariants } from "@/ui/primitives/button.tsx";
import { Dialog } from "@/ui/primitives/dialog.tsx";
import { IconButton } from "@/ui/primitives/icon-button.tsx";
import { Input } from "@/ui/primitives/input.tsx";
import { Stack } from "@/ui/primitives/layout.tsx";
import { ListRow } from "@/ui/primitives/list-row.tsx";
import { useButtonSize } from "@/ui/primitives/media.ts";
import { PageBackLink } from "@/ui/primitives/page-actions.tsx";
import { Skeleton } from "@/ui/primitives/skeleton.tsx";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/ui/primitives/tooltip.tsx";
import { Text } from "@/ui/primitives/typography.tsx";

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
	const buttonSize = useButtonSize();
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
						<Button size={buttonSize} type="submit" disabled={make.isPending}>
							Make on GitHub
						</Button>
					</div>
				</form>
			</DirectoryBody>
		</Page>
	);
}

function repositoryName(repository: string, account: string) {
	return repository.toLowerCase().startsWith(`${account.toLowerCase()}/`)
		? repository.slice(account.length + 1)
		: repository;
}

function revealScrolledName({ target }: UIEvent) {
	// Chromium keeps cutting off the name at the original ellipsis even after a swipe.
	if (target instanceof HTMLElement) target.toggleAttribute("data-scrolled", target.scrollLeft > 0);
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
	const buttonSize = useButtonSize();
	const { repositories, add, remove } = useConnectorRepositories(projectId, connectorId);
	// Listing what the app reaches takes GitHub a while, so it starts before Add repository is chosen.
	usePrefetchReachableRepositories(
		projectId,
		connectorId,
		canManage && !!repositories.data?.account,
	);
	const [choosing, setChoosing] = useState(false);
	if (repositories.isPending)
		return <Skeleton role="status" aria-label="Loading repositories" className="h-24" />;
	if (repositories.isError)
		return (
			<Alert variant="destructive" className="wrap-anywhere">
				{failureMessage(repositories.error)}
			</Alert>
		);
	const { account, repositories: listed } = repositories.data;
	if (!account) return null;
	const error = add.error ?? remove.error;
	return (
		<>
			<SettingsGroup
				label="Repositories"
				action={
					<Link
						to={appSettingsUrl}
						target="_blank"
						rel="noreferrer"
						className={buttonVariants({ size: buttonSize, variant: "link" })}
					>
						GitHub App settings <ArrowUpRight data-icon="inline-end" />
					</Link>
				}
				note={
					<Text className="wrap-anywhere">
						Bots can read these repositories from {account} on the project's computer and work on
						them with the tools below.
					</Text>
				}
			>
				{listed.length === 0 && (
					<SettingsRow label={<Text tone="muted">No repositories yet</Text>} />
				)}
				{listed.map((item) => (
					<ListRow key={item.repository}>
						<Stack gap={1} align="start" className="min-w-0 flex-1">
							<Tooltip>
								<TooltipTrigger
									render={
										<Link
											to={new URL(`https://github.com/${item.repository}`).href}
											target="_blank"
											rel="noreferrer"
											className={buttonVariants({
												size: buttonSize,
												variant: "link",
												className: "-mt-1 -ml-2.5 max-w-full",
											})}
										/>
									}
									aria-label={`${item.repository} on GitHub (opens in a new tab)`}
									onScrollCapture={revealScrolledName}
								>
									<Text className="truncate pointer-coarse:overflow-x-auto data-scrolled:text-clip">
										{repositoryName(item.repository, account)}
									</Text>
								</TooltipTrigger>
								<TooltipContent className="wrap-anywhere">{item.repository}</TooltipContent>
							</Tooltip>
							<Text size="xs" tone="muted" className="wrap-anywhere text-pretty">
								Added by {item.addedByName ?? "someone who has left"}
							</Text>
						</Stack>
						{canManage && (
							<IconButton
								label={`Remove ${item.repository}`}
								disabled={remove.isPending}
								onClick={() => remove.mutate(item.repository)}
							>
								<X />
							</IconButton>
						)}
					</ListRow>
				))}
				{canManage && (
					<SettingsAddRow
						label="Add repository"
						onClick={() => {
							if (add.isError) add.reset();
							setChoosing(true);
						}}
					/>
				)}
			</SettingsGroup>
			{!choosing && error && (
				<Alert variant="destructive" className="wrap-anywhere">
					{failureMessage(error)}
				</Alert>
			)}
			<Dialog open={choosing} onOpenChange={setChoosing}>
				{choosing && (
					<AddRepositoryDialog
						projectId={projectId}
						connectorId={connectorId}
						account={account}
						accountRepositories={listed.map((item) => item.repository.toLowerCase())}
						add={add}
						onAdded={() => setChoosing(false)}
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
	add,
	onAdded,
}: {
	projectId: string;
	connectorId: string;
	account: string;
	/** The connector's repositories, lowercased, which aren't offered again. */
	accountRepositories: readonly string[];
	add: ReturnType<typeof useConnectorRepositories>["add"];
	onAdded: () => void;
}) {
	const reached = useReachableRepositories(projectId, connectorId);
	const addable = (reached.data ?? []).filter(
		(one) => !accountRepositories.includes(one.repository.toLowerCase()),
	);
	const {
		query,
		setQuery,
		searching,
		matches: shown,
	} = useSearchFilter(addable, (one) => [one.repository]);

	return (
		<DialogForm width="wide" onSubmit={(event) => event.preventDefault()}>
			<DialogFormHeader title={`Add from ${account}`} />
			<DialogFormBody>
				<FilterField label="Filter repositories" value={query} onChange={setQuery} />
				{add.error && (
					<Alert variant="destructive" className="wrap-anywhere">
						{failureMessage(add.error)}
					</Alert>
				)}
				{reached.error && (
					<Alert variant="destructive" className="wrap-anywhere">
						{failureMessage(reached.error)}
					</Alert>
				)}
				{shown.length > 0 ? (
					<DialogFormScroll height="repos">
						<SettingsGroup>
							{shown.map((choice) => (
								<Tooltip
									key={choice.repository}
									onOpenChange={(open, details) => {
										// The row receives keyboard focus, but only the name responds to hover.
										if (open && details.reason === "trigger-hover") details.cancel();
									}}
								>
									<SettingsRow
										icon={choice.private ? <Lock /> : <BookOpen />}
										label={
											<Tooltip>
												<TooltipTrigger
													render={<span />}
													onScroll={revealScrolledName}
													className="block w-fit max-w-full truncate pointer-coarse:overflow-x-auto data-scrolled:text-clip"
												>
													{repositoryName(choice.repository, account)}
												</TooltipTrigger>
												<TooltipContent className="wrap-anywhere">
													{choice.repository}
												</TooltipContent>
											</Tooltip>
										}
										sub={choice.private ? "Private" : "Public"}
										trailing={
											add.isPending &&
											add.variables === choice.repository && (
												<Text role="status" size="xs" tone="muted">
													Adding…
												</Text>
											)
										}
										render={
											<TooltipTrigger
												type="button"
												aria-disabled={add.isPending}
												onClick={
													add.isPending
														? undefined
														: () => add.mutate(choice.repository, { onSuccess: onAdded })
												}
											/>
										}
									/>
									<TooltipContent className="wrap-anywhere">{choice.repository}</TooltipContent>
								</Tooltip>
							))}
						</SettingsGroup>
					</DialogFormScroll>
				) : (
					!reached.isError && (
						<Text as="p" role="status" size="sm" tone="muted" className="wrap-anywhere">
							{reached.isPending
								? "Loading repositories…"
								: searching
									? noMatchesLabel("repositories", query)
									: "No more repositories to add. To give the GitHub App access to more, close this dialog and choose Manage access."}
						</Text>
					)
				)}
			</DialogFormBody>
			<DialogFormFooter cancelDisabled={add.isPending} />
		</DialogForm>
	);
}

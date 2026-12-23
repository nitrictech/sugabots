import { ChevronDown, ChevronUp, Search } from "@nitric/suga-icons";
import {
	type BuiltInSearchProviderId,
	builtInSearchProviders,
	DEFAULT_SEARCH_BUILT_IN,
	type SearchProvider,
	type SearchProviderUpdate,
	searchBuiltInProvider,
} from "@sugabots/contracts";
import { useId, useState } from "react";
import { failureMessage } from "@/lib/failure.ts";
import { useProviderSettingsAction } from "@/lib/provider-settings-action.ts";
import { useSearchProvider, useSearchProviderActions } from "@/lib/search-provider.ts";
import { ChoiceCards } from "@/ui/patterns/choice-cards.tsx";
import { DeleteDialog } from "@/ui/patterns/delete-dialog.tsx";
import { SettingsGroup, SettingsRow } from "@/ui/patterns/settings-page.tsx";
import { Alert, AlertDescription, AlertTitle } from "@/ui/primitives/alert.tsx";
import { Button } from "@/ui/primitives/button.tsx";
import {
	Collapsible,
	CollapsibleContent,
	CollapsibleTrigger,
} from "@/ui/primitives/collapsible.tsx";
import { Row, Stack } from "@/ui/primitives/layout.tsx";
import { useButtonSize } from "@/ui/primitives/media.ts";
import { StatusMessage } from "@/ui/primitives/status.tsx";
import { Switch } from "@/ui/primitives/switch.tsx";
import { Text } from "@/ui/primitives/typography.tsx";
import { TextEntryRow } from "./text-entry-row.tsx";

/**
 * Let bots search the web and read web pages. Advanced settings choose the
 * workspace's search provider and manage its key. Exa works without a key.
 */
export function WebSearchSettings() {
	const provider = useSearchProvider();
	if (provider.isPending) {
		return (
			<Text as="p" size="xs" tone="muted" role="status">
				Loading web search settings…
			</Text>
		);
	}
	if (provider.isError) {
		return (
			<Alert variant="destructive">
				<Row gap={2} wrap>
					<Stack gap={0.5} className="min-w-field flex-1 break-words">
						<AlertTitle>Couldn't load web search settings</AlertTitle>
						<AlertDescription>{failureMessage(provider.error)}</AlertDescription>
					</Stack>
					<Button
						variant="outline"
						size="sm"
						disabled={provider.isFetching}
						onClick={() => void provider.refetch()}
					>
						{provider.isFetching ? "Trying again…" : "Try again"}
					</Button>
				</Row>
			</Alert>
		);
	}
	return <WebSearchGroups provider={provider.data} />;
}

function WebSearchGroups({ provider }: { provider: SearchProvider | null }) {
	const buttonSize = useButtonSize();
	const actions = useSearchProviderActions();
	const chosen = provider?.builtIn ?? DEFAULT_SEARCH_BUILT_IN;
	const builtIn = searchBuiltInProvider(chosen);
	const enabled = provider?.enabled ?? false;
	const hasKey = provider?.hasApiKey === true;
	const needsKey = builtIn.requiresApiKey && !hasKey;
	const [advancedOpen, setAdvancedOpen] = useState(needsKey);
	const [removingKey, setRemovingKey] = useState(false);
	const { error, setError, act } = useProviderSettingsAction();
	const pending =
		actions.replace.isPending ||
		actions.update.isPending ||
		actions.test.isPending ||
		actions.remove.isPending;
	const advancedLabel = advancedOpen ? "Hide advanced" : "Show advanced";
	const addKeyHint = advancedOpen ? "Add it below." : "Open advanced settings to add it.";
	const webAccessHintId = useId();
	const advancedHintId = useId();
	const testHintId = useId();

	/** Switching providers clears the saved key, so a provider that needs one starts off. */
	function choose(next: BuiltInSearchProviderId) {
		if (next === chosen) return;
		const nextEnabled = enabled && !searchBuiltInProvider(next).requiresApiKey;
		void act(async () => {
			await actions.replace.mutateAsync({ builtIn: next, enabled: nextEnabled });
			actions.test.reset();
		});
	}

	/** Changes the provider's settings, setting the default provider up first when there is none. */
	function configure(change: SearchProviderUpdate) {
		return act(async () => {
			if (provider) {
				await actions.update.mutateAsync(change);
			} else {
				await actions.replace.mutateAsync({
					builtIn: chosen,
					enabled: change.enabled ?? enabled,
					baseUrl: change.baseUrl,
					apiKey: change.apiKey ?? undefined,
				});
			}
			if (change.apiKey !== undefined || change.baseUrl !== undefined) actions.test.reset();
			if (change.apiKey === null) setRemovingKey(false);
		});
	}

	function showRemoveKeyDialog(open: boolean) {
		setError(undefined);
		setRemovingKey(open);
	}

	const searchTest = provider && !needsKey && (
		<Row gap={2.5}>
			<Button
				size={buttonSize}
				variant="secondary"
				aria-describedby={testHintId}
				disabled={pending}
				onClick={() => {
					setError(undefined);
					actions.test.mutate();
				}}
			>
				<Search data-icon="inline-start" />
				Test search
			</Button>
			<Text id={testHintId} className="min-w-0 flex-1 break-words">
				{testStanding(provider, actions.test)}
			</Text>
		</Row>
	);

	return (
		<Collapsible open={advancedOpen} onOpenChange={setAdvancedOpen} className="flex flex-col gap-8">
			<SettingsGroup>
				<SettingsRow
					label="Bots can use the web"
					sub={
						<Text id={webAccessHintId} role={needsKey ? "status" : undefined}>
							{needsKey
								? `${builtIn.name} needs an API key first. ${addKeyHint}`
								: `Search with ${builtIn.name} and read web pages`}
						</Text>
					}
					trailing={
						<Switch
							checked={enabled}
							disabled={needsKey || pending}
							aria-label="Bots can use the web"
							aria-describedby={webAccessHintId}
							onCheckedChange={(next) => configure({ enabled: next })}
						/>
					}
				/>
				<SettingsRow
					render={
						<CollapsibleTrigger aria-label={advancedLabel} aria-describedby={advancedHintId} />
					}
					label={advancedLabel}
					sub={<Text id={advancedHintId}>Search provider and API key</Text>}
					trailing={
						<Text tone="muted" className="shrink-0">
							{advancedOpen ? <ChevronUp aria-hidden /> : <ChevronDown aria-hidden />}
						</Text>
					}
				/>
			</SettingsGroup>
			<CollapsibleContent>
				<Stack gap={8}>
					<ChoiceCards
						label="Provider"
						stacked
						options={builtInSearchProviders.map(({ id, name, description }) => ({
							value: id,
							title: name,
							description,
						}))}
						value={chosen}
						disabled={pending}
						onChange={choose}
					/>
					<SettingsGroup
						key={chosen}
						label={builtIn.name}
						description={keyHint(builtIn, hasKey)}
						note={searchTest}
					>
						{builtIn.hosting === "local" && (
							<TextEntryRow
								label="Server URL"
								stackOnPhone
								saved={provider?.baseUrl ?? builtIn.baseUrl}
								placeholder={builtIn.baseUrl}
								disabled={pending}
								onSave={(baseUrl) => configure({ baseUrl })}
							/>
						)}
						<TextEntryRow
							label="API key"
							stackOnPhone
							secret
							saved={hasKey ? "" : undefined}
							placeholder="Paste your key"
							disabled={pending}
							onSave={(apiKey) => configure({ apiKey })}
							onRemove={hasKey ? () => showRemoveKeyDialog(true) : undefined}
						/>
					</SettingsGroup>
				</Stack>
			</CollapsibleContent>
			{error && !removingKey && <Alert variant="destructive">{error}</Alert>}
			<DeleteDialog
				open={removingKey}
				onOpenChange={showRemoveKeyDialog}
				title={`Remove the ${builtIn.name} key?`}
				description={keyRemovalWarning(builtIn)}
				confirmLabel="Remove"
				pending={pending}
				error={error}
				onDelete={() => void configure({ apiKey: null })}
			/>
		</Collapsible>
	);
}

type SearchProviderOption = (typeof builtInSearchProviders)[number];

function keyHint(builtIn: SearchProviderOption, hasKey: boolean) {
	if (hasKey) {
		return builtIn.hosting === "local"
			? "Changing the provider or server URL removes the saved API key."
			: "Changing the provider removes the saved API key.";
	}
	if (builtIn.requiresApiKey) return undefined;
	if (builtIn.id === "exa") {
		return "A key is optional. Without one, searches use Exa's free tier, which is rate limited.";
	}
	return "Only add a key if your server needs one.";
}

function keyRemovalWarning(builtIn: SearchProviderOption) {
	if (builtIn.requiresApiKey) return "Bots stop using the web until another key is added.";
	if (builtIn.id === "exa") return "Searches will use Exa's free tier, which is rate limited.";
	return "If your server needs a key, searches will fail until you add another one.";
}

/** What the last test search said, once one has run, or what the provider recorded. */
function testStanding(
	provider: SearchProvider,
	test: ReturnType<typeof useSearchProviderActions>["test"],
) {
	if (test.isPending) return <Text role="status">Testing…</Text>;
	if (test.isError)
		return <StatusMessage variant="error">{failureMessage(test.error)}</StatusMessage>;
	if (test.data) {
		return (
			<StatusMessage variant={test.data.reachable ? "success" : "error"}>
				{test.data.reachable ? "Search works" : (test.data.error ?? "The search didn't work.")}
			</StatusMessage>
		);
	}
	if (provider.status === "connected")
		return <StatusMessage variant="success">The last test search worked.</StatusMessage>;
	if (provider.status === "error") {
		return (
			<StatusMessage variant="error">
				{provider.lastTestError ?? "The last test search failed."}
			</StatusMessage>
		);
	}
	return "Runs one search with the saved settings.";
}

import { botPalettes, CREATION_MOODS, type LivelyFace, useMoodLoop } from "@sugabots/avatars";
import {
	BOT_NAME_MAX_LENGTH,
	type Bot,
	type BotColor,
	type BotEyes,
	type BotShape,
	type BotVisibility,
	type BuiltInProviderId,
	botColors,
	botEyes,
	botShapes,
	type ProviderModelCapability,
} from "@sugabots/contracts";
import { ProviderLogo } from "@sugabots/provider-logos";
import { useNavigate } from "@tanstack/react-router";
import { cn } from "cn";
import { AudioLines, Brain, ChevronLeft, Eye, Image, SmilePlus, Star, Wrench } from "lucide-react";
import { type FormEvent, type ReactNode, useEffect, useId, useRef, useState } from "react";
import { useBots, useCreateBot, useModels } from "@/lib/bots.ts";
import { useStartInterview } from "@/lib/chats.ts";
import { failureMessage } from "@/lib/failure.ts";
import { botLink, chatLink } from "@/lib/links.ts";
import { modelName } from "@/lib/model-providers.ts";
import { searchModels } from "@/lib/model-search.ts";
import { formatCount } from "@/lib/name-list.ts";
import { noMatchesLabel } from "@/lib/search-filter.ts";
import { useWorkspacePermissions } from "@/lib/workspace.ts";
import { BotColorPicker, EyesGlyph, ShapeGlyph } from "@/shell/AvatarPicker.tsx";
import { BotAvatar } from "@/shell/Bot.tsx";
import { ChoiceCards } from "@/ui/patterns/choice-cards.tsx";
import {
	DialogForm,
	DialogFormBody,
	DialogFormFooter,
	DialogFormHeader,
} from "@/ui/patterns/dialog-form.tsx";
import { FilterField } from "@/ui/patterns/filter-field.tsx";
import { Alert } from "@/ui/primitives/alert.tsx";
import { AvatarFallback, Avatar as ProviderAvatar } from "@/ui/primitives/avatar.tsx";
import { Badge } from "@/ui/primitives/badge.tsx";
import { Button } from "@/ui/primitives/button.tsx";
import { Dialog } from "@/ui/primitives/dialog.tsx";
import { Field, FieldContent, FieldLabel, FieldTitle } from "@/ui/primitives/field.tsx";
import { IconButton } from "@/ui/primitives/icon-button.tsx";
import { initialOf } from "@/ui/primitives/initial.ts";
import { Input } from "@/ui/primitives/input.tsx";
import { Stack } from "@/ui/primitives/layout.tsx";
import { RadioGroup, RadioGroupItem } from "@/ui/primitives/radio-group.tsx";
import { Separator } from "@/ui/primitives/separator.tsx";
import { Surface } from "@/ui/primitives/surface.tsx";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/ui/primitives/tabs.tsx";
import { Heading, Text } from "@/ui/primitives/typography.tsx";

/** A bot's avatar: its color, shape and eyes. */
export interface Avatar {
	color: BotColor;
	shape: BotShape;
	eyes: BotEyes;
}

/** How many avatars are offered, with Customize after them, two rows of four. */
const AVATARS_OFFERED = 7;

/** How many models Suggested holds: the default, then those most bots use. */
const SUGGESTED_MODELS = 3;

/** A model the bot can think with, as the workspace lists those switched on. */
interface OfferedModel {
	modelId: string;
	displayName: string | null;
	providerName: string;
	providerBuiltIn: BuiltInProviderId | null;
	capabilities: readonly ProviderModelCapability[];
}

/** Which part of an avatar is being chosen. */
export type Part = "shape" | "eyes";

/**
 * Making a bot. At the left the bot as it will be, on a tint of its color,
 * its name written over it, and a few avatars drawn at random, with Customize
 * for its color, head and eyes, which open at the right in place of the
 * models. At the right the models it can think with, the suggested first,
 * then each provider's. It has the first of `visibilities` unless another of
 * them is chosen, and starts by asking its creator what it's for in its first
 * chat.
 */
export function NewBotDialog({
	onCreated,
	visibilities,
}: {
	onCreated: (bot: Bot) => Promise<void>;
	/** The visibilities the member may give a bot they make, in the order the choice shows them. */
	visibilities: readonly BotVisibility[];
}) {
	const [name, setName] = useState("");
	const [avatars, setAvatars] = useState(randomAvatars);
	const [chosenAvatar, setChosenAvatar] = useState(0);
	const [customizing, setCustomizing] = useState(false);
	const [part, setPart] = useState<Part>("shape");
	const [chosenModel, setChosenModel] = useState<string>();
	const create = useCreateBot();
	const [chosenVisibility, setVisibility] = useState<BotVisibility>();
	// Permissions may arrive, or change, after the dialog is first rendered, so a choice
	// they no longer allow falls back to the first they do.
	const visibility =
		chosenVisibility && visibilities.includes(chosenVisibility)
			? chosenVisibility
			: (visibilities[0] ?? "personal");
	const personalOnly = visibilities.length === 1 && visibilities[0] === "personal";
	const models = useModels();
	const offered: readonly OfferedModel[] = models.data?.models ?? [];
	// The default goes unoffered while a failed test has its provider off.
	const model =
		chosenModel ??
		offered.find((candidate) => candidate.modelId === models.data?.defaultModel)?.modelId ??
		offered[0]?.modelId;
	const trimmedName = name.trim();
	const avatar = avatars[chosenAvatar] ??
		avatars[0] ?? { color: "violet", shape: "circle", eyes: "pill" };

	function change(changes: Partial<Avatar>) {
		setAvatars(
			avatars.map((one, index) => (index === chosenAvatar ? { ...one, ...changes } : one)),
		);
	}

	async function submit(event: FormEvent) {
		event.preventDefault();
		if (!trimmedName || !model) return;
		try {
			// Made without instructions, a bot starts by interviewing its creator.
			const bot = await create.mutateAsync({ name: trimmedName, model, visibility, ...avatar });
			await onCreated(bot);
		} catch {
			return;
		}
	}

	// A tint of the bot's color, so the bot is shown in its own light.
	const stage = {
		background: `color-mix(in oklab, ${botPalettes[avatar.color].face} 9%, var(--muted))`,
	};
	const canCreate = Boolean(trimmedName && model) && !create.isPending;
	const failures = (
		<>
			{create.error && (
				<Alert variant="destructive" ref={scrollIntoViewWhenShown}>
					{failureMessage(create.error, {
						Conflict: "A bot with that name already exists. Try another name.",
						Forbidden: "You can't make a bot in this workspace.",
					})}
				</Alert>
			)}
			{models.error && (
				<Alert variant="destructive" ref={scrollIntoViewWhenShown}>
					Models couldn't be loaded. Close this and try again.
				</Alert>
			)}
		</>
	);

	return (
		<DialogForm width="wide" onSubmit={submit}>
			<DialogFormHeader title="New bot" />
			<DialogFormBody>
				<AvatarEditorLayout
					preview={
						<div className="flex shrink-0 flex-col items-center gap-5 p-6 md:w-72" style={stage}>
							<Input
								aria-label="Name"
								value={name}
								onChange={(event) => setName(event.target.value)}
								placeholder="Name your bot"
								maxLength={BOT_NAME_MAX_LENGTH}
								autoComplete="off"
								className="text-center"
							/>
							<div className="grid flex-1 place-items-center">
								<CreationFace avatar={avatar} />
							</div>
							<LookGrid
								avatars={avatars}
								chosen={chosenAvatar}
								onChoose={(index) => {
									setChosenAvatar(index);
									setCustomizing(false);
								}}
								customizing={customizing}
								onCustomize={() => setCustomizing(!customizing)}
							/>
						</div>
					}
				>
					{customizing ? (
						<AvatarStep
							part={part}
							avatar={avatar}
							onPartChange={setPart}
							onChange={change}
							onDone={() => setCustomizing(false)}
						/>
					) : (
						<ModelPicker
							models={offered}
							value={model}
							defaultModel={models.data?.defaultModel}
							loading={models.isPending}
							onChoose={setChosenModel}
						/>
					)}
				</AvatarEditorLayout>
				<ChoiceCards
					label="Who can see it?"
					value={visibility}
					onChange={setVisibility}
					options={BOT_VISIBILITY_OPTIONS.filter((option) => visibilities.includes(option.value))}
					disabled={personalOnly}
					description={personalOnly ? "Your role lets you make personal bots only." : undefined}
				/>
				{failures}
			</DialogFormBody>
			<DialogFormFooter
				action="Create"
				actionDisabled={!canCreate}
				cancelDisabled={create.isPending}
			/>
		</DialogForm>
	);
}

/** In both dialogs the preview sits above the controls on phones and beside them on wider screens. */
export function AvatarEditorLayout({
	preview,
	children,
}: {
	preview: ReactNode;
	children: ReactNode;
}) {
	return (
		// Reach the edges of the dialog, past the body's inset.
		<Stack className="-mx-4 shrink-0 md:h-avatar-editor">
			<Separator aria-hidden />
			<Stack className="min-h-0 md:flex-1 md:flex-row">
				{preview}
				<Separator aria-hidden className="md:hidden" />
				<Separator aria-hidden orientation="vertical" className="max-md:hidden" />
				<Stack className="min-h-0 min-w-0 flex-1">{children}</Stack>
			</Stack>
			<Separator aria-hidden />
		</Stack>
	);
}

/** Seven starting avatars. The last cell opens the editor for the selected avatar. */
function LookGrid({
	avatars,
	chosen,
	onChoose,
	customizing,
	onCustomize,
}: {
	avatars: readonly Avatar[];
	chosen: number;
	onChoose: (index: number) => void;
	customizing: boolean;
	onCustomize: () => void;
}) {
	return (
		<div className="grid w-full max-w-60 grid-cols-4 grid-rows-2 gap-2">
			<RadioGroup
				aria-label="Avatars"
				value={chosen}
				onValueChange={onChoose}
				className="col-span-full row-span-full grid-cols-4"
			>
				{avatars.map((avatar, index) => (
					<Tile
						// biome-ignore lint/suspicious/noArrayIndexKey: Each avatar is edited in place.
						key={index}
						value={index}
						label={`${avatar.color} ${avatar.shape}`}
					>
						<BotAvatar color={avatar.color} eyes={avatar.eyes} shape={avatar.shape} size={32} />
					</Tile>
				))}
			</RadioGroup>
			<IconButton
				label="Color, shape and eyes"
				size="icon-lg"
				variant="secondary"
				onClick={onCustomize}
				aria-pressed={customizing}
				className="col-start-4 row-start-2 place-self-center"
			>
				<SmilePlus aria-hidden />
			</IconButton>
		</div>
	);
}

/**
 * The models switched on for the workspace, to search: Suggested first, the
 * default and those most bots think with, then each provider's under its logo.
 * Each shows what it can do, and a radio for the one chosen.
 */
function ModelPicker({
	models,
	value,
	defaultModel,
	loading,
	onChoose,
}: {
	models: readonly OfferedModel[];
	value: string | undefined;
	defaultModel: string | null | undefined;
	loading: boolean;
	onChoose: (modelId: string) => void;
}) {
	const [search, setSearch] = useState("");
	const list = useRef<HTMLDivElement>(null);
	const searching = search.trim() !== "";
	const found = searchModels(models, search);
	const { bots } = useBots();
	const countUsers = (modelId: string) => bots?.filter((bot) => bot.model === modelId).length ?? 0;
	const suggested = searching
		? []
		: [...models]
				.sort(
					(a, b) =>
						Number(b.modelId === defaultModel) - Number(a.modelId === defaultModel) ||
						countUsers(b.modelId) - countUsers(a.modelId),
				)
				.filter((model, index) => index === 0 || countUsers(model.modelId) > 0)
				.slice(0, SUGGESTED_MODELS);
	const rest = found.filter((model) => !suggested.includes(model));
	const providers = [...new Set(rest.map((model) => model.providerName))];

	const row = (model: OfferedModel) => (
		<ModelRow key={model.modelId} model={model} isDefault={model.modelId === defaultModel} />
	);

	return (
		<section aria-label="Model" className="flex min-h-0 flex-1 flex-col">
			<div className="flex shrink-0 flex-col gap-4 px-5 pt-5 pb-3">
				<Heading level={2} variant="section" className={HEADER_ROW}>
					Model
				</Heading>
				<FilterField
					label="Filter models"
					value={search}
					onChange={setSearch}
					onKeyDown={(event) => {
						if (event.key === "Enter" && found[0]) onChoose(found[0].modelId);
						if (event.key === "ArrowDown")
							list.current?.querySelector<HTMLElement>("[role=radio]")?.focus();
					}}
					placeholder={`Filter ${formatCount(models.length, "model", "models")}`}
					autoComplete="off"
				/>
			</div>
			<div className="min-h-0 flex-1 overflow-y-auto px-5 pb-4 max-md:max-h-96">
				<RadioGroup
					ref={list}
					aria-label="Model"
					value={value ?? null}
					onValueChange={(modelId) => onChoose(modelId as string)}
					className="content-start gap-0"
				>
					{found.length === 0 && (
						<Text as="p" size="xs" tone="muted" className="my-3">
							{loading
								? "Loading models…"
								: models.length === 0
									? "No models are turned on yet. Connect one in Settings under Models."
									: noMatchesLabel("models", search)}
						</Text>
					)}
					{suggested.length > 0 && (
						<ModelGroup label="Suggested" mark={<Star aria-hidden size={14} strokeWidth={1.75} />}>
							{suggested.map(row)}
						</ModelGroup>
					)}
					{providers.map((provider) => {
						const inGroup = rest.filter((model) => model.providerName === provider);
						return (
							<ModelGroup
								key={provider}
								label={provider}
								mark={inGroup[0] && <ProviderMark model={inGroup[0]} />}
							>
								{inGroup.map(row)}
							</ModelGroup>
						);
					})}
				</RadioGroup>
			</div>
		</section>
	);
}

function ModelGroup({
	label,
	mark,
	children,
}: {
	label: string;
	mark: ReactNode;
	children: ReactNode;
}) {
	return (
		<section aria-label={label} className="flex flex-col gap-2 pb-2">
			<Heading level={3} variant="label" className="mt-2 mb-1.5 flex items-center gap-2">
				{mark}
				{label}
			</Heading>
			{children}
		</section>
	);
}

/** What a model can do, as the icons on its row draw it, with the words a screen reader hears. */
const CAPABILITY_ICONS: Partial<
	Record<ProviderModelCapability, { icon: typeof Wrench; label: string }>
> = {
	tools: { icon: Wrench, label: "uses tools" },
	vision: { icon: Eye, label: "reads images" },
	thinking: { icon: Brain, label: "thinks" },
	images: { icon: Image, label: "makes images" },
	audio: { icon: AudioLines, label: "hears and speaks" },
};

/**
 * A model to choose: its name, Default on the workspace's default, under it
 * what it can do, and a radio at its end.
 */
function ModelRow({ model, isDefault }: { model: OfferedModel; isDefault: boolean }) {
	const shown = model.capabilities.flatMap((capability) => {
		const drawn = CAPABILITY_ICONS[capability];
		return drawn ? [{ capability, ...drawn }] : [];
	});
	const id = useId();
	return (
		<FieldLabel htmlFor={id}>
			<Field orientation="horizontal">
				<FieldContent>
					<FieldTitle className="wrap-anywhere">
						{modelName(model)}
						{isDefault && <Badge variant="outline">Default</Badge>}
					</FieldTitle>
					{shown.length > 0 && (
						<Text tone="muted" className="flex items-center gap-1.5">
							{shown.map(({ capability, icon: Icon, label }) => (
								<span key={capability} title={label} className="flex">
									<Icon aria-hidden size={13} strokeWidth={1.75} />
									<span className="sr-only">{label}</span>
								</span>
							))}
						</Text>
					)}
				</FieldContent>
				<RadioGroupItem value={model.modelId} id={id} />
			</Field>
		</FieldLabel>
	);
}

/** The bot being made, large: hopping each time its avatar changes, and moving through `CREATION_MOODS`. */
function CreationFace({ avatar }: { avatar: Avatar }) {
	const mood = useMoodLoop(CREATION_MOODS);
	const eyes = useRef<LivelyFace>(null);
	const key = avatarKey(avatar);
	const shownKey = useRef(key);
	useEffect(() => {
		if (key === shownKey.current) return;
		shownKey.current = key;
		eyes.current?.hop();
	}, [key]);
	return (
		<BotAvatar
			color={avatar.color}
			eyes={avatar.eyes}
			shape={avatar.shape}
			size={112}
			lively={{ mood, watchPointer: true, ref: eyes }}
		/>
	);
}

/** Names an avatar, so the bot hops whenever any part of it changes. */
function avatarKey({ color, shape, eyes }: Avatar): string {
	return `${color}-${shape}-${eyes}`;
}

/** Avatars to start from, with no color twice before every color has been used. */
function randomAvatars(): Avatar[] {
	const colors = [...shuffled(botColors), ...shuffled(botColors)].slice(0, AVATARS_OFFERED);
	return colors.map((color) => ({ color, shape: pick(botShapes), eyes: pick(botEyes) }));
}

function pick<Item>(items: readonly Item[]): Item {
	return items[Math.floor(Math.random() * items.length)] as Item;
}

function shuffled<Item>(items: readonly Item[]): Item[] {
	const copy = [...items];
	for (let index = copy.length - 1; index > 0; index--) {
		const other = Math.floor(Math.random() * (index + 1));
		[copy[index], copy[other]] = [copy[other] as Item, copy[index] as Item];
	}
	return copy;
}

/** The entire tile chooses the avatar or part it shows. */
function Tile({
	value,
	label,
	children,
}: {
	value: number | string;
	label: string;
	children: ReactNode;
}) {
	const id = useId();
	return (
		<FieldLabel htmlFor={id} className="aspect-square max-w-16">
			<Field orientation="horizontal" className="relative h-full justify-center">
				<RadioGroupItem id={id} value={value} aria-label={label} className="absolute sr-only" />
				{children}
			</Field>
		</FieldLabel>
	);
}

/** The title row has the same height for the models and the avatar's parts. */
const HEADER_ROW = "flex h-6 shrink-0 items-center";

/** The dialog footer stays in view even when a short screen hides the failure. */
export function scrollIntoViewWhenShown(alert: HTMLDivElement | null) {
	alert?.scrollIntoView({ block: "nearest" });
}

/** A step past the start: Back, and its title or tabs beside it. */
function StepHeader({ onBack, children }: { onBack?: () => void; children: ReactNode }) {
	return (
		// The same row as the models' title, so a step's tabs sit level with "Model".
		<div className="shrink-0 px-5 pt-5 pb-4">
			<div className={cn(HEADER_ROW, "gap-2")}>
				{onBack && (
					<Button variant="ghost" size="sm" className="self-start" onClick={onBack}>
						<ChevronLeft data-icon="inline-start" aria-hidden />
						Back
					</Button>
				)}
				{children}
			</div>
		</div>
	);
}

/**
 * Every head shape, drawn bare in the avatar's color, or every pair of eyes,
 * drawn alone, with the colors along the foot. Given `onDone`, Back returns
 * to where it was opened from; a bot's own editor shows it with nothing to
 * go back to.
 */
export function AvatarStep({
	part,
	avatar,
	onPartChange,
	onChange,
	onDone,
}: {
	part: Part;
	avatar: Avatar;
	onPartChange: (part: Part) => void;
	onChange: (changes: Partial<Avatar>) => void;
	/** Back from it to the models, in its own header; absent in a bot's own avatar editor. */
	onDone?: () => void;
}) {
	return (
		<Tabs
			value={part}
			onValueChange={(chosen) => onPartChange(chosen === "eyes" ? "eyes" : "shape")}
			className="min-h-0 flex-1"
		>
			<StepHeader onBack={onDone}>
				<TabsList aria-label="Part">
					<TabsTrigger value="shape">Shape</TabsTrigger>
					<TabsTrigger value="eyes">Eyes</TabsTrigger>
				</TabsList>
			</StepHeader>
			<TabsContent value="shape" className="flex min-h-0 min-w-0 flex-1 flex-col">
				<TileGrid label="Shape" value={avatar.shape} onChange={(shape) => onChange({ shape })}>
					{botShapes.map((one) => (
						<Tile key={one} value={one} label={one}>
							<span className="flex" style={{ color: botPalettes[avatar.color].face }}>
								<ShapeGlyph shape={one} />
							</span>
						</Tile>
					))}
				</TileGrid>
			</TabsContent>
			<TabsContent value="eyes" className="flex min-h-0 min-w-0 flex-1 flex-col">
				<TileGrid label="Eyes" value={avatar.eyes} onChange={(eyes) => onChange({ eyes })}>
					{botEyes.map((one) => (
						<Tile key={one} value={one} label={one}>
							<EyesGlyph eyes={one} />
						</Tile>
					))}
				</TileGrid>
			</TabsContent>
			<div className="shrink-0 px-5 pb-5">
				<Surface radius="2xl" border padding={{ x: 4, y: 3.5 }}>
					<BotColorPicker value={avatar.color} onChange={(color) => onChange({ color })} />
				</Surface>
			</div>
		</Tabs>
	);
}

/** The tiles of one part of an avatar, four to a row, scrolling when they don't fit. */
function TileGrid<Value extends BotShape | BotEyes>({
	label,
	value,
	onChange,
	children,
}: {
	label: string;
	value: Value;
	onChange: (value: Value) => void;
	children: ReactNode;
}) {
	return (
		<div className="min-h-0 flex-1 overflow-y-auto px-5 pb-4">
			<RadioGroup
				aria-label={label}
				value={value}
				onValueChange={onChange}
				className="grid-cols-4 justify-items-center"
			>
				{children}
			</RadioGroup>
		</div>
	);
}

/** A model's provider, as its logo, or its initial when it has none. */
function ProviderMark({ model }: { model: OfferedModel }) {
	return model.providerBuiltIn ? (
		<ProviderLogo builtIn={model.providerBuiltIn} className="size-3.5 shrink-0" />
	) : (
		<ProviderAvatar size="sm">
			<AvatarFallback>{initialOf(model.providerName)}</AvatarFallback>
		</ProviderAvatar>
	);
}

/** Who can see a bot, and what each choice means, as it is made and in its settings. */
export const BOT_VISIBILITY_OPTIONS = [
	{
		value: "public",
		title: "Public",
		description: "Everyone in the workspace can see it and talk to it.",
	},
	{
		value: "private",
		title: "Private",
		description: "Only its members and the workspace's admins can see it.",
	},
	{
		value: "personal",
		title: "Personal",
		description: "Only you can see it, and it acts with your access. This can't be changed later.",
	},
] as const satisfies readonly { value: BotVisibility; title: string; description: string }[];

/**
 * What starts a bot, absent where the viewer may not make one, and the dialog
 * that makes it, which must be rendered for it to open. It opens the bot once
 * it is made, on the chat in which it interviews its maker when it has one.
 */
export function useNewBot(): { start?: () => void; dialog: ReactNode } {
	const [creating, setCreating] = useState(false);
	const navigate = useNavigate();
	const may = useWorkspacePermissions();
	const interview = useStartInterview();
	const visibilities = BOT_VISIBILITY_OPTIONS.map((option) => option.value).filter((visibility) =>
		visibility === "personal" ? may.createPersonalBots : may.createBots,
	);
	return {
		start: visibilities.length > 0 ? () => setCreating(true) : undefined,
		dialog: (
			<Dialog open={creating} onOpenChange={setCreating}>
				<NewBotDialog
					visibilities={visibilities}
					onCreated={async (bot) => {
						setCreating(false);
						const chat = await interview.mutateAsync(bot.id).catch(() => null);
						if (chat) await navigate(chatLink({ bot, chatId: chat.id }));
						else await navigate(botLink(bot));
					}}
				/>
			</Dialog>
		),
	};
}

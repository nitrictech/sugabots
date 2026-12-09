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
import { AudioLines, Brain, Eye, Image, SmilePlus, Star, Wrench } from "lucide-react";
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
import { FilterField } from "@/ui/patterns/filter-field.tsx";
import { LetterTile } from "@/ui/patterns/letter-tile.tsx";
import { Alert } from "@/ui/primitives/alert.tsx";
import { Button } from "@/ui/primitives/button.tsx";
import { Input } from "@/ui/primitives/input.tsx";
import { RadioGroup, RadioGroupItem } from "@/ui/primitives/radio-group.tsx";
import {
	ResponsiveDialog,
	ResponsiveDialogBack,
	ResponsiveDialogBody,
	ResponsiveDialogContent,
	ResponsiveDialogFooter,
	ResponsiveDialogForm,
	ResponsiveDialogHeader,
} from "@/ui/primitives/responsive-dialog.tsx";
import { SectionLabel } from "@/ui/primitives/section-label.tsx";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/ui/primitives/tabs.tsx";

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
 * then each provider's. It is public unless made private or personal, and
 * starts by asking its creator what it's for in its first chat.
 */
export function NewBotDialog({ onCreated }: { onCreated: (bot: Bot) => Promise<void> }) {
	const [name, setName] = useState("");
	const [avatars, setAvatars] = useState(randomAvatars);
	const [chosenAvatar, setChosenAvatar] = useState(0);
	const [customizing, setCustomizing] = useState(false);
	const [part, setPart] = useState<Part>("shape");
	const [chosenModel, setChosenModel] = useState<string>();
	const create = useCreateBot();
	const [visibility, setVisibility] = useState<BotVisibility>("public");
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
				<Alert variant="destructive">
					{failureMessage(create.error, {
						Conflict: "A bot with that name already exists. Try another name.",
						Forbidden: "You can't make a bot in this workspace.",
					})}
				</Alert>
			)}
			{models.error && (
				<Alert variant="destructive">Models couldn't be loaded. Close this and try again.</Alert>
			)}
		</>
	);

	return (
		<ResponsiveDialogContent width="wide">
			<ResponsiveDialogHeader title="New bot" />
			<ResponsiveDialogForm onSubmit={submit}>
				<ResponsiveDialogBody className="p-0">
					<div className="flex shrink-0 flex-col border-border border-y md:h-avatar-editor md:flex-row">
						<div
							className="flex shrink-0 flex-col items-center gap-5 p-6 transition-colors md:w-72"
							style={stage}
						>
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
						<div className="flex min-h-0 min-w-0 flex-1 flex-col border-border bg-popover max-md:border-t md:border-l">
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
						</div>
					</div>
					<div className="flex flex-col gap-4 px-4 pb-4">
						<ChoiceCards
							label="Who can see it?"
							value={visibility}
							onChange={setVisibility}
							options={BOT_VISIBILITY_OPTIONS}
						/>
						{failures}
					</div>
				</ResponsiveDialogBody>
				<ResponsiveDialogFooter busy={create.isPending}>
					<Button type="submit" disabled={!canCreate}>
						Create
					</Button>
				</ResponsiveDialogFooter>
			</ResponsiveDialogForm>
		</ResponsiveDialogContent>
	);
}

/**
 * The avatars to start from, two rows of four with Customize last, which opens
 * the chosen one's color, head and eyes beside them. The chosen one is
 * ringed. Each is a native radio, so arrow keys move the choice.
 */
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
	const group = useId();
	return (
		<fieldset className="m-0 grid grid-cols-4 gap-2 border-0 p-0">
			<legend className="sr-only">Avatars</legend>
			{avatars.map((avatar, index) => (
				<Tile
					// biome-ignore lint/suspicious/noArrayIndexKey: a avatar is changed in its place, so its place is its key.
					key={index}
					group={group}
					label={`${avatar.color} ${avatar.shape}`}
					chosen={index === chosen}
					onChoose={() => onChoose(index)}
					size="sm"
				>
					<BotAvatar color={avatar.color} eyes={avatar.eyes} shape={avatar.shape} size={32} />
				</Tile>
			))}
			<button
				type="button"
				onClick={onCustomize}
				aria-label="Color, shape and eyes"
				aria-pressed={customizing}
				className="focus-ring grid size-14 place-items-center rounded-full bg-secondary text-foreground transition-colors hover:bg-foreground/10 hover:text-foreground aria-pressed:bg-primary aria-pressed:text-primary-foreground"
			>
				<SmilePlus aria-hidden size={20} strokeWidth={1.75} />
			</button>
		</fieldset>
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
				<h2 className={cn(HEADER_ROW, "m-0 font-semibold text-sm text-foreground")}>Model</h2>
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
			<RadioGroup
				ref={list}
				aria-label="Model"
				value={value ?? null}
				onValueChange={(modelId) => onChoose(modelId as string)}
				className="min-h-0 flex-1 content-start gap-0 overflow-y-auto px-3 pb-4 max-md:max-h-96"
			>
				{found.length === 0 && (
					<p className="m-0 px-2 py-3 text-xs text-muted-foreground">
						{loading
							? "Loading models…"
							: models.length === 0
								? "No models are turned on yet. Connect one in Settings under Models."
								: noMatchesLabel("models", search)}
					</p>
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
		<section aria-label={label} className="flex flex-col pb-2">
			<SectionLabel headingLevel={3} className="flex items-center gap-2 px-2 pt-2 pb-1.5">
				{mark}
				{label}
			</SectionLabel>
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
	return (
		// biome-ignore lint/a11y/noLabelWithoutControl: the row's RadioGroupItem, at its end, is the control it labels.
		<label className="flex min-h-14 cursor-pointer items-center gap-3 rounded-lg px-2 py-2 transition-colors hover:bg-secondary has-data-checked:bg-secondary">
			<span className="flex min-w-0 flex-1 flex-col gap-1">
				<span className="flex min-w-0 items-center gap-2">
					<span className="truncate font-medium text-sm text-foreground">{modelName(model)}</span>
					{isDefault && (
						<span className="shrink-0 rounded border border-border px-1.5 font-medium text-xs text-muted-foreground leading-4">
							Default
						</span>
					)}
				</span>
				{shown.length > 0 && (
					<span className="flex items-center gap-1.5 text-muted-foreground">
						{shown.map(({ capability, icon: Icon, label }) => (
							<span key={capability} title={label} className="flex">
								<Icon aria-hidden size={13} strokeWidth={1.75} />
								<span className="sr-only">{label}</span>
							</span>
						))}
					</span>
				)}
			</span>
			<RadioGroupItem value={model.modelId} />
		</label>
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

/** Names a avatar, so the bot hops whenever any part of it changes. */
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

/** A square to choose one avatar or part from, a native radio, ringed while it is chosen. */
function Tile({
	group,
	label,
	chosen,
	onChoose,
	size = "md",
	children,
}: {
	group: string;
	label: string;
	chosen: boolean;
	onChoose: () => void;
	size?: "sm" | "md";
	children: ReactNode;
}) {
	return (
		<label
			className={cn(
				size === "sm" ? "size-14" : "size-16",
				"grid shrink-0 cursor-pointer place-items-center rounded-xl transition-colors has-focus-visible:ring-3 has-focus-visible:ring-ring/50",
				// One inset ring rather than a border round a fill, whose two rounded edges leave a seam.
				chosen ? "bg-secondary inset-ring-2 inset-ring-muted-foreground" : "hover:bg-secondary",
			)}
		>
			<input
				type="radio"
				name={group}
				aria-label={label}
				checked={chosen}
				onChange={onChoose}
				className="sr-only"
			/>
			{children}
		</label>
	);
}

/** The height of a right-hand page's title row, the same for the models and a avatar's parts. */
const HEADER_ROW = "flex h-6 shrink-0 items-center";

/** A step past the start: Back, and its title or tabs beside it. */
function StepHeader({ onBack, children }: { onBack?: () => void; children: ReactNode }) {
	return (
		// The same row as the models' title, so a step's tabs sit level with "Model".
		<div className="shrink-0 px-5 pt-5 pb-4">
			<div className={cn(HEADER_ROW, "gap-2")}>
				{onBack && <ResponsiveDialogBack onClick={onBack} />}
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
	const group = useId();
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
				<TileGrid legend="Shape">
					{botShapes.map((one) => (
						<Tile
							key={one}
							group={`${group}-shape`}
							label={one}
							chosen={one === avatar.shape}
							onChoose={() => onChange({ shape: one })}
						>
							<span className="flex" style={{ color: botPalettes[avatar.color].face }}>
								<ShapeGlyph shape={one} />
							</span>
						</Tile>
					))}
				</TileGrid>
			</TabsContent>
			<TabsContent value="eyes" className="flex min-h-0 min-w-0 flex-1 flex-col">
				<TileGrid legend="Eyes">
					{botEyes.map((one) => (
						<Tile
							key={one}
							group={`${group}-eyes`}
							label={one}
							chosen={one === avatar.eyes}
							onChoose={() => onChange({ eyes: one })}
						>
							<span className="flex text-foreground">
								<EyesGlyph eyes={one} />
							</span>
						</Tile>
					))}
				</TileGrid>
			</TabsContent>
			<div className="shrink-0 px-5 pb-5">
				<div className="rounded-2xl border border-border px-4 py-3.5">
					<BotColorPicker value={avatar.color} onChange={(color) => onChange({ color })} />
				</div>
			</div>
		</Tabs>
	);
}

/** The tiles of one part of an avatar, four to a row, scrolling when they don't fit. */
function TileGrid({ legend, children }: { legend: string; children: ReactNode }) {
	return (
		<fieldset className="m-0 grid min-h-0 min-w-0 flex-1 auto-rows-min grid-cols-4 justify-items-center gap-2 overflow-y-auto border-0 px-5 pb-4">
			<legend className="sr-only">{legend}</legend>
			{children}
		</fieldset>
	);
}

/** A model's provider, as its logo, or its initial when it has none. */
function ProviderMark({ model }: { model: OfferedModel }) {
	return model.providerBuiltIn ? (
		<ProviderLogo builtIn={model.providerBuiltIn} className="size-3.5 shrink-0" />
	) : (
		<LetterTile
			name={model.providerName}
			className="size-3.5 rounded border-0 bg-muted font-normal text-xs text-current"
		/>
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
	return {
		start: may.createBots ? () => setCreating(true) : undefined,
		dialog: (
			<ResponsiveDialog open={creating} onOpenChange={setCreating}>
				<NewBotDialog
					onCreated={async (bot) => {
						setCreating(false);
						const chat = await interview.mutateAsync(bot.id).catch(() => null);
						if (chat) await navigate(chatLink({ bot, chatId: chat.id }));
						else await navigate(botLink(bot));
					}}
				/>
			</ResponsiveDialog>
		),
	};
}

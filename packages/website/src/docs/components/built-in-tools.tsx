import type { BuiltInToolKey } from "@sugabots/contracts";
import { builtInToolCatalog } from "@sugabots/contracts";
import { FileTextIcon, GlobeIcon, type LucideIcon, ZapIcon } from "lucide-react";
import { Reveal, RevealItem } from "@/components/reveal";

/** Each tool by its family's icon, as the app's work line shows it. */
const toolIcons: Record<BuiltInToolKey, LucideIcon> = {
	web_fetch: GlobeIcon,
	web_search: GlobeIcon,
	automations: ZapIcon,
	file_list: FileTextIcon,
	file_read: FileTextIcon,
	file_write: FileTextIcon,
	file_edit: FileTextIcon,
};

/** The tools every bot comes with, from the product's own catalog. */
export function BuiltInTools() {
	return (
		<Reveal className="my-8 grid gap-3 sm:grid-cols-2">
			{builtInToolCatalog.map(({ key, name, description }) => {
				const Icon = toolIcons[key];
				return (
					<RevealItem
						key={key}
						className="flex flex-col gap-2 rounded-3xl border border-landing-frame bg-landing-card p-5"
					>
						<span className="flex size-9 items-center justify-center rounded-xl bg-landing-chip text-landing-secondary">
							<Icon className="size-4.5" strokeWidth={1.75} />
						</span>
						<span className="pt-1 text-lg/tight font-semibold">{name}</span>
						<span className="text-sm text-muted-foreground">{description}</span>
						<code className="w-fit text-xs">{key}</code>
					</RevealItem>
				);
			})}
		</Reveal>
	);
}

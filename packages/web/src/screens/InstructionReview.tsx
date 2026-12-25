import type { BotVisibility } from "@sugabots/contracts";
import { Stack } from "@/ui/primitives/layout.tsx";
import { Surface } from "@/ui/primitives/surface.tsx";
import { Text } from "@/ui/primitives/typography.tsx";

/** Review the full text as written. Rendering Markdown could hide links or private details. */
export function InstructionReview({
	visibility,
	description,
	instructions,
}: {
	visibility: BotVisibility;
	description: string | null;
	instructions: string;
}) {
	return (
		<Stack gap={3} className="wrap-anywhere">
			{visibility === "draft" && (
				<Text as="p" weight="medium" size="sm">
					Share the bot without sharing the work you've done with it. Share the work by putting it
					in a project.
				</Text>
			)}
			<Text as="p" size="sm">
				{visibility === "draft"
					? "Everyone in the workspace will be able to use this bot and read the description and instructions below. Check for private details before publishing. Your setup chat, files and connectors stay private."
					: visibility === "personal"
						? "These changes are just for your Personal bot."
						: "Everyone who can use this bot can read these changes. Your chat stays private."}
			</Text>
			{[
				["Description", description || "No description"],
				["Instructions", instructions || "No instructions"],
			].map(([label, value]) => (
				<Stack gap={1} key={label}>
					<Text size="sm" weight="medium">
						{label}
					</Text>
					<Surface variant="muted" padding={3} radius="lg">
						<Text as="p" size="sm" className="whitespace-pre-wrap">
							{value}
						</Text>
					</Surface>
				</Stack>
			))}
		</Stack>
	);
}

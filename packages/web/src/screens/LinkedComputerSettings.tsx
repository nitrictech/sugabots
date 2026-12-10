import type { LinkedComputer } from "@sugabots/contracts/linked-computers";
import { CircleAlertIcon, XIcon } from "lucide-react";
import { useId, useState } from "react";
import { failureMessage } from "@/lib/failure.ts";
import { useForgetLinkedComputer, useLinkedComputers } from "@/lib/linked-computers.ts";
import { formatTimeAfterVerb } from "@/lib/list-time.ts";
import { Alert, AlertDescription, AlertTitle } from "@/ui/alert.tsx";
import {
	AlertDialog,
	AlertDialogAction,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
} from "@/ui/alert-dialog.tsx";
import { Button } from "@/ui/button.tsx";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/ui/card.tsx";
import { Empty, EmptyHeader, EmptyTitle } from "@/ui/empty.tsx";
import {
	Item,
	ItemActions,
	ItemContent,
	ItemDescription,
	ItemGroup,
	ItemTitle,
} from "@/ui/item.tsx";
import { SpacedText } from "@/ui/spaced-text.tsx";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/ui/tooltip.tsx";

/** The computers the member linked with the desktop app, each of which they can remove. */
export function LinkedComputerSettings() {
	const { data: linkedComputers, error } = useLinkedComputers();
	const forget = useForgetLinkedComputer();
	const [removing, setRemoving] = useState<LinkedComputer | null>(null);
	const titleId = useId();
	if (!linkedComputers && !error) return null;

	return (
		<Card role="region" aria-labelledby={titleId}>
			<CardHeader>
				<CardTitle id={titleId}>Your computers</CardTitle>
				<CardDescription>
					Install the Sugabots desktop app and sign in to link a computer.
				</CardDescription>
			</CardHeader>
			<CardContent>
				{error && (
					<Alert variant="destructive">
						<CircleAlertIcon />
						<AlertTitle>Couldn't list your computers</AlertTitle>
						<AlertDescription>{failureMessage(error)}</AlertDescription>
					</Alert>
				)}
				{linkedComputers?.length === 0 && (
					<Empty>
						<EmptyHeader>
							<EmptyTitle>None yet</EmptyTitle>
						</EmptyHeader>
					</Empty>
				)}
				<ItemGroup>
					{linkedComputers?.map((linkedComputer) => (
						<Item key={linkedComputer.id} size="sm" role="listitem">
							<ItemContent>
								<ItemTitle>{linkedComputer.name}</ItemTitle>
								<ItemDescription>
									<SpacedText
										parts={[
											linkStatus(linkedComputer, new Date()),
											platformName(linkedComputer.platform),
										]}
									/>
								</ItemDescription>
							</ItemContent>
							<ItemActions>
								<Tooltip>
									<TooltipTrigger
										render={
											<Button
												variant="ghost"
												size="icon-sm"
												aria-label={`Remove ${linkedComputer.name}`}
												onClick={() => {
													forget.reset();
													setRemoving(linkedComputer);
												}}
											/>
										}
									>
										<XIcon />
									</TooltipTrigger>
									<TooltipContent>Remove</TooltipContent>
								</Tooltip>
							</ItemActions>
						</Item>
					))}
				</ItemGroup>
			</CardContent>
			<AlertDialog
				open={removing !== null}
				onOpenChange={(open) => {
					if (!open && !forget.isPending) setRemoving(null);
				}}
			>
				<AlertDialogContent>
					<AlertDialogHeader>
						<AlertDialogTitle>Remove {removing?.name ?? "this computer"}?</AlertDialogTitle>
						<AlertDialogDescription>
							The desktop app on it stops linking until it's linked again from that app.
						</AlertDialogDescription>
					</AlertDialogHeader>
					{forget.error && (
						<Alert variant="destructive">
							<CircleAlertIcon />
							<AlertTitle>Couldn't remove this computer</AlertTitle>
							<AlertDescription>{failureMessage(forget.error)}</AlertDescription>
						</Alert>
					)}
					<AlertDialogFooter>
						<AlertDialogCancel disabled={forget.isPending}>Cancel</AlertDialogCancel>
						<AlertDialogAction
							variant="destructive"
							disabled={forget.isPending}
							onClick={() => {
								if (!removing) return;
								forget.mutateAsync(removing.id).then(
									() => setRemoving(null),
									() => {},
								);
							}}
						>
							{forget.isPending ? "Removing…" : "Remove"}
						</AlertDialogAction>
					</AlertDialogFooter>
				</AlertDialogContent>
			</AlertDialog>
		</Card>
	);
}

function linkStatus(linkedComputer: LinkedComputer, now: Date): string {
	if (linkedComputer.online) return "Online";
	if (!linkedComputer.lastSeenAt) return "Never linked";
	return `Last seen ${formatTimeAfterVerb(new Date(linkedComputer.lastSeenAt), now)}`;
}

/** The operating system's name, from Node's `process.platform`, as the desktop app reports it. */
function platformName(platform: string): string {
	return PLATFORM_NAMES[platform] ?? platform;
}

const PLATFORM_NAMES: Record<string, string> = {
	darwin: "macOS",
	win32: "Windows",
	linux: "Linux",
};

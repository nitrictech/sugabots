import type { ListedWrittenFile } from "@sugabots/contracts";
import type { BoardDesignSystem } from "@sugabots/contracts/boards";
import { ChevronDown } from "lucide-react";
import { createContext } from "react";
import { failureMessage } from "@/lib/failure.ts";
import { useBoardDesignSystem, useFiles } from "@/lib/files.ts";
import { OwnerLink, type ResourceOwner, resourceProjectId } from "@/lib/resource-owner.tsx";
import { Button, buttonVariants } from "@/ui/button.tsx";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuRadioGroup,
	DropdownMenuRadioItem,
	DropdownMenuTrigger,
} from "@/ui/dropdown-menu.tsx";

export const BoardProject = createContext<ResourceOwner | undefined>(undefined);

export function BoardDesignSystemControl({
	fileId,
	owner,
	pin,
	mayChange,
}: {
	fileId: string;
	owner: ResourceOwner;
	pin: BoardDesignSystem | undefined;
	mayChange: boolean;
}) {
	const files = useFiles(resourceProjectId(owner));
	const change = useBoardDesignSystem(fileId);
	const systems = files.data?.filter(
		(file): file is ListedWrittenFile => file.kind === "design-system",
	);
	const current = systems?.find((file) => file.id === pin?.fileId);
	return (
		<>
			{pin && current && (
				<OwnerLink
					owner={owner}
					to={{ page: "file", fileId: pin.fileId, version: pin.version }}
					className={buttonVariants({ variant: "secondary", size: "sm" })}
				>
					Design system: {current.title} v{pin.version}
				</OwnerLink>
			)}
			{pin && !current && (
				<span className="text-muted-foreground text-xs">
					Design system: {files.isSuccess ? "Unavailable" : "…"} v{pin.version}
				</span>
			)}
			{pin && current && mayChange && current.version > pin.version && (
				<Button
					size="sm"
					variant="outline"
					disabled={change.isPending}
					onClick={() => change.mutate(current.id)}
				>
					Update to latest
				</Button>
			)}
			{mayChange && (
				<DropdownMenu>
					<DropdownMenuTrigger
						aria-label="Choose design system"
						render={<Button size="sm" variant="ghost" disabled={change.isPending} />}
					>
						{!pin && "Design system"}
						<ChevronDown />
					</DropdownMenuTrigger>
					<DropdownMenuContent align="end">
						<DropdownMenuRadioGroup
							value={pin?.fileId ?? ""}
							onValueChange={(id: string) => change.mutate(id || null)}
						>
							<DropdownMenuRadioItem closeOnClick value="">
								None
							</DropdownMenuRadioItem>
							{systems?.map((system) => (
								<DropdownMenuRadioItem closeOnClick key={system.id} value={system.id}>
									{system.title}
								</DropdownMenuRadioItem>
							))}
						</DropdownMenuRadioGroup>
					</DropdownMenuContent>
				</DropdownMenu>
			)}
			{(change.error || files.error) && (
				<span role="alert" className="text-destructive-text text-xs">
					{failureMessage(change.error ?? files.error)}
				</span>
			)}
		</>
	);
}

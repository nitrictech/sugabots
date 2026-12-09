import { type FormEvent, useId, useState } from "react";
import { failureMessage } from "@/lib/failure.ts";
import { useSaving } from "@/lib/saving.ts";
import { Alert } from "@/ui/primitives/alert.tsx";
import { Button } from "@/ui/primitives/button.tsx";
import { Field, FieldLabel } from "@/ui/primitives/field.tsx";
import { Input } from "@/ui/primitives/input.tsx";
import {
	ResponsiveDialogBody,
	ResponsiveDialogContent,
	ResponsiveDialogFooter,
	ResponsiveDialogForm,
	ResponsiveDialogHeader,
} from "@/ui/primitives/responsive-dialog.tsx";

/**
 * Renaming something, under `title`, starting from its `name`. Save is off
 * until the name is changed and not blank. `onSave` is given the name
 * trimmed; while it fails, the dialog stays open and says why.
 */
export function NameDialog({
	title,
	name: savedName,
	maxLength,
	placeholder,
	onSave,
}: {
	title: string;
	name: string;
	maxLength: number;
	/** An example name, such as "e.g. Pricing". */
	placeholder: string;
	onSave: (name: string) => Promise<unknown>;
}) {
	const [name, setName] = useState(savedName);
	const next = name.trim();
	const { pending, failure, save } = useSaving();
	function submit(event: FormEvent) {
		event.preventDefault();
		void save(() => onSave(next));
	}
	const id = useId();
	return (
		<ResponsiveDialogContent width="compact">
			<ResponsiveDialogHeader title={title} />
			<ResponsiveDialogForm onSubmit={submit}>
				<ResponsiveDialogBody>
					<Field>
						<FieldLabel htmlFor={id}>Name</FieldLabel>
						<Input
							id={id}
							value={name}
							onChange={(event) => setName(event.target.value)}
							placeholder={placeholder}
							maxLength={maxLength}
							autoComplete="off"
						/>
					</Field>
					{failure !== undefined && <Alert variant="destructive">{failureMessage(failure)}</Alert>}
				</ResponsiveDialogBody>
				<ResponsiveDialogFooter busy={pending}>
					<Button type="submit" disabled={pending || next === "" || next === savedName}>
						Save
					</Button>
				</ResponsiveDialogFooter>
			</ResponsiveDialogForm>
		</ResponsiveDialogContent>
	);
}

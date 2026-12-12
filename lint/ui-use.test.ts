import { expect, it } from "vitest";
import { changes } from "./check-dependencies.ts";
import { uiViolations } from "./ui-use.ts";

const file = "packages/web/src/screens/Example.tsx";
const button = 'import { Button } from "@/ui/primitives/button.tsx";';

function keys(source: string, path = file) {
	return uiViolations(path, source).map(({ key }) => key);
}

it("allows layout and icon sizing, including through renamed and namespace imports", () => {
	expect(
		keys(`
		import { Button as Action } from "../ui/primitives/button.tsx";
		import * as Dialog from "@/ui/patterns/dialog-form.tsx";
		const props = { className: "flex w-full items-center gap-2" };
		const spread = <Action {...props} />;
		const ok = <Action className="md:-mt-2! [&_svg]:size-4" />;
		const footer = <Dialog.DialogFormFooter className="ml-auto" />;
		const other = <SomeOtherButton className="text-muted-foreground" />;
		`),
	).toEqual([]);
});

it("counts visual tokens on the original component and follows a local wrapper", () => {
	expect(
		keys(`
		import { Button as Action } from "@/ui/primitives/button";
		const Alias = Action;
		const props = { className: "mt-1 md:h-10" };
		const styles = { quiet: "opacity-50", loud: "shadow-sm" } as const;
		function Download({className}) {return <Alias className={className} />;}
		const first = <Alias {...props}/>;
		const second = <Download className={cn(styles.quiet, active && "px-2", {"hover:bg-muted": ready})}/>;
		`),
	).toEqual(["Button", "Button", "Button", "Button"]);
});

it("checks conditional and dynamic classes on patterns and ordinary markup", () => {
	const code = `
		import * as Forms from "@/ui/patterns/dialog-form";
		const body = <Forms.DialogFormBody className={busy ? "mt-2" : "rounded-lg"} />;
		const form = <Forms.DialogForm className={getClasses()} />;
		const label = <span className="text-muted-foreground" />;
		`;
	const expected = ["DialogFormBody", "DialogForm", "<span> classes"];
	expect(keys(code)).toEqual(expected);
	expect(keys(code, "packages/web/src/ui/patterns/account.tsx")).toEqual(expected);
});

it("keeps semantic markup and layout while directing visual classes to the right primitive", () => {
	const code = `
		const attrs = { className: "grid md:gap-4" };
		const page = <main {...attrs}>
			<form className="flex flex-col gap-3.5">
				<h2 className="text-xl">Account</h2>
				<label htmlFor="email" className="text-sm">Email</label>
				<p className={cn("mt-2", quiet && "text-muted-foreground")}>Help</p>
				<div className="grid rounded-lg" />
			</form>
		</main>`;
	const issues = uiViolations(file, code);
	expect(issues.map((issue) => issue.key)).toEqual([
		"<h2> classes",
		"<label> classes",
		"<p> classes",
		"<div> classes",
	]);
	expect(issues[0]?.detail).toContain("Heading with level={2}");
	expect(issues[1]?.detail).toContain("Label");
	expect(issues[2]?.detail).toContain('Text as="p"');
	expect(issues[3]?.detail).toContain("Surface");
	expect(issues.every((issue) => issue.productElement)).toBe(true);
	expect(keys(code, "packages/web/src/ui/primitives/example.tsx")).toEqual([]);
});

it("checks plain elements in the shell and routes, including unknown classes passed through a wrapper", () => {
	const code = `function Title({className}) { return <span className={className} />; }`;
	for (const directory of ["shell", "routes"]) {
		expect(keys(code, `packages/web/src/${directory}/Example.tsx`)).toEqual(["<span> classes"]);
	}
});

it("keeps raw controls, component overrides and pattern violations under their existing limits", () => {
	const code = `${button}const view = <><button/><Button className="bg-muted"/><div className="p-2"/></>;`;
	const product = uiViolations(file, code);
	expect(product.filter((issue) => !issue.productElement).map((issue) => issue.key)).toEqual([
		"<button>",
		"Button",
	]);
	expect(product.filter((issue) => issue.productElement).map((issue) => issue.key)).toEqual([
		"<div> classes",
	]);
	const pattern = uiViolations("packages/web/src/ui/patterns/example.tsx", code);
	expect(pattern.some((issue) => issue.productElement)).toBe(false);
});

it("allows a router Link or an unstyled primitive render target and catches independent anchors", () => {
	expect(
		keys(`${button}
		import { Link } from "@tanstack/react-router";
		import { DialogForm } from "@/ui/patterns/dialog-form";
		const links = <>
			<Link className={buttonVariants()} />
			<Button render={<a href="/" />} />
			<Button render={props => <a {...props} />} />
			<Button render={<a className="mx-1" />} />
			<DialogForm render={<a />} />
			<a href="/" className={buttonVariants()} />
		</>;`),
	).toEqual(["<a>", "<a>", "<a>", "<a> classes"]);
});

it("only primitives draw interactive HTML", () => {
	const code = `const fields = <><button/><input type="file"/><select/><textarea/>
		<span onClick={open}/><div tabIndex={0}/><div role="button"/></>;`;
	expect(keys(code)).toEqual([
		"<button>",
		"<input>",
		"<select>",
		"<textarea>",
		"<span>",
		"<div>",
		"<div>",
	]);
	expect(keys(code, "packages/web/src/ui/primitives/input.tsx")).toEqual([]);
});

it("tracks each imported name even when the same module is imported twice", () => {
	const path = "@base-ui/react";
	const code = `import { Button as B } from "@base-ui/react"; import { Dialog } from "@base-ui/react";`;
	expect(uiViolations(file, code, new Map([[path, path]])).map((v) => v.key)).toEqual([
		"import Button from @base-ui/react",
		"import Dialog from @base-ui/react",
	]);
});

it("rejects moves between components and increases hidden by edits to the ratchet", () => {
	const previous = { [file]: { Button: 2 } };
	const moved = { [file]: { Button: 1, Input: 1 } };
	expect(changes(moved, previous).increases).toMatchObject([
		{ file, key: "Input", allowed: 0, count: 1 },
	]);
	expect(changes(moved, moved, previous).increases).toHaveLength(1);
	expect(changes({}, previous).stale).toHaveLength(1);
	expect(changes(moved, moved)).toEqual({ increases: [], stale: [] });
});

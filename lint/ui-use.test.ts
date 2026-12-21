import { expect, it } from "vitest";
import { changes } from "./check-dependencies.ts";
import { uiViolations } from "./ui-use.ts";

const file = "packages/web/src/screens/Example.tsx";
const button = 'import { Button } from "@/ui/primitives/button.tsx";';

function keys(source: string, path = file) {
	return uiViolations(path, source).map(({ key }) => key);
}

it("keeps one page title outside navigation and list actions out of custom headers", () => {
	expect(
		keys(`
		import { Page, DirectoryPage as List } from "@/shell/Page.tsx";
		import { Breadcrumb } from "@/shell/BotCrumb.tsx";
		import { SettingsPage } from "@/ui/patterns/settings-page.tsx";
		import { Heading } from "@/ui/primitives/typography.tsx";
		import { PageAddButton } from "@/ui/primitives/page-actions.tsx";
		<Page title="Settings"><SettingsPage title="Settings" /></Page>;
		<List title="Files"><Heading level={1}>Files</Heading></List>;
		<Breadcrumb><Heading level={2}>Files</Heading></Breadcrumb>;
		<header><PageAddButton>New file</PageAddButton></header>;
		<header><Heading variant="page" level={1}>Files</Heading><Button>New file</Button></header>;
		<Page title="Settings"><SettingsPage><Heading level={2}>General</Heading></SettingsPage></Page>;
		<header><Breadcrumb current="Files" /><Heading variant="subpage" level={1}>Chat</Heading></header>;
	`),
	).toEqual(["Page", "Page", "Breadcrumb", "PageHeader", "PageHeader"]);
});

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

it("allows a filter field to fill its row but keeps its height in the theme", () => {
	expect(
		keys(`
		import { FilterField } from "@/ui/patterns/filter-field.tsx";
		const field = <FilterField className="w-full md:h-10" />;
		`),
	).toEqual(["FilterField"]);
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

it("allows spacing steps on structural HTML and text wrapping in every layer", () => {
	const code = `
		import { Text } from "@/ui/primitives/typography";
		const container = {className: "p-4 max-md:px-2.5 @sm:py-3"};
		const page = <main className="pt-0 md:px-6">
			<header className="pb-1 max-md:pt-safe-or-3" />
			<form><fieldset className="p-0" /></form>
			<div {...container}><Text className="wrap-anywhere">Long name</Text></div>
			<div className="pt-safe pb-safe-offset-16 tab-bar-clearance" />
			<ul className="ps-3"><li className="pe-2" /></ul>
			<p className="wrap-normal md:wrap-break-word" />
		</main>`;
	expect(keys(code)).toEqual([]);
	expect(keys(code, "packages/web/src/ui/patterns/example.tsx")).toEqual([]);
});

it("keeps padding off controls, text and child selectors, and rejects off-scale spacing", () => {
	expect(
		keys(`${button}
			import { SettingsGroup } from "@/ui/patterns/settings-page";
			const page = <section className="p-13 pl-[3px] px-(--custom) [&_button]:p-2 *:py-2 pt-safe-or-13">
				<Button className="md:px-3"/>
				<SettingsGroup className="p-4" />
				<span className="px-2 pt-safe" />
				<div role="button" className="p-2" />
			</section>`),
	).toEqual([
		...Array(6).fill("<section> classes"),
		"Button",
		"SettingsGroup",
		"<span> classes",
		"<span> classes",
		"<div>",
		"<div> classes",
	]);
});

it("allows programmatic focus and keyboard scrolling without exempting visual classes", () => {
	expect(
		keys(`const view = <>
			<h2 tabIndex={-1}>Details</h2>
			<div tabIndex={-1} />
			<section role="region" aria-label="Models" tabIndex={0} className="overflow-y-auto" />
			<pre aria-label="Request" tabIndex={open ? 0 : undefined} className={cn("min-w-0", open && "md:overflow-x-scroll")} />
			<div role="group" aria-labelledby="name" tabIndex={0} className="overflow-auto bg-card" />
		</>`),
	).toEqual(["<div> classes"]);
});

it("requires a named scroll region that scrolls when it joins the tab order", () => {
	const source = `
		const index = -1;
		function Pane({ index }) {
			return <>
				<div role="region" tabIndex={0} className="overflow-auto" />
				<div aria-label="Logs" tabIndex={open ? 0 : undefined} className={open ? "overflow-hidden" : "overflow-auto"} />
				<div aria-label="Logs" tabIndex={0} className={cn({"overflow-auto": false})} />
				<div aria-label="Logs" tabIndex={0} className="overflow-auto" onContextMenu={openMenu} />
				<div tabIndex={index} />
			</>
		}`;
	expect(keys(source)).toEqual(Array(5).fill("<div>"));
});

it("distinguishes viewport breakpoints from named container queries", () => {
	for (const prefix of ["3xs", "5xl", "sm/menu"]) {
		const region = (query: string) =>
			`const view = <section aria-label="Log" tabIndex={0} className="${query}:overflow-auto"/>`;
		expect(keys(region(prefix))).toEqual(["<section>"]);
		expect(keys(region(`@${prefix}`))).toEqual([]);
	}
});

it("checks render targets regardless of source order and permits only unstyled native links", () => {
	expect(
		keys(`${button}
		const target = <div className="p-4"/>;
		const view = <>
			<Button render={target} />
			<Button render={<div className="p-4" />} />
			<Button render={<button />} />
			<Button render={<div onClick={activate} />} />
			<Button render={<a href="/" />} />
		</>`),
	).toEqual(["<div> classes", "<div> classes", "<button>", "<div>"]);
});

it("checks nested spreads and withholds structural exceptions for unknown props", () => {
	expect(
		keys(`
		const click = {onClick: activate};
		const assembled = {...click};
		const view = <>
			<div tabIndex={-1} {...assembled} className="p-4" />
			<div {...props} className="p-4" />
			<div {...{...{title: "Tools"}}} className="p-4" />
		</>`),
	).toEqual(["<div>", "<div> classes", "<div> classes"]);
});

it("reserves row controls for passive rows and keeps their sizes in the primitive", () => {
	expect(
		keys(`${button}
		import { SettingsRow } from "@/ui/patterns/settings-page";
		import { ListRow, RowIcon as Icon } from "@/ui/primitives/list-row";
		import { DialogChoice as Choice } from "@/ui/primitives/dialog-choices";
		import { Switch } from "@/ui/primitives/switch";
		const view = <>
			<SettingsRow onClick={open} trailing={<Button>Share</Button>} />
			<ListRow render={<a href="/" />}><span><Switch /></span></ListRow>
			<SettingsRow trailing={<Button>Share</Button>} />
			<ListRow><Switch /></ListRow>
			<Icon className="size-12" />
			<ListRow onClick={open} className="h-4">Open</ListRow>
			<Choice className="h-4">Cancel</Choice>
		</>`),
	).toEqual(["SettingsRow", "ListRow", "RowIcon", "ListRow", "DialogChoice"]);
});

it("keeps fake controls and extra tab stops out of scrolling regions", () => {
	expect(
		keys(`const view = <>
			<div tabIndex={0} className="overflow-hidden" />
			<section tabIndex={0} className="[&_div]:overflow-y-auto" />
			<div tabIndex={1} className="overflow-auto" />
			<div tabIndex={index} className="overflow-auto" />
			<div tabIndex={-1} onClick={activate} />
			<div tabIndex={0} onKeyDown={activate} className="overflow-auto" />
			<div tabIndex={0} role="switch" className="overflow-auto" />
			<div tabIndex={0} contentEditable className="overflow-auto" />
			<button tabIndex={-1} />
		</>`),
	).toEqual(["<div>", "<section>", ...Array(6).fill("<div>"), "<button>"]);
});

it("does not count a child's classes as the container's padding or scrolling", () => {
	expect(keys('const view = <div tabIndex={0} childClassName="overflow-auto px-4" />')).toEqual([
		"<div>",
		"<div> classes",
	]);
});

it("keeps raw controls, component overrides and pattern violations under their existing limits", () => {
	const code = `${button}const view = <><button/><Button className="bg-muted"/><div className="border"/></>;`;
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

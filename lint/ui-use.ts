import { posix } from "node:path";
import { type JSXOpeningElement, type Node, parseSync, Visitor } from "oxc-parser";
import { parseUtility, SPACING_STEPS } from "./check-tailwind-values.ts";

const RAW = new Set(["button", "a", "input", "select", "textarea"]);
const STRUCTURAL = new Set(
	"article aside div dl dt dd fieldset figure footer form header li main nav ol section table tbody td tfoot th thead tr ul".split(
		" ",
	),
);
const SIZED = new Set(
	"Button IconButton Input InputGroup InputGroupInput InputGroupTextarea SelectTrigger Toggle Badge Avatar Textarea Switch Checkbox NativeSelect InputGroupButton ToggleGroupItem SidebarMenuButton FilterField MemberAvatar DialogChoice RowIcon ListRow SettingsRow PageBackLink PageAddButton RowMenuTrigger RadioRow".split(
		" ",
	),
);

// Allow layout, including responsive variants, named groups and the app's layout utilities.
// Unknown classes need review too. A new utility mustn't silently opt a control out of its theme.
const LAYOUT =
	/^(?:block|inline(?:-block|-flex|-grid|-table)?|flex|grid|table(?:-.+)?|flow-root|list-item|contents|hidden|sr-only|not-sr-only|visible|invisible|collapse|static|fixed|absolute|relative|sticky|isolate|isolation-auto|container|(?:@container|group|peer)(?:\/.+)?|truncate|text-(?:left|center|right|justify|start|end|ellipsis|clip|wrap|nowrap|balance|pretty)|overlay-back-bar|tab-bar-clearance|scrollbar-gutter-(?:stable|auto)|(?:inset(?:-[xy])?|top|right|bottom|left|start|end|z|basis|order|grow|shrink|flex|grid-cols|grid-rows|grid-flow|col|row|auto-cols|auto-rows|justify|items|self|content|place|gap|space-[xy]|m[xytrblse]?|w|h|size|min-w|min-h|max-w|max-h|aspect|overflow|overscroll|scroll|snap|whitespace|break|pointer-events|float|clear|object|box|columns|align|field-sizing)(?:-.+)?)$/;

function layoutOnly(token: string, component: string) {
	const utility = parseUtility(token)?.replace(/^-/, "");
	if (!utility || /^inset-(?:ring|shadow)/.test(utility)) return false;
	if (/^wrap-(?:anywhere|break-word|normal)$/.test(utility)) return true;
	// A descendant selector can size the icon inside a button.
	if (
		SIZED.has(component) &&
		/^(?:(?:min-|max-)?h|size)-/.test(utility) &&
		!/(?:^|:)(?:\*{1,2}:|\[&(?:_|>))/.test(token)
	)
		return false;
	return LAYOUT.test(utility);
}

// Only a breakpoint or container query can qualify the element's own padding or scrolling.
// A selector like [&_button]:px-4 changes the child control instead.
function responsiveUtility(token: string) {
	const parts = token.split(":");
	const utility = parts.pop();
	return parts.every(
		(part) =>
			/^(?:max-)?(?:sm|md|lg|xl|2xl)$/.test(part) ||
			/^@(?:min-|max-)?(?:[23]?xs|sm|md|lg|[2-7]?xl)(?:\/[\w-]+)?$/.test(part),
	)
		? utility
		: undefined;
}

// tailwindcss-safe-area pads by the device's safe area alone (pt-safe), by at least a spacing step
// (pt-safe-or-3) or by the step beyond it (pt-safe-offset-16).
function structuralPadding(token: string) {
	const amount = /^p[xytrblse]?-(?:safe-(?:or|offset)-)?(.+)$/.exec(
		responsiveUtility(token) ?? "",
	)?.[1];
	return amount === "safe" || (amount !== undefined && SPACING_STEPS.has(amount));
}

function passiveElement(attrs: Map<string, Node | undefined>) {
	if (attrs.has("contentEditable") || attrs.has("...")) return false;
	const role = attrs.get("role");
	if (
		attrs.has("role") &&
		!(role?.type === "Literal" && (role.value === "region" || role.value === "group"))
	)
		return false;
	const action =
		/^on(?:Click|DoubleClick|AuxClick|ContextMenu|Key|(?:Pointer|Mouse)(?:Up|Down)|Touch(?:Start|End))/;
	for (const prop of attrs.keys()) if (action.test(prop)) return false;
	return true;
}

const CLASS_HELPER = /^(?:cn|clsx|cx|twMerge|twJoin|classNames)$/;

// A conditional scroll class must be present on the same branch as tabIndex={0}.
// Only accept conditions we can prove from the two attributes.
function scrolls(value: Node | undefined, when?: string): boolean {
	if (value?.type === "Literal" && typeof value.value === "string")
		return value.value
			.split(/\s+/)
			.some((token) => /^overflow(?:-[xy])?-(?:auto|scroll)$/.test(responsiveUtility(token) ?? ""));
	if (
		value?.type === "CallExpression" &&
		value.callee.type === "Identifier" &&
		CLASS_HELPER.test(value.callee.name)
	)
		return value.arguments.some((arg) => scrolls(arg, when));
	if (
		value?.type === "LogicalExpression" &&
		value.operator === "&&" &&
		value.left.type === "Identifier" &&
		value.left.name === when
	)
		return scrolls(value.right);
	if (
		value?.type === "ConditionalExpression" &&
		value.test.type === "Identifier" &&
		value.test.name === when
	)
		return scrolls(value.consequent);
	return false;
}

function focusOnly(attrs: Map<string, Node | undefined>) {
	const index = attrs.get("tabIndex");
	if (
		index?.type === "UnaryExpression" &&
		index.operator === "-" &&
		index.argument.type === "Literal" &&
		index.argument.value === 1
	)
		return true;
	const name = attrs.get("aria-label") ?? attrs.get("aria-labelledby");
	if (!name || (name.type === "Literal" && !String(name.value ?? "").trim())) return false;
	const classes = attrs.get("className") ?? attrs.get("class");
	if (index?.type === "Literal") return index.value === 0 && scrolls(classes);
	return (
		index?.type === "ConditionalExpression" &&
		index.test.type === "Identifier" &&
		index.consequent.type === "Literal" &&
		index.consequent.value === 0 &&
		index.alternate.type === "Identifier" &&
		index.alternate.name === "undefined" &&
		scrolls(classes, index.test.name)
	);
}

type Component = { name: string; primitive: boolean };
type ClassToken = { node: Node; token?: string; direct: boolean };
export type Violation = { key: string; detail: string; productElement: boolean };

function elementGuidance(tag: string) {
	if (/^h[1-6]$/.test(tag)) return `Use Heading with level={${tag.slice(1)}}. Set size separately.`;
	switch (tag) {
		case "p":
		case "span":
			return `Use Text as="${tag}" for typography.`;
		case "label":
			return "Use Label or FieldLabel and keep its control association.";
		case "button":
			return "Use a Button variant and size.";
		case "a":
			return "Use Link for navigation. Use buttonVariants on Link for a button-like link.";
		case "input":
		case "select":
		case "textarea":
			return "Use the matching form control from ui/primitives.";
		case "div":
			return "Use Surface for backgrounds and borders, Text for type, or Stack and Row for spacing.";
		default:
			return `Keep the <${tag}> semantics. Move appearance to a primitive and pass layout classes only.`;
	}
}

function uiImport(file: string, path: string) {
	if (path.startsWith("@/")) return `packages/web/src/${path.slice(2)}`;
	if (path.startsWith(".")) return posix.join(posix.dirname(file), path);
	return path;
}

function propertyName(key: Node) {
	if (key.type === "Identifier" || key.type === "JSXIdentifier") return key.name;
	if (key.type === "Literal" && typeof key.value === "string") return key.value;
}

/** Each literal class counts separately, including both outcomes of a conditional. */
export function uiViolations(
	file: string,
	source: string,
	forbiddenImports = new Map<string, string>(),
) {
	const { program, module, errors } = parseSync(file, source);
	if (errors.length) throw new Error(`${file}: ${errors[0]?.message}`);
	const violations: Violation[] = [];
	const report = (
		key: string,
		node: { start: number },
		description: string,
		productElement = false,
	) => {
		const line = source.slice(0, node.start).split("\n").length;
		violations.push({ key, detail: `${file}:${line} ${description}`, productElement });
	};
	const components = new Map<string, Component>();
	const unbound = new Map(forbiddenImports);
	for (const { moduleRequest, entries } of module.staticImports) {
		const path = uiImport(file, moduleRequest.value);
		const forbidden = forbiddenImports.get(moduleRequest.value);
		for (const { importName, localName } of entries) {
			const name = importName.name ?? (importName.kind === "NamespaceObject" ? "*" : "default");
			if (forbidden)
				report(
					`import ${name} from ${forbidden}`,
					localName,
					`Disallowed import of ${name} from ${forbidden}`,
				);
			if (
				/^packages\/web\/src\/ui\/(?:patterns|primitives)\//.test(path) ||
				/^packages\/web\/src\/shell\/(?:Page|BotCrumb)(?:\.tsx)?$/.test(path)
			) {
				components.set(localName.value, {
					name: name === "default" ? (posix.basename(path).split(".")[0] ?? name) : name,
					primitive: path.includes("/ui/primitives/"),
				});
			}
		}
		if (entries.length) unbound.delete(moduleRequest.value);
	}
	// Side-effect imports, re-exports and dynamic imports have no local component binding.
	for (const [path, target] of unbound)
		report(
			`import ${target}`,
			{ start: source.indexOf(path) },
			`Disallowed dependency on ${target}`,
		);
	if (file.startsWith("packages/web/src/ui/primitives/")) return violations;

	const constants = new Map<string, Node | null>();
	const functions: string[] = [];
	const elements: { element: JSXOpeningElement; end: number; owner?: string }[] = [];
	new Visitor({
		VariableDeclaration(node) {
			for (const declaration of node.declarations) {
				if (declaration.id.type !== "Identifier") continue;
				const name = declaration.id.name;
				constants.set(
					name,
					node.kind === "const" && !constants.has(name) ? declaration.init : null,
				);
			}
		},
		FunctionDeclaration(node) {
			functions.push(node.id?.name ?? "");
		},
		"FunctionDeclaration:exit"() {
			functions.pop();
		},
		JSXElement({ openingElement, end }) {
			elements.push({ element: openingElement, end, owner: functions.at(-1) });
		},
	}).visit(program);

	function resolve(value: Node | null | undefined, seen = new Set<string>()): Node | undefined {
		if (!value) return;
		switch (value.type) {
			case "Identifier":
				if (seen.has(value.name) || !constants.get(value.name)) return value;
				return resolve(constants.get(value.name), seen.add(value.name));
			case "TSAsExpression":
			case "TSSatisfiesExpression":
			case "ParenthesizedExpression":
			case "JSXExpressionContainer":
				return resolve(value.expression, seen);
			default:
				return value;
		}
	}
	for (const [name, value] of constants) {
		const target = resolve(value);
		if (target?.type === "Identifier") {
			const component = components.get(target.name);
			if (component) components.set(name, component);
		} else if (target?.type === "MemberExpression" && target.object.type === "Identifier") {
			const component = components.get(target.object.name);
			const member = propertyName(target.property);
			if (component && member) components.set(name, { ...component, name: member });
		}
	}

	function componentOf(element: JSXOpeningElement) {
		const tag = element.name;
		if (tag.type === "JSXIdentifier") return components.get(tag.name);
		if (tag.type !== "JSXMemberExpression" || tag.object.type !== "JSXIdentifier") return;
		const parent = components.get(tag.object.name);
		if (!parent) return;
		return {
			...parent,
			name: parent.name === "*" ? tag.property.name : `${parent.name}.${tag.property.name}`,
		};
	}

	function attributesOf(element: JSXOpeningElement) {
		const attrs = new Map<string, Node | undefined>();
		function set(name: string, value: Node | null) {
			// A parameter can shadow a file-level constant. Only trust an explicit tab index.
			const expression = value?.type === "JSXExpressionContainer" ? value.expression : value;
			attrs.set(name, name === "tabIndex" ? (expression ?? undefined) : resolve(value));
		}
		const seen = new Set<Node>();
		function spread(argument: Node) {
			const props = resolve(argument);
			if (props?.type !== "ObjectExpression" || seen.has(props)) {
				attrs.set("...", undefined);
				return;
			}
			seen.add(props);
			for (const prop of props.properties) {
				if (prop.type === "SpreadElement") spread(prop.argument);
				else set(prop.computed ? "..." : (propertyName(prop.key) ?? "..."), prop.value);
			}
			seen.delete(props);
		}
		for (const attr of element.attributes) {
			if (attr.type === "JSXSpreadAttribute") spread(attr.argument);
			else if (attr.name.type === "JSXIdentifier") set(attr.name.name, attr.value);
		}
		return attrs;
	}

	// A file-local wrapper passing className straight through takes the same layout classes.
	const uses = elements.map(({ element, owner, end }) => ({
		element,
		owner,
		end,
		attrs: attributesOf(element),
	}));
	for (const { element, owner, attrs } of uses) {
		const target = componentOf(element);
		const classes = attrs.get("className");
		if (target && owner && classes?.type === "Identifier" && classes.name === "className")
			components.set(owner, { name: target.name, primitive: false });
	}

	const pattern = file.startsWith("packages/web/src/ui/patterns/");
	const product = file.startsWith("packages/web/src/") && !file.startsWith("packages/web/src/ui/");

	function collectClasses(
		value: Node | undefined,
		native: boolean,
		visit: (node: Node, token?: string) => void,
		depth = 0,
	) {
		const node = resolve(value);
		if (!node) return;
		const unresolved = () => visit(node);
		if (depth > 20) return unresolved();
		const check = (part: Node | null | undefined) => {
			if (part) collectClasses(part, native, visit, depth + 1);
		};
		const inspect = (text: string) => {
			for (const token of text.split(/\s+/)) {
				if (token) visit(node, token);
			}
		};
		switch (node.type) {
			case "Literal":
				if (typeof node.value === "string") inspect(node.value);
				break;
			case "Identifier":
				if (node.name !== "undefined" && (node.name !== "className" || (native && product)))
					unresolved();
				break;
			case "TemplateLiteral":
				for (const part of node.quasis) inspect(part.value.cooked ?? part.value.raw);
				node.expressions.forEach(check);
				break;
			case "ConditionalExpression":
				check(node.consequent);
				check(node.alternate);
				break;
			case "LogicalExpression":
				if (node.operator !== "&&") check(node.left);
				check(node.right);
				break;
			case "BinaryExpression":
				if (node.operator === "+") {
					check(node.left);
					check(node.right);
				} else unresolved();
				break;
			case "CallExpression":
				if (node.callee.type === "Identifier" && CLASS_HELPER.test(node.callee.name))
					node.arguments.forEach(check);
				else unresolved();
				break;
			case "ArrowFunctionExpression":
				check(node.body);
				break;
			case "ArrayExpression":
				node.elements.forEach(check);
				break;
			case "SpreadElement":
				check(node.argument);
				break;
			case "ObjectExpression":
				for (const prop of node.properties) {
					if (prop.type === "SpreadElement") check(prop.argument);
					else if (prop.computed) check(prop.key);
					else inspect(propertyName(prop.key) ?? "");
				}
				break;
			case "MemberExpression": {
				const object = resolve(node.object);
				if (object?.type !== "ObjectExpression") return unresolved();
				for (const prop of object.properties) {
					if (
						prop.type === "Property" &&
						(node.computed || propertyName(prop.key) === propertyName(node.property))
					)
						check(prop.value);
				}
				break;
			}
			default:
				unresolved();
		}
	}

	const renderTargets = new Set<JSXOpeningElement>();
	for (const { element, attrs } of uses) {
		const component = componentOf(element);
		const render = attrs.get("render");
		const target = render?.type === "ArrowFunctionExpression" ? render.body : render;
		if (target?.type !== "JSXElement") continue;
		if (component?.primitive) renderTargets.add(target.openingElement);
		if (
			component &&
			["PageBackLink", "PageAddButton", "ListRow", "SettingsRow"].includes(component.name) &&
			(target.children.length || attributesOf(target.openingElement).has("children"))
		) {
			report(
				component.name,
				target,
				"Supply an empty render target. The row or link owns its content.",
			);
		}
	}

	// JSX elements are visited in source order, including controls passed as props.
	let pageEnd = 0;
	let breadcrumbEnd = 0;
	let headerEnd = 0;
	let activeRow: { name: string; end: number; target?: JSXOpeningElement } | undefined;
	for (const { element, attrs, end } of uses) {
		const component = componentOf(element);
		const tag = element.name.type === "JSXIdentifier" ? element.name.name : "";
		const native = /^[a-z]/.test(tag);
		const kind = component?.name;
		const level = attrs.get("level");
		const variant = attrs.get("variant");
		const heading = kind === "Heading" || /^h[1-6]$/.test(tag);
		const h1 =
			tag === "h1" || (kind === "Heading" && level?.type === "Literal" && level.value === 1);
		const page =
			kind === "Page" ||
			kind === "DirectoryPage" ||
			(kind === "SettingsPage" && attrs.has("title"));
		if (element.start < breadcrumbEnd && heading)
			report(
				"Breadcrumb",
				element,
				"Keep headings out of Breadcrumb. Use current for the page name.",
			);
		else if (element.start < pageEnd && (h1 || page))
			report("Page", element, "The page already supplies an h1. Omit the inner page title.");
		if (
			element.start < headerEnd &&
			(kind === "PageAddButton" || (h1 && variant?.type === "Literal" && variant.value === "page"))
		)
			report("PageHeader", element, "Use DirectoryPage for a list title and its add action.");
		if (page) pageEnd = Math.max(pageEnd, end);
		if (kind === "Breadcrumb") breadcrumbEnd = Math.max(breadcrumbEnd, end);
		if (tag === "header" || kind === "PageHeader") headerEnd = Math.max(headerEnd, end);
		if (activeRow && element.start >= activeRow.end) activeRow = undefined;
		if (
			activeRow &&
			element !== activeRow.target &&
			(RAW.has(tag) ||
				attrs.has("onClick") ||
				/^(?:Button|IconButton|Switch|Checkbox|Input|SelectTrigger|DropdownMenuTrigger)$/.test(
					component?.name ?? "",
				))
		) {
			report(
				activeRow.name,
				element,
				"Keep the row passive when it contains an independent control.",
			);
		}
		if (
			component &&
			(component.name === "ListRow" || component.name === "SettingsRow") &&
			(attrs.has("onClick") || attrs.has("render") || attrs.has("aria-pressed"))
		) {
			const render = attrs.get("render");
			activeRow = {
				name: component.name,
				end,
				target: render?.type === "JSXElement" ? render.openingElement : undefined,
			};
		}
		if (!component && !pattern && !native) continue;
		const classes: ClassToken[] = [];
		for (const [prop, value] of attrs) {
			const direct = prop === "class" || prop === "className";
			if (!direct && !/.+ClassName$/.test(prop)) continue;
			collectClasses(value, native, (node, token) => {
				classes.push({ node, token, direct });
			});
		}
		const passive = native && !renderTargets.has(element) && passiveElement(attrs);
		const structural = passive && STRUCTURAL.has(tag);
		const role = attrs.get("role");
		// Moving focus to a heading or letting a keyboard scroll a region doesn't make it a control.
		const focusTarget =
			attrs.has("tabIndex") &&
			passive &&
			(structural || /^(?:pre|h[1-6])$/.test(tag)) &&
			focusOnly(attrs);
		const interactive =
			RAW.has(tag) ||
			attrs.has("onClick") ||
			(attrs.has("tabIndex") && !focusTarget) ||
			(role?.type === "Literal" && role.value === "button");
		const styled = attrs.has("className") || attrs.has("class") || attrs.has("style");
		if (native && interactive && (tag !== "a" || !renderTargets.has(element) || styled)) {
			report(
				`<${tag}>`,
				element,
				`Raw <${tag}> outside primitives. Use a primitive for controls or an unstyled anchor as its render target.`,
			);
		}
		if (!component && !pattern && !(product && native)) continue;
		const name = component?.name ?? tag;
		for (const { node, token, direct } of classes) {
			if (
				token &&
				(layoutOnly(token, name) ||
					(direct && structural && !interactive && structuralPadding(token)))
			)
				continue;
			const problem = token ? `"${token}"` : "Can't verify layout classes";
			report(
				native ? `<${name}> classes` : name,
				node,
				`${problem} on <${name}>. ${native ? elementGuidance(name) : "Use a variant or size, or put spacing on the parent."}`,
				native && product,
			);
		}
	}
	return violations;
}

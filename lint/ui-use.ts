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
	"Button IconButton Input InputGroup InputGroupInput InputGroupTextarea SelectTrigger Toggle Badge Avatar Textarea Switch Checkbox NativeSelect InputGroupButton ToggleGroupItem SidebarMenuButton SearchField MemberAvatar".split(
		" ",
	),
);

// Allow layout, including responsive variants, named groups and the app's layout utilities.
// Unknown classes need review too. A new utility mustn't silently opt a control out of its theme.
const LAYOUT =
	/^(?:block|inline(?:-block|-flex|-grid|-table)?|flex|grid|table(?:-.+)?|flow-root|list-item|contents|hidden|sr-only|not-sr-only|visible|invisible|collapse|static|fixed|absolute|relative|sticky|isolate|isolation-auto|container|(?:@container|group|peer)(?:\/.+)?|truncate|text-(?:left|center|right|justify|start|end|ellipsis|clip|wrap|nowrap|balance|pretty)|overlay-back-bar|scrollbar-gutter-(?:stable|auto)|(?:inset(?:-[xy])?|top|right|bottom|left|start|end|z|basis|order|grow|shrink|flex|grid-cols|grid-rows|grid-flow|col|row|auto-cols|auto-rows|justify|items|self|content|place|gap|space-[xy]|m[xytrblse]?|w|h|size|min-w|min-h|max-w|max-h|aspect|overflow|overscroll|scroll|snap|whitespace|break|pointer-events|float|clear|object|box|columns|align|field-sizing)(?:-.+)?)$/;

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
	return parts.every((part) =>
		/^@?(?:min-|max-)?(?:[23]?xs|sm|md|lg|[2-7]?xl)(?:\/[\w-]+)?$/.test(part),
	)
		? utility
		: undefined;
}

function structuralPadding(token: string) {
	const step = /^p[xytrblse]?-(.+)$/.exec(responsiveUtility(token) ?? "")?.[1];
	return step !== undefined && SPACING_STEPS.has(step);
}

function passiveElement(attrs: Map<string, Node | undefined>) {
	if (attrs.has("contentEditable")) return false;
	const role = attrs.get("role");
	if (
		attrs.has("role") &&
		!(role?.type === "Literal" && (role.value === "region" || role.value === "group"))
	)
		return false;
	const action =
		/^on(?:Click|DoubleClick|AuxClick|Key|(?:Pointer|Mouse)(?:Up|Down)|Touch(?:Start|End))/;
	for (const prop of attrs.keys()) if (action.test(prop)) return false;
	return true;
}

function scrolls({ token, direct }: ClassToken) {
	return (
		direct && token && /^overflow(?:-[xy])?-(?:auto|scroll)$/.test(responsiveUtility(token) ?? "")
	);
}

function focusOnly(index: Node | undefined, scrolls: boolean): boolean {
	if (index?.type === "ConditionalExpression")
		return focusOnly(index.consequent, scrolls) && focusOnly(index.alternate, scrolls);
	if (index?.type === "Identifier") return index.name === "undefined";
	if (index?.type === "Literal") return scrolls && index.value === 0;
	return (
		index?.type === "UnaryExpression" &&
		index.operator === "-" &&
		index.argument.type === "Literal" &&
		index.argument.value === 1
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
			if (/^packages\/web\/src\/ui\/(?:patterns|primitives)\//.test(path)) {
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
	const elements: { element: JSXOpeningElement; owner?: string }[] = [];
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
		JSXOpeningElement(element) {
			elements.push({ element, owner: functions.at(-1) });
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
		for (const attr of element.attributes) {
			if (attr.type === "JSXAttribute") {
				if (attr.name.type === "JSXIdentifier") attrs.set(attr.name.name, resolve(attr.value));
				continue;
			}
			const props = resolve(attr.argument);
			if (props?.type !== "ObjectExpression") continue;
			for (const prop of props.properties) {
				if (prop.type === "SpreadElement") continue;
				const name = propertyName(prop.key);
				if (name) attrs.set(name, resolve(prop.value));
			}
		}
		return attrs;
	}

	// A file-local wrapper passing className straight through takes the same layout classes.
	const uses = elements.map(({ element, owner }) => ({
		element,
		owner,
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
				if (
					node.callee.type === "Identifier" &&
					/^(?:cn|clsx|cx|twMerge|twJoin|classNames)$/.test(node.callee.name)
				)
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
		if (component?.primitive) {
			const render = attrs.get("render");
			const target = render?.type === "ArrowFunctionExpression" ? render.body : render;
			if (target?.type === "JSXElement") renderTargets.add(target.openingElement);
		}
		const tag = element.name.type === "JSXIdentifier" ? element.name.name : "";
		const native = /^[a-z]/.test(tag);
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
			focusOnly(attrs.get("tabIndex"), classes.some(scrolls));
		const interactive =
			RAW.has(tag) ||
			attrs.has("onClick") ||
			(attrs.has("tabIndex") && !focusTarget) ||
			(role?.type === "Literal" && role.value === "button");
		const styled = attrs.has("className") || attrs.has("class") || attrs.has("style");
		if (native && interactive && (!renderTargets.has(element) || styled)) {
			report(
				`<${tag}>`,
				element,
				`Raw <${tag}> outside primitives. Use a primitive or its unstyled render target.`,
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

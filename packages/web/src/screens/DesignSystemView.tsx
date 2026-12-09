import { designSystemFromText } from "@sugabots/contracts/design-system";
import type { ReactNode } from "react";
import type { PageAt } from "@/lib/files.ts";
import { DocumentMarkdown } from "./MessageMarkdown.tsx";

function TokenGroup({
	title,
	tokens,
	sample,
}: {
	title: string;
	tokens: Readonly<Record<string, string>>;
	sample: (value: string) => ReactNode;
}) {
	const entries = Object.entries(tokens);
	if (!entries.length) return null;
	return (
		<section>
			<h2 className="mb-3 font-semibold text-lg">{title}</h2>
			<dl className="flex flex-wrap gap-3">
				{entries.map(([name, value]) => (
					<div
						key={name}
						className="flex min-w-40 flex-1 flex-col rounded-lg border border-border bg-panel p-3"
					>
						<dt className="text-sm font-medium wrap-anywhere">{name}</dt>
						<dd className="contents">
							<div aria-hidden className="order-first mb-2 overflow-hidden">
								{sample(value)}
							</div>
							<code className="text-xs text-muted-foreground wrap-anywhere">{value}</code>
						</dd>
					</div>
				))}
			</dl>
		</section>
	);
}

export function DesignSystemView({ content, at }: { content: string; at: PageAt }) {
	const { guidelines, tokens } = designSystemFromText(content);
	return (
		<article className="min-h-0 flex-1 overflow-y-auto rounded-xl border border-border bg-list text-foreground">
			<div className="mx-auto max-w-4xl space-y-8 p-4 md:p-8">
				<TokenGroup
					title="Colors"
					tokens={tokens.colors}
					sample={(backgroundColor) => (
						<div className="h-14 rounded border border-border" style={{ backgroundColor }} />
					)}
				/>
				<TokenGroup
					title="Font families"
					tokens={tokens.fonts}
					sample={(fontFamily) => (
						<span className="text-3xl" style={{ fontFamily }}>
							Aa Bb Cc
						</span>
					)}
				/>
				{tokens.fontSizes && (
					<TokenGroup
						title="Font sizes"
						tokens={tokens.fontSizes}
						sample={(size) => <span style={{ fontSize: `min(${size}, 4rem)` }}>Aa</span>}
					/>
				)}
				<TokenGroup
					title="Spacing"
					tokens={tokens.spacing}
					sample={(width) => <div className="h-2 max-w-full bg-primary" style={{ width }} />}
				/>
				<TokenGroup
					title="Corner radii"
					tokens={tokens.radii}
					sample={(borderRadius) => (
						<div
							className="h-10 w-16 border border-border-strong bg-chip"
							style={{ borderRadius }}
						/>
					)}
				/>
				<section>
					<h2 className="mb-3 font-semibold text-lg">Guidelines</h2>
					<DocumentMarkdown text={guidelines} file={at} />
				</section>
			</div>
		</article>
	);
}

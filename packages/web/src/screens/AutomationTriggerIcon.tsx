import { Clock, GitBranch, type IconProps, Refresh, Webhook } from "@nitric/suga-icons";
import type { RunTriggerKind } from "@sugabots/contracts";

/**
 * What started an automation's run, as a mark: a clock for a routine, a hook
 * for its webhook, a branch for its GitHub trigger.
 */
export function AutomationTriggerIcon({ kind, ...props }: { kind: RunTriggerKind } & IconProps) {
	if (kind === "routine") return <Clock {...props} />;
	if (kind === "webhook") return <Webhook {...props} />;
	if (kind === "github") return <GitBranch {...props} />;
	return <Refresh {...props} />;
}

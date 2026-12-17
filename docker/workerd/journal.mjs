// Sent to Node inside the disposable test container by turn.test.ts. Inspect
// the pinned adapter's persisted state without waking the Durable Object.
import { globSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

const executionId = process.argv[1];
for (const file of globSync("/data/workerd/sugabots-turn/*.sqlite")) {
	if (file.endsWith("/metadata.sqlite")) continue;
	const journal = new DatabaseSync(file, { readOnly: true });
	try {
		const row = journal
			.prepare("select result, resume_pending from workflow_execution where execution_id = ?")
			.get(executionId);
		if (!row) continue;
		const approvals = journal
			.prepare("select name from workflow_deferreds where name like 'approval/%' order by name")
			.all()
			.map(({ name }) => name);
		const result = row.result && JSON.parse(row.result);
		console.log(
			JSON.stringify({
				result: result?._tag ?? null,
				outcome: result?.exit?._tag,
				pending: Boolean(row.resume_pending),
				approvals,
			}),
		);
		break;
	} finally {
		journal.close();
	}
}

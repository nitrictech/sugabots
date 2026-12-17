# A bot turn on standalone workerd

This opt-in Linux x86-64 image runs a slice of the Sugabots Effect HTTP API,
the shared bot turn and its services against PostgreSQL. The app image includes standalone workerd
1.20261214.1 and Effect 4.2.1's experimental `CloudflareWorkflowEngine`.
Each execution has its own SQLite Durable Object. There is no Cloudflare
account, remote deployment, additional workflow service or model key to set up.

Use a **new database and a new disk** for this experiment. Existing installs
keep the regular Node image, PostgreSQL workflow engine and migrations.

## Verify from the repository root

Use Node 26, Bun, Bash and a local Docker daemon with Compose v2. The build
may download images and dependencies. Allow several minutes for real alarm
and lease deadlines.

```sh
bun install --frozen-lockfile
bash docker/workerd/verify.sh
```

The script uses a unique Compose project, random keys, loopback ports,
PostgreSQL 18 and disposable volumes. It builds the image, seeds private
projects and signed-in members through the repository's test helpers, and
runs [the integration tests](turn.test.ts). It removes the project and its
volumes on exit. The tests deliberately kill their own app container and
install fault triggers in their own database.

- Two authorized members follow a chat through the SDK. An outsider gets
  404. Both members reconnect with `Last-Event-ID`, replay a missed decision
  and receive reply text and completion. A member removed during a stream
  loses access and cannot reconnect.
- The bot asks to start two chats. One decision commits before the app dies.
  On recovery, PostgreSQL rejects the acknowledgment after SQLite accepts
  the decision. The app dies again. With clients offline, the alarm reclaims
  the signal after its 60-second lease. The journal still holds one decision
  and the turn still waits.
- A deferred PostgreSQL trigger then rejects the last approval at commit.
  The test checks the calls, signal table, events, chats and SQLite journal.
  A subsequent successful approval starts exactly one chat, and its recipient
  answers. A conflicting decision gets 409.
- The tests interrupt a waiting turn and a streaming model request, and
  steer a turn while two successive signal claims fail. An approved turn
  queues behind another member's turn and resumes on the durable lane grant.
- Killing the app during the commit of a new message leaves a starting lane.
  The existing 30-second reconciliation rule starts the turn. Killing the app
  during a model request exercises the adapter's one-minute guard alarm.
  After recovery two decisions can arrive concurrently.

The isolated npm dependencies are installed inside Docker. For local type
checking of the Worker as well, run the following after the root install.

```sh
(cd docker/workerd && npm ci --ignore-scripts --no-audit --no-fund)
node_modules/.bin/tsc --noEmit -p docker/workerd
```

## Run separately and return to Node

For a manual health check, start this overlay in its own shell from the
repository root. Keep the same keys for as long as you keep these volumes.
The manual install starts empty. The verifier above supplies the members,
bots, provider and sessions for a turn.

```bash
export POSTGRES_PASSWORD="$(node -p 'crypto.randomUUID()')"
export BETTER_AUTH_SECRET="$(node -p 'crypto.randomUUID()')"
export SECRETS_ENCRYPTION_KEY="$(node -p 'crypto.randomBytes(32).toString("base64")')"
export POSTGRES_PORT=0 WORKERD_PORT=3010
proof_compose() {
  docker compose --env-file /dev/null -p sugabots-workerd \
    -f compose.yml -f docker/workerd/compose.yml "$@"
}
proof_compose up -d --build workerd
curl --retry 15 --retry-connrefused --retry-delay 1 -f http://127.0.0.1:3010/api/health
proof_compose down
```

To use the single app image with a separate, empty PostgreSQL 18 database,
build it with `docker build -f docker/workerd/Dockerfile -t sugabots-workerd:local .`.
Set `DATABASE_URL` to an IPv4-reachable address from inside the container,
pass the two keys above, and mount an empty named volume at `/data/workerd`.

```sh
docker run --rm -p 127.0.0.1:3010:3000 \
  -e DATABASE_URL -e BETTER_AUTH_SECRET -e SECRETS_ENCRYPTION_KEY \
  -v sugabots-proof-journal:/data/workerd sugabots-workerd:local
```

Startup pairs the disk and database through `workerd_store` before applying
the normal Node migrations. It refuses a populated Node database or a missing
or mismatched disk. Keep the journal, database and keys together. Never run
both engines on the same data. There is no transfer of in-flight executions
between engines or recovery from losing one store.

For rollback, stop the proof and use the normal Node installation with its
original database and settings. No normal install files or schema changes
need undoing. To discard only the overlay's disposable data, run
`proof_compose down --volumes --rmi local` in the same shell. The standalone
example uses its own named volume and external database.

## Boundaries

[The Worker](worker.ts) mounts the server's `apiLayer` with its existing
authentication, permissions, chat services, model request accounting,
operations and PostgreSQL event relay. The allowlist covers health, identity,
chat messages and events, decisions, interrupts and project member removal.
Only the model HTTP client in [the provider](provider.ts) gives canned
OpenAI-format streams. The Worker network allowlist is limited to the
database hosts. The normal web app, sign-up, scheduler, real provider
transport, computers and member-written code are outside this proof.

[Signal delivery](signals.ts) inserts a row into [a separate outbox](signals.sql)
in the same transaction as the decision, withdrawal, interrupt or lane grant.
The key is the execution ID and deferred name. Only committed rows are visible
to the delivery alarm. The alarm also repairs lane starts. It claims four
rows at a time, releases the database transaction before RPC and deletes
each row after acknowledgment. Failed sends back off up to five minutes.
The adapter keeps the first completion for each deferred. A new signal kind
needs a codec here. Unsupported sends fail the transaction. A malformed
stored row needs investigation and stays available for retry.

This is a single-process experiment. Each request or workflow wake builds
services with fresh database sockets. Live streams keep theirs open. The
one-second delivery alarm polls even when idle. Connection counts, hosted
limits, costs, upgrades, backups, file editing and scale need separate work.
The journal inspection in [journal.mjs](journal.mjs) depends on the pinned
adapter's storage format and runs only in the verifier.

Delivery is at least once. A crash during an external operation can repeat it.
In the streaming crash test, the first model request stays `started` with
unknown usage and the replay records a separate completed request. Sugabots
counts the cut-off request after ten minutes. Real providers could charge for
both requests. The proof establishes no general guarantee for external writes.

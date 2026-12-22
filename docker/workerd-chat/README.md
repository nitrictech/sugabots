# Earlier storage comparison on standalone workerd

This isolated experiment predates the [full port](../../cloudflare/README.md).
For the current app, use the [root Dockerfile](../../Dockerfile) and
[production integration test](../../scripts/test-workerd.mjs). The experiment
compares workspace and chat ownership. The full app keeps each workspace's
chats together and uses a separate directory for accounts and sessions.
Changes between them travel through durable queues.

A disposable HTTP proof with one Docker image, one volume and no PostgreSQL, Cloudflare account or external service. The [architecture decision](ARCHITECTURE.md) explains the hosted design, self-hosted adapters, limits and what could actually be deleted. Nothing in the main server loads this experiment.

**Result.** Both layouts recovered real turns on standalone workerd. Keeping all chats in one workspace database made an approved brief atomic and searchable across chats. Splitting by chat isolated work, but introduced a recovery protocol for that same brief. Start with the workspace layout.

## Run the checks

Tested on Linux x86-64 with Docker, Node 26 and Bun 1.4.5. The [Dockerfile](Dockerfile) copies the native Linux x86-64 binary from a host install. Build on that platform. Run from the repository root with a local Docker daemon able to mount this checkout.

```sh
bun install --frozen-lockfile
cd docker/workerd-chat
bun install --frozen-lockfile --ignore-scripts --linker hoisted
bun run test
```

The [test script](verify.mjs) builds a uniquely labeled image, creates disposable directories under the checkout's `.temp`, uses random loopback ports and credentials, kills and replaces its own containers and cleans up its image and volumes. It also runs [five existing suites](vitest.config.mjs) for permissions, turn and tool call lifecycles, event contracts and the SDK without the backend project's database setup. No existing data, server settings, migrations or provider keys are used. Fetching dependencies and the Debian base image can require network access at build time.

For static checks from the repository root run `node_modules/.bin/tsc --noEmit -p docker/workerd-chat` and `node_modules/.bin/biome ci docker/workerd-chat`. The [bundle build](build.mjs) rejects inputs from PG, SQL-PG and Drizzle packages. Only the compiled module, [configuration](config.capnp) and workerd binary go into the base image. The container runs as UID 65532 with a read-only root in these examples. The test runner overrides the UID to write its bind mounts.

## Try a turn manually

Stay in this directory after installing dependencies. The following uses the default workspace layout, a new named volume and a random host port. Keep it on loopback. The API includes debug state and fixture sign-in. The example requires `curl`, `jq` and `openssl`.

```sh
bun run build
docker build -t sugabots-workerd-proof .
export OWNER_KEY=$(openssl rand -hex 32)
export MEMBER_KEY=$(openssl rand -hex 32)
export OUTSIDER_KEY=$(openssl rand -hex 32)
volume=$(docker volume create)
start_proof_server() {
  container=$(docker run -d --read-only -p 127.0.0.1::8080 \
    -v "$volume:/data" -e OWNER_KEY -e MEMBER_KEY -e OUTSIDER_KEY \
    sugabots-workerd-proof)
  base="http://$(docker port "$container" 8080/tcp)"
  root=$(curl -fsS --retry 5 --retry-all-errors "$base/health" | jq -er .root)
  chat="$base/api/chats/$root"
}
start_proof_server
token=$(curl -fsS -X POST -H "Authorization: Bearer $OWNER_KEY" "$base/api/session" | jq -er .token)
auth="Authorization: Bearer $token"
key=$(node -p 'crypto.randomUUID()')
curl -fsS -H "$auth" --json "{\"message\":\"brief audit invoices\",\"retryKey\":\"$key\"}" "$chat/messages"
curl -fsS -H "$auth" "$chat" | jq '.turns[0]'
```

Wait for `state.status` to become `waiting`. Recreate the container with the same keys and volume. Read the saved call, approve it and replay the chat. The stream stays open until interrupted.

```sh
docker stop "$container"
docker rm "$container"
start_proof_server
decision=$(curl -fsS -H "$auth" "$chat" | jq -ce '.turns[0].call | {toolCallId:.id,approvalId,decision:"allow_once"}')
curl -fsS -H "$auth" --json "$decision" "$chat/approvals"
curl -NsS -H "$auth" -H 'Last-Event-ID: 0' "$chat/events"
```

When finished, stop and remove this test container with `docker stop "$container"` and `docker rm "$container"`. Keep the named volume to resume, or remove only that disposable volume with `docker volume rm "$volume"`. To try one object per chat, use a **different empty volume** and add `-e PROOF_SPLIT_CHATS=1` to `docker run`. The server refuses a layout change on the same volume. There is no upgrade path for experimental data.

## What runs

- [Worker and workspace](worker.ts) use the actual workerd 1.20261216.1 binary, compatibility date 2026-12-16, `nodejs_als`, SQLite Durable Objects and a disk service at `/data`. No Node process, Wrangler, Miniflare or experimental flag runs in the image. The configured network service allows no destinations.
- Each supplied 32-byte hex secret signs in a fixed member. Sam owns the workspace and is a Project Manager. Lee is a Project Contributor. Kim belongs to the workspace and has no project role. The server mints random one-hour bearer sessions and stores token digests in SQLite. [Project permissions](../../packages/core/src/authorization/permissions.ts) use the actual grant functions. The proof implements the ordinary chat rule where the asker with reach decides. The asker or a member able to update the project can interrupt.
- [Chat storage](chat.ts) persists the member or bot message, bot reply, [turn and call transitions](turn.ts), execution number, due time, approval, event sequence, FTS5 entries and attempt ledger. An alarm resumes due work. The workspace can claim up to two immediately ready steps during admission and start them after commit. An abort controller per active model request handles prompt interruption. Ownership is checked again before recording results.
- [Model step](model.ts) runs Effect and the AI SDK's OpenAI-compatible adapter. Only the provider transport is scripted. It reads the actual request, including tool definitions, and returns a model response. `brief TEXT` requests [`start_chat`](../../packages/contracts/src/operations/chats.ts). The server decodes the arguments, parks the turn and, on approval, starts a real second chat and its bot. A further model step consumes the persisted tool result or denial. `slow TEXT` delays the provider by three seconds, or 6.5 seconds for `slow extended`. Other input receives an echo.
- The [existing SDK](../../packages/sdk/src/events.ts) receives live chat events. The verifier also decodes SSE frames using the [shared contracts](../../packages/contracts/src/events.ts). A client with no cursor receives `ready` at the current position. An older cursor replays subsequent pages. A future cursor receives `reset`. Workspace checks the session and grant after reading each page and before enqueueing bytes.

This is a new, small turn driver using the actual [turn](../../packages/core/src/chats/turns/lifecycle.ts) and [tool call](../../packages/core/src/chats/turns/tool-calls/lifecycle.ts) state machines. The earlier workerd experiment ran the full Effect bot loop with PostgreSQL. This one deliberately leaves out the [production step layer](../../packages/bot-loop/src/steps.ts), its workflow engine, prompt builder, full exposure manifest, production authentication flow, other approval rules, production HTTP router and UI. No actual provider generated text or incurred charges.

## HTTP surface

Except for `GET /health`, send `Authorization: Bearer <value>`. Only sign-in takes a fixture secret. Every other operation takes a session token. Replace `<chat>` with `/api/chats/<id>`.

| Request | Effect |
| --- | --- |
| `POST /api/session`, `DELETE /api/session` | Sign in, or revoke this session |
| `DELETE /api/project/members/<memberId>` | Remove Lee from the project using the owner's session |
| `GET <chat>` | Debug view of the last 50 turns and 100 request attempts |
| `POST <chat>/messages` | Send `message` with UUID `retryKey`. Identical retries return the original message. Conflicting reuse returns 409 |
| `GET <chat>/events` | Live SSE with optional `Last-Event-ID` |
| `GET <chat>/search?q=TEXT`, `GET /api/project/search?q=TEXT` | Up to 20 FTS5 phrase matches. Cross-chat search runs in the workspace layout |
| `POST <chat>/approvals` | Decide by `toolCallId`, `approvalId` and `allow_once` or `deny` in `decision` |
| `POST <chat>/turns/<id>/interrupt` | Record a durable interruption and abort an active model request |

## Failure tests and boundaries

The test runner injects faults with `PROOF_FAULT` on disposable containers. Omit it in manual runs. The process deaths are real Docker kills. Recovery checks that say “without clients” watch container logs before the first HTTP request.

| Experiment | Observed behavior |
| --- | --- |
| 12 simultaneous identical sends and 8 racing approval submissions, both layouts | One message and turn, one accepted decision. Retrying changed content, using the wrong chat or using a stale approval ID failed |
| `rollback-decision` throws after SQL and the alarm API call | The turn remained waiting after restart. In Workspace the destination, its first message, search entry and tool result also rolled back. The test checks visible state and replay, without inspecting the internal alarm transaction |
| Workspace approval without the fault | A single transaction created the second chat. No delivery RPC was needed. Both chats replied. Project FTS5 found four messages and each chat found only its own two |
| Split chats, `after-child` holds the parent after the child committed | Killing the process before the parent saved the response forced a duplicate delivery. On restart the child recognized the same call, asker and brief. One child, one child turn, one parent completion. Six missed events replayed in order |
| `reject-child` throws on internal RPC | Three failed deliveries exhausted the budget. The call and turn failed and the asker could send again. An unavailable acknowledgment alone leaves the real side effect uncertain |
| Denial, duplicate interrupt, interruption while waiting, during model I/O and during an accepted delivery | Denial produced a model reply without a new chat. Cancellation closed pending approval, aborted transport or let the accepted write settle without a further parent model request. A dispatch interrupt survived restart |
| `expire` reduces the seven-day approval lifetime to one second | The alarm expired the approval and the old decision was refused |
| Three overlapping turns and a 6.5-second model request | All finished. The request that outlasted the five-second wake recorded one finished attempt |
| Process death during a model request | Both layouts resumed without clients. The split chat recorded an unknown prior attempt and a new finished attempt. The provider could charge for both |
| Logout and project removal with an open stream | The streams closed. Signed-out requests returned 401. Removed members received 404, including for search and pending decisions. A previously approved brief whose delivery failed before workspace admission was refused after revocation and restart |
| Cold copy after stopping the split server | Restored member and session revocations, chats and a waiting approval on a different directory. Decided it and finished a new turn |
| Copy of an interrupted workspace deliberately missing the namespace `metadata.sqlite` files | The complete copy recovered autonomously. The incomplete copy remained overdue through 4.5 seconds of observation, then recovered after a read opened Workspace. Back up the entire volume |

The ordinary session check authorizes an operation on entry. The workspace also checks the grant when accepting a brief. A committed write can finish after removal. Signing out or losing reach does not automatically cancel admitted turns. The proof checks stream access after fetching events, with a one-second idle heartbeat. Bytes already queued can still arrive. No global session directory or distributed revocation protocol was tested.

One project, one bot and one approval per turn keep the experiment small. A second active send by the same asker in the same chat returns 409. There is no production joining, steering, streaming of partial model text, multi-bot queue, compaction, log pruning or schema upgrade. The cross-chat query assumes every chat in the database shares the project's reach. Neither the test keys nor the diagnostic responses are suitable for a public route.

## Measurements

One local Docker run on December 17, 2026, with the same image for all three cases. The first chat was already waiting on a scripted three-second model request. Times run from sending a message to a second chat until its HTTP acknowledgment and then until its completed reply was observed. The check polls at 100 ms intervals and asserts the order in which the replies finished. It makes no assertion about absolute latency.

| How work starts | Second message accepted | Second reply observed |
| --- | ---: | ---: |
| Workspace with immediate claims and alarm recovery | 14 ms | 15 ms |
| Workspace with `alarm-only`, one step per alarm | 9 ms | 3,128 ms |
| Separate chat objects with their own alarms | 10 ms | 29 ms |

The three-second delay came from serializing slow I/O behind a single alarm. Both other cases completed the second reply first. This small experiment cannot establish a throughput advantage between them. A batch of immediately claimed steps also leaves room for an alarm to run work, so the batch size is not a global concurrency limit.

- Docker reported 229,405,740 image bytes. The JavaScript was 1,019,422 bytes, 303,838 gzipped. The split-layout cold copy held 8 files totaling 513,112 bytes. Journal sizes vary.
- The split chat resumed after losing the child acknowledgment in 4,704 ms and after losing the model request in 7,751 ms. Both times start at replacement container launch and include log observation, the remainder of the five-second wake delay and any simulated I/O.
- The five existing suites passed 374 tests. The Docker scenarios are additional integration assertions. The manual flow also passed with a new named volume and the image's own non-root UID.

No hosted runs, external model, real connector, power failure, live filesystem copy, high-load soak, multi-host test or cross-version restore was performed. Production capacity, provider idempotency, hosted cost and recovery objectives remain open.

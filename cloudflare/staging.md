# Private Cloudflare staging and load tests

Use synthetic data. The [load test](../scripts/load.mjs) drives the public API and the [SDK](../packages/sdk/src/events.ts) from one client machine. Better Auth, permission checks, the Effect bot loop, storage, delivery and replay run normally. A test model streams 800 characters in ten chunks, 250 ms apart. Its text and token counts are fixed. It cannot exercise reasoning, external tools or a model provider's rate limits.

## Start on standalone workerd

```sh
bun run build:app
bun run test:load --members 8 --workspaces 1 --chats 32 --rounds 5 --raw
bun run test:load --members 8 --workspaces 1 --chats 32 --rounds 5 --raw --batch-sessions
```

Each run creates a disposable workerd installation. Its [meter](../scripts/test/meter.mjs) counts SQLite statements and rows, allocated bytes and calls to the directory during the measured rounds. Only this local configuration can batch session checks. It waits one millisecond per workspace, sends the pending checks in one RPC and runs the original SQL check for every item. Checks arriving after dispatch form another batch. There is no cache. The experiment also checks that signing out closes a chat stream and invalidates the cookie. The production and staging Workers have neither the batching method nor the meter route.

## Deploy a separate hosted installation

Use an account set up for Workers Paid, R2 and [workers.dev](https://developers.cloudflare.com/workers/configuration/routing/workers-dev/). Sign in to the repository's Wrangler. Set `CLOUDFLARE_ACCOUNT_ID` to the account id and `STAGE_SUBDOMAIN` to its workers.dev subdomain, the part before `.workers.dev`. Use a trusted local OS account.

```sh
bun run build:app
bun run check:cloudflare
node scripts/staging/deploy.mjs
```

The [deploy command](../scripts/staging/deploy.mjs) generates a new random `sugabots-stage-<suffix>` name on first use. It writes owner-only state in `$HOME/.local/state/sugabots/<subdomain>/` and dry-runs all three configs. Check the selected account, origin, bucket and bindings before publishing. Retain that directory to update the same installation. Never commit it or attach it to a report.

```sh
node scripts/staging/deploy.mjs --publish
node scripts/staging/smoke.mjs "$STAGE_SUBDOMAIN"
```

Publishing creates a private R2 bucket and deploys the renderer, app and gateway. These resources persist and can incur charges. Only the gateway has a workers.dev route. There are no custom domains or preview URLs. Every request goes through the [staging gateway](../scripts/staging/gateway.mjs) before [static asset serving](https://developers.cloudflare.com/workers/static-assets/binding/). The app and renderer use the regular bundles. The gateway runs the model fixture under a separate bearer credential and requires HTTPS Basic authentication everywhere else. It removes the Basic header before passing the request to the app. This excludes normal bearer clients and incoming webhooks. The optional page host is absent.

Use `access.txt` for the two sign-ins after the [smoke test](../scripts/staging/smoke.mjs). First authenticate to the gateway, then sign in to Sugabots as Tester. Open **Trails → Field notes** and send Hiker a message. Anyone with the gateway password can register a test account. Keep the password private. Use console email and disposable accounts only. Rerunning the smoke test creates a new chat and files in the test project. It checks sign-in, two live editors and independent sign-out, notifications, replay, a streamed reply, an attachment round trip, PDF, Word and PowerPoint, rejection of a revoked cookie and access after signing back in.

To stop public access, disable the staging gateway's workers.dev route. For a complete teardown, identify the exact names in `target.json` and `bucket.json`. Delete the staging gateway, app including its two Durable Object namespaces, and renderer, then empty and delete that bucket. Confirm removal before discarding local state. Deleting local files alone leaves the hosted resources running.

## Run the same workload on staging

```sh
bun run test:load --staging "$STAGE_SUBDOMAIN" --members 2 --workspaces 2 --chats 4 --rounds 2 --raw
bun run test:load --staging "$STAGE_SUBDOMAIN" --members 8 --workspaces 8 --chats 32 --rounds 3 --sign-ins 2 --disconnect
bun run test:load --staging "$STAGE_SUBDOMAIN" --members 2 --workspaces 2 --chats 33 --busy-first --rounds 3 --sign-ins 2 --disconnect
```

The client accepts only a saved staging target. Each run checks the gate, signs in or registers test members, creates fresh workspaces, invites members, starts one warm-up turn in each chat and checks that owners of different workspaces cannot read one another's chats. Test workspaces and files persist. Sign-ins are paced during setup. Leave at least ten seconds between runs. The server allows ten signups per hour per IP, including Tester. The load client currently supports up to ten members and 128 concurrent chats.

- Each member holds a member and a workspace stream. Each chat has a separate stream. Every round sends all prompts together while another reader fetches a chat 100 ms after its previous read. `--busy-first` assigns all extra chats to the first member. `--sign-ins` starts up to three extra sessions in the first round and checks revocation.
- `--disconnect` interrupts the first chat after the first delta and checks the SDK reconnects with `Last-Event-ID`. `--raw` instead observes streams without retries and verifies replay from one chat's initial cursor. These switches are mutually exclusive.
- The last line is JSON. Latencies start before the request. First text means the first nonempty delta received by the client. Completion requires the expected final content. The client checks distinct completion ids, saved message counts and a complete final message. Local runs also count upstream model requests. A hidden chat, missing event, reset, duplicate completion or unexpected end fails the run. Investigate failed runs separately from latency percentiles.

## Measurements on December 23, 2026

The hosted sample used the app with deferred initialization at `bcd44552d`, one test machine and short histories. Each SDK run below used eight signed-in members, two extra sign-ins in the first round and one intentional disconnect. Each round sent one prompt per chat. The total number of open streams was the chat count plus 16. Times include the network and the model.

| Simultaneous chats | Workspaces | Measured turns | First text p95 | Complete p95 | SDK reconnects |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 32 | 1 | 96 | 9.51 s | 11.90 s | 1 |
| 32 | 8 | 96 | 0.95 s | 3.46 s | 1 |
| 64 | 8 | 192 | 1.27 s | 3.94 s | 1 |
| 128 | 8 | 256 | 5.23 s | 7.30 s | 4 |

All 640 turns in these four runs completed. Every reconnect used a cursor. The 128-chat run lasted about 15.5 seconds after warm-up. Eight accounts with many chats do not establish capacity for 1,000 active members. In a separate two-member check, one workspace ran 32 chats at 9.38 s first-text p95 while all three first texts in the other workspace arrived within 458 ms. That small sample does not guarantee isolation under sustained load.

There were also failures without the SDK. In one 32-chat shared workspace, a client timed out waiting for a completion despite the complete reply in storage. In the first run with a busy and a quiet workspace, a stream closed after the first delta. Manual replay recovered the completion. Successful five-round raw runs at 32 chats yielded 10.56 s first-text p95 in one workspace and 0.88 s across eight. Keep the raw mode for diagnosing stalls even when SDK recovery succeeds.

**Local batching.** In four standalone runs with 32 chats in one workspace, eight members and 160 measured turns each, session RPC counts in order were 2,243 unbatched, 283 batched, 194 batched and 2,243 unbatched. Each still made 2,242 or 2,243 session checks. Completion p95 ranged from 6.63 to 6.81 s. Across eight workspaces in separate 96-turn runs, the RPC count went from 1,302 to 550. This reduces directory calls but supplies little evidence of a local latency gain. The hosted tests used the normal unbatched implementation.

### Retest after the connector changes

Staging was updated in place to `95c8d62ed`, including the connector changes from `main` and deferred loading of Better Auth. The two existing test chats retained the same message ids, statuses and contents across the version 5 to 6 SQLite upgrade. The smoke test passed again. An independent standalone test used a disposable version 5 schema fixture, reopened the directory and workspace, read the original messages with the existing session and completed a new turn.

The 32-chat SDK tests ran again in reverse order, with the same eight members, three rounds, sign-in burst and forced disconnect. Across eight workspaces, first text p95 was **1.16 s** and completion p95 was **3.62 s**. In one workspace those values were **11.45 s** and **13.73 s**. All 192 turns finished. The shared workspace had four reconnects including the deliberate one. The separate workspaces had only the deliberate reconnect. Each resumed with a cursor. These timings reproduce the effect of concentrating activity in one workspace. They do not isolate the cause or measure the change in startup cost.

### Measuring hosted usage

Use a closed UTC time range. Allow for reporting delay. The [usage command](../scripts/staging/usage.mjs) uses Wrangler's current login and [Cloudflare analytics](https://developers.cloudflare.com/durable-objects/observability/metrics-and-analytics/) to read the two staging namespaces. Adaptive counts can vary between queries. Client disconnects include deliberate teardown.

```sh
node scripts/staging/usage.mjs "$STAGE_SUBDOMAIN" 2026-12-23T01:17:00Z 2026-12-23T01:44:00Z
```

This 27-minute interval included the original hosted measurements above, setup, warm-up, smoke tests and failed runs. We observed about 34,200 directory and 16,800 workspace requests, 254 GB-s, 3.41 million rows read and 219,000 written. Cloudflare reported no CPU or memory limit violations or fatal runtime errors for those objects in that interval. Applying [published Durable Object rates](https://developers.cloudflare.com/durable-objects/platform/pricing/) linearly gives roughly **US$0.23** for these four usage dimensions, mostly writes. This is a comparison of resource use. The invoice depends on account-wide allowances, rounding, plan charges, storage, Workers and R2. External services cost extra.

Before increasing the member count, profile time spent waiting for the first text inside a busy workspace, including model dispatch, directory round trips and event delivery. Repeat across placements and with longer histories. Test more distinct accounts, sustained activity, sign-in bursts and reconnects from multiple regions before deciding whether to split the directory or a workspace.

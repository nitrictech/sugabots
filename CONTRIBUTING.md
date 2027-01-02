# Contributing to Sugabots

## Run from source

This runs PostgreSQL in Docker and the web app and API directly on your
machine. The application is a React web app, an API built on Effect's HttpApi, and PostgreSQL.

### 1. Install the prerequisites

You need:

- [Node.js](https://nodejs.org/) 26 or newer; `.nvmrc` contains the expected version
- [Bun](https://bun.sh/) 1.4.2 or newer
- [Docker](https://docs.docker.com/get-docker/) with Docker Compose

Check that they are available:

```sh
node --version
bun --version
docker compose version
```

### 2. Install dependencies

```sh
nvm use # Optional
bun install
```

### 3. Configure the installation

Create your local environment file:

```sh
cp .env.example .env
```

Open `.env` and replace both development keys before storing any provider
credentials:

```dotenv
BETTER_AUTH_SECRET=<output of openssl rand -base64 32>
SECRETS_ENCRYPTION_KEY=<output of another openssl rand -base64 32>
```

Generate each value separately:

```sh
openssl rand -base64 32
```

The remaining defaults are ready for a localhost installation. Keep `.env`
private and backed up. Losing `SECRETS_ENCRYPTION_KEY` makes saved
credentials unreadable; changing `BETTER_AUTH_SECRET` signs everyone
out.

### 4. Start PostgreSQL

```sh
docker compose up -d
docker compose ps
```

Wait for `postgres` to report `healthy`, then create the database schema:

```sh
bun run db:migrate
```

PostgreSQL stores its data in the `sugabots_postgres_data` Docker volume, so
restarting or recreating the container keeps your data. To start fresh, see
[Reset a database](#reset-a-database).

### 5. Start Sugabots

```sh
bun run dev
```

Keep this terminal open. It runs the API and web app together and reloads them
when source files change. On its first run, Portless creates a local certificate
authority, adds it to your system trust store, and may ask for administrator
access to start its HTTPS proxy.

Open <https://sugabots.localhost>, sign up, and follow the workspace setup
flow. Local development email is printed in the terminal, including verification
and password-reset links. Keep that output private. [Configure email](packages/docs/content/deploy-with-docker.mdx#email)
before inviting other users.

The local services are:

| Service          | Address                                     |
| ---------------- | ------------------------------------------- |
| Web app          | <https://sugabots.localhost>                |
| API              | <https://sugabots.localhost/api>            |
| API health check | <https://sugabots.localhost/api/health>     |
| PostgreSQL       | `localhost:5436`                            |

The API answers under `/api` of the address the web app is served from. In
development Vite serves the app and proxies `/api` to the API process; in a
deployment the API serves the built app itself. Either way the browser sees
one origin and nothing about the installation's address is built into the
app. Hosting the web app on an origin of its own is still supported: see
`WEB_APP_URL` and `VITE_API_URL` in `.env.example`.

Portless gives the app stable local names, HTTPS, and HTTP/2. Use these commands
to inspect or troubleshoot it:

```sh
bunx portless list
bunx portless doctor
```

### Run it again

After the first setup:

```sh
docker compose up -d
bun run db:migrate
bun run dev
```

Press `Ctrl-C` to stop the web app and API. Stop PostgreSQL separately with:

```sh
docker compose stop
```

### Update an installation

Stop every copy of Sugabots and back up the database, keys and any file
volume together. Keep the encryption key to read saved credentials and the
signing key to keep sessions. Back up work on provider computers separately.
If your computers signed in to GitHub, [pause them at the provider](packages/docs/content/deploy-with-docker.mdx#updating)
for an hour so the old tokens expire before you restart.

Run migrations once before starting the new servers. The migration that
renames `member` to `user` changes table and column names that older servers
still query. If your version predates projects, also follow
[Upgrading to projects](https://sugabots.ai/docs/upgrading-to-projects).

Update API clients with the server and reload open browser tabs. The HTTP API
now sends and accepts `member` for the workspace role previously called `editor`.
The database still stores `editor` for that role.

For a local installation, run:

```sh
git pull --ff-only
bun install
docker compose up -d
bun run db:migrate
bun run dev
```

If your `.env` uses `CREDENTIALS_ENCRYPTION_KEY`, rename it to
`SECRETS_ENCRYPTION_KEY` and keep its value so the server can still read saved
secrets. The old name still works during the upgrade.

### Reset a database

Stop Sugabots or the tests before resetting the database they use. Only reset the
database named in the settings for the environment you want to clear.
`DATABASE_URL` names the development database. `TEST_DATABASE_URL` names the
test template database. When it is unset, the template uses the
`DATABASE_URL` database name with `_test` appended. Test workers use their own
numbered copies.

For example, with the local Compose defaults, reset the development database
named `sugabots` and apply the migrations again:

```sh
docker compose exec -T postgres dropdb -U sugabots sugabots
docker compose exec -T postgres createdb -U sugabots sugabots
bun run db:migrate
```

To reset the default test template only, drop `sugabots_test` and let the
next test run recreate it:

```sh
docker compose exec -T postgres dropdb -U sugabots sugabots_test
```

### Build the Docker image

The `Dockerfile` at the repository root builds the image the
[deploy guide](https://sugabots.ai/docs/deploy-with-docker) runs: the API,
serving the built web app at every path outside `/api`.

```sh
docker build -t sugabots .
```

## Commands

Useful project commands:

```sh
bun run check           # lint, typecheck, and test
bun run build           # build all packages
bun run format          # apply Biome formatting fixes
bun run db:studio       # inspect the database with Drizzle Studio
bun run build:computer  # build the computer image, as sugabots-computer:dev
```

`packages/contracts/src/http/http-api.json` records the public HTTP API: each
endpoint's route, statuses, fields and the status of each error. A test fails
while it disagrees with the API. After changing the API on purpose, such as
adding or moving an operation's endpoint, write it again with
`bun run test --project contracts -u` and review its diff.

`bun run db:compare-migrations <revision>` checks that the migrations after
`main`'s newest upgrade a database the same way as the ones at a git revision.
It runs both sets on copies of a database at `main`'s schema, one holding an
installation's rows and one empty, then compares the copies' schemas and rows.
Run it after changing a migration that's already been reviewed, such as when
squashing migrations.

The squashed migration `20261125093952_bots_projects_and_chats` was edited
after it was first applied. A database that already ran it doesn't run it
again, so any development, preview or test database built from an earlier copy
of the branch keeps the old schema. Drop it and make it again. For the local
development database and the test template (`sugabots_test`, or the database
your `TEST_DATABASE_URL` names):

```sh
docker compose exec postgres dropdb -U sugabots --force sugabots
docker compose exec postgres dropdb -U sugabots --force sugabots_test
docker compose exec postgres createdb -U sugabots sugabots
bun run db:migrate
```

The next test run makes and migrates the test template again.

Computers are made from the published image their tag names on its registry,
so a local build under the published name is never used. To try one, set the
OpenSandbox provider's image to `sugabots-computer:dev` in the workspace's
settings. Projects' computers move to it once idle.

The API exports traces and logs to any OTLP/HTTP collector set by the tracing
lines in `.env` (see `.env.example`). For local development,
[motel](https://github.com/kitlangton/motel#readme) is one easy option.

## Project layout

| Directory            | Responsibility                                                                 |
| -------------------- | ------------------------------------------------------------------------------ |
| `packages/errors`    | `DomainError`, user text, and what of a failure may leave the system           |
| `packages/contracts` | Portable API schemas and shared wire types                                     |
| `packages/core`      | Domain services, database schema and migrations, and the durable workflows     |
| `packages/bot-loop`  | The bot loop: the turn workflow and its steps, recording through operations     |
| `packages/server`    | HTTP API, authentication, configuration, and process composition               |
| `packages/workflow`  | The workflow engine (single-runner on Postgres) and activities                 |
| `packages/sdk`       | Typed API, authentication, and reconnecting SSE client                         |
| `packages/web`       | React and Vite web app                                                         |
| `packages/docs`      | The docs pages, which the website publishes and bots read                      |
| `packages/website`   | Landing page and docs, prerendered and served from Cloudflare                  |
| `packages/demo`      | Seed data: the development seed, and the showcase the website is captured from |

When an area's errors are all `DomainError`s, add its path to two lists: the
`biome.json` override that runs the rules in `lint/`, and the Effect language
service override in `tsconfig.base.json`.

## Docs

Use the [glossary](GLOSSARY.md) for product terms. The team's
[architecture guides](https://github.com/nitrictech/sugabots-architecture-docs)
require repository access. Keep the help pages accurate for the version users can run.
Keep [release copy](packages/docs/bot-privacy.md) outside the published content
directory until the corresponding behavior ships.

The docs are part of the website, at `/docs`. Each page is an MDX file in
`packages/docs/content/` with a `title` and `description` in its frontmatter,
and is published once it's listed in `packages/website/src/docs/nav.ts`, which
sets its place and the bot beside it. Bots read the same files through their
`read_docs` tool, a `##` section at a time, so give each section a heading
that says what it covers. Pages can use the components in
`packages/website/src/docs/components/mdx-components.ts` without importing
them. Preview with `bun run --cwd packages/website dev`.

The website sends analytics to PostHog, through Suga's proxy at `p.suga.app`,
only from a production build made with `VITE_POSTHOG_KEY` set to the project
key. Build previews without it so they send nothing. It runs in PostHog's
cookieless mode, so the site sets no cookies and has no consent banner.

## Branches, commits, and PRs

Branch names should be short (2-5 words), hyphen-separated, no slashes, no prefixes (e.g. `auth-token-refresh`, `dark-mode-toggle`).

Commits & PR titles must use `conventional commits` format (i.e. `type(optional scope): description`). Use scope regularly. Use commit message bodies sparingly. Keep PR descriptions short, don't reiterate anything that's clear from reading the code (e.g. `feat(api): add rate-limit headers`, `docs: add setup walkthrough`, `refactor(web): extract form validation`). When a PR is related to an Issue, link it to the issue.

## UI development

Start with the [UI guide](packages/web/src/ui/COMPONENTS.md) for task choices,
layer boundaries and approved exceptions. Look for a pattern first, then
compose primitives. Ask the UI owner before introducing a pattern or
primitive, changing a design token or customizing a component.

Use [Storybook](#run-storybook) to find components and check their APIs.
**Tokens** shows [colors, typography, spacing and radius](http://localhost:6006/?path=/story/tokens-reference--colors).
**Primitives** includes generated Docs and examples for shadcn. **Patterns**
shows recurring tasks. **Product** and **Views** cover the app's components
and screens. For anything marked “To replace”, use the
[listed replacement](packages/web/src/ui/components/to-replace.md).

`bun run lint:ui` checks [imports, controls and component classes](lint/ui-ratchet.json)
and [classes on plain product elements](lint/ui-element-ratchet.json).
Each limit belongs to one file and one component, element or import.
Keep semantic HTML and layout classes. Structural containers can use
spacing steps for padding. Use component props for appearance and sizing.
See the [layout and keyboard examples](packages/web/src/ui/COMPONENTS.md#layout-and-typography)
for padding, wrapping long text and making a region scrollable by keyboard.
After removing a violation, run `bun run lint:ui --update` and commit the
reduction. CI checks both records against the PR's base branch.

### Install a shadcn primitive

1. After approval, run `bunx shadcn@4.23.0 add <component>` from `packages/web`.
   Review the diff and preserve existing approved changes. The CLI uses Lucide
   as input for the Suga Icons conversion. If it adds `lucide-react` to the
   web package, remove it with `bun remove lucide-react` in `packages/web`.
2. In the [shadcn registry](packages/web/scripts/shadcn-components.ts), add
   each new primitive by file name without the extension. Say when to use it
   in `description`. In `examples`, map each selected upstream section heading
   to a short usage note. The generator includes Demo automatically. Set
   `change` only for an approved source change and explain why it's needed.
3. From the repository root, run `bun run check:shadcn --refresh` with
   network access. Review changes to the pinned CLI's [snapshot](lint/shadcn.json).
4. Run `bun run check:shadcn --apply-icons` to convert icon imports and
   preserve Spinner's accessible status. Format the changed files. The
   offline `bun run check:shadcn` compares the result with the same
   conversion applied to the CLI output. Check the generated Docs and examples
   in Storybook. Leave generated files out of commits.

Update the registry and refresh the snapshot after intentional removals
or upgrades too. A weekly workflow opens a draft PR when upstream changes.

### Contractions

Write contractions in the web app, user messages, the website and the docs:
`Couldn't load this chat`, not `Could not load this chat`. Text only bots read,
such as prompts and tool descriptions, isn't covered.

### Spelling

Use US spelling in the web app, user messages, the website, the docs and text
bots read, such as prompts and tool descriptions: `color`, `canceled`,
`summarize`, not `colour`, `cancelled`, `summarise`. Stored values and API
names keep the spelling they shipped with, such as the `cancelled` status.

### Browser storage

Read and write `localStorage` and `sessionStorage` through
`packages/web/src/lib/browser-storage.ts`, which handles storage being off and
decodes JSON with a Schema. Decide in each module what holds in memory
meanwhile, whose the key is, and whether other components or tabs follow it;
for a single value they all follow, use its `createSharedStoredValue`.
The theme script in `packages/web/index.html` reads storage itself, as it runs
before the app's modules load.

### Run Storybook

Install the test browser once:

```sh
bun run --cwd packages/web playwright install chromium
```

Then, from the repository root:

```sh
bun run storybook        # http://localhost:6006
bun run test:storybook   # browser interaction and accessibility tests
bun run build:storybook
```

The port is fixed so the MCP URL stays valid; startup fails if 6006 is taken.
The browser tests run headlessly in Chromium and need neither the Storybook
server nor the API. They have their own config in `packages/web/vitest.config.ts`;
run the web app's other tests with `bun run test --project web`.

CI runs `test:storybook` and `build:storybook` on every PR. Accessibility
violations fail the checks. CI also compares the design system's screenshots:
see [Screenshots](#screenshots).

### Screenshots

CI compares screenshots on pull requests that change the web app, shared
UI packages, dependency versions, build settings or the screenshot workflow. The
[workflow](.github/workflows/screenshot-comparison.yml) lists the paths.
For matching PRs, CI compares every covered story in light and dark against
the base commit, reusing cached base screenshots when available. Changing
the PR's target branch starts a fresh comparison, even if the head commit
stays the same. Editing the title or description leaves the comparison alone.

- **What's covered:** the stories in the Tokens, Primitives and Patterns
  sections. Product and Views aren't. The list is `SCREENSHOT_SECTIONS` in
  `packages/web/.storybook/screenshot-sections.ts`.
- **How it's taken:** once a story passes its own tests, of the test browser's
  whole page, so dialogs, menus and toasts are in it. That's 1200 by 900 pixels
  unless the story picks a viewport, at one image pixel per CSS pixel. It
  waits for the page to be still and its fonts to load, and stops animations,
  transitions and the text caret. The browser reaches no other site, so an
  image a shadcn example loads from the internet shows its fallback instead.
- **How it's compared:** a pixel differs once its color moves more than about
  2 levels of 255, and a screenshot differs once more than 10 pixels do.
  Drawing the same story twice can move a few edge pixels, so those are let
  through, and so is a pixel that's only an edge's smoothing.
- **Names:** a folder for each segment of the story's title and a file per
  story and theme, named as in the story's id, such as
  `primitives/button/shadcn-examples/default-dark.png`.

A screenshot that differs doesn't fail its story or the **Storybook** check.
The **Compare screenshots** job sorts each one instead: changed, new (the base
has none of its name), removed (the base has one with no story now) or
skipped. When any differ, it writes a report and comments on the pull request
with the list and a link to it. The report is one HTML page, linked from the
job's summary too. It shows each changed story's base screenshot, the new one
and their difference side by side, then the new and removed ones. GitHub keeps
the file for 30 days. If the link downloads the HTML, open it in a browser.

Review the report alongside the code. GitHub applies its usual CODEOWNERS
rules to the files that changed. Visual differences alone don't fail
**Compare screenshots**. Failed tests and incomplete comparisons do. Each
covered story needs one screenshot per theme or a reason to skip it. If the
base predates screenshot support, CI skips the comparison. For forks and
Dependabot, read the job summary because the workflow can't post a comment.

The base's screenshots are kept in GitHub Actions' cache by commit, and each
push to `main` draws its own. A pull request can use its base branch's and
those of its own earlier runs. GitHub drops what's gone unused for 7 days and
keeps at most 10 GB, so a miss only means the job draws the base itself, which
takes a few minutes longer.

To compare on your own machine, draw the base, then compare your change with
it, and write the report to
`packages/web/.vitest/screenshot-comparison/screenshot-changes.html`:

```sh
git switch main && STORY_SCREENSHOTS=update bun run test:storybook
git switch my-branch && STORY_SCREENSHOTS=compare bun run test:storybook
node packages/web/scripts/screenshot-report.ts
```

The base's screenshots go to `packages/web/screenshots/`, which git ignores;
`STORY_SCREENSHOTS_DIRECTORY` picks another folder. Both sides are drawn on the
same machine, so any system works, though its text won't look quite as CI's.

A story that can't look the same on every run, even with animation stopped,
can be left out with a reason. Make it still first if you can. A story that
never holds still long enough to be captured fails its test until it does, or
is left out.

```tsx
export const Clock = meta.story({
  parameters: { screenshot: { skip: "Shows the time the test runs." } },
});
```

A shadcn example is left out through `SCREENSHOT_SKIPS` in
`packages/web/scripts/shadcn-examples.ts`, which writes the same parameter.

Playwright is pinned to an exact version in `packages/web/package.json`,
because its Chromium draws the screenshots. The base is drawn with its own, so
upgrading it shows every screenshot it changes for review.

### Write stories

1. For custom components, describe when to use them in JSDoc and document
   non-obvious requirements alongside the prop types. Keep stories beside
   the component in `packages/web/src` and story-only support in adjacent
   `*.test-support.ts` or `*.test-support.tsx` files.
2. Import `preview` from `#storybook/preview` and use `preview.meta` /
   `meta.story` (CSF Next). Set `component` on the meta for a single component
   so Storybook can read its JSDoc and props. Keep each story to one state
   or use case.
3. Use real components, semantic tokens and realistic deterministic fixtures.
4. Use `storybook/test` to assert visible outcomes and keyboard behavior.
5. Check light and dark themes at wide and narrow widths from the toolbar.
6. Run the story tests and the web type check. Stories tagged `ai-generated`
   need human review. Remove the tag once reviewed.

`packages/web/.storybook/preview.tsx` loads the app's real CSS and fonts and
provides tooltips; it does not recreate the theme.

Connected screens register HTTP fixtures with MSW Storybook addon v3's
`beforeEach({ msw })`, and each story gets a fresh query cache. Storybook sets
the API origin to `https://api.storybook.test`, so no backend or credentials are
needed; unhandled requests to that origin are errors.

Only Storybook serves the generated MSW worker. After upgrading MSW, regenerate
it:

```sh
bun run --cwd packages/web msw init .storybook/public --no-save
```

### Connect an AI agent

With `bun run storybook` running, connect your agent to
<http://localhost:6006/mcp> over Streamable HTTP and name the server `storybook`
(see [Storybook's MCP instructions](https://storybook.js.org/docs/ai/mcp/overview#3-add-the-mcp-server-to-your-agent)).

Start with `docs-list`, then use `docs-show` for the component you're
considering. If MCP is unavailable or incomplete, read the source JSDoc,
prop types and colocated stories directly. For stock primitives, see the
generated Docs and examples in Storybook.

| Tool                               | Use                                          |
| ---------------------------------- | -------------------------------------------- |
| `docs-list`                        | Find documented components and story IDs     |
| `docs-show`, `docs-show-story`     | Show supported usage and examples            |
| `get-storybook-story-instructions` | Get story authoring guidance                 |
| `test-run`                         | Run interaction and accessibility checks     |
| `stories-preview`                  | Get preview links for review                 |

The component manifest is at <http://localhost:6006/manifests/components.html>.
Storybook 11 uses the web package's `react-docgen` dev dependency to extract
props and JSDoc. Keep it explicit. Storybook treats it as an optional peer, and
TypeScript 7 lacks the compiler API that `react-docgen-typescript` needs.
For inherited or complex props that Storybook can't resolve, read the source
types and add explicit story controls.

Import components from their source modules, such as
`@/ui/primitives/button.tsx`. The manifest may suggest `@sugabots/web` imports,
but the app package has no component barrel.

### The `ui-components` skill on Windows

`.claude/skills/ui-components` is a symbolic link, which Git for Windows writes
as a text file by default, so the skill doesn't load. Turn on Developer Mode
(Settings → System → For developers), then run:

```sh
git config core.symlinks true
git checkout -- .claude/skills/ui-components
```

### Storybook versions

Storybook packages are pinned to `11.0.7`, whose Vitest addon supports this
repo's Vitest 5. Upgrade all Storybook packages together.

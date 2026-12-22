<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="packages/avatars/assets/sugabots-wordmark-dark.svg">
    <img alt="Sugabots" src="packages/avatars/assets/sugabots-wordmark-light.svg" width="338">
  </picture>
</p>

<p align="center">
  <img alt="" src="packages/avatars/assets/bot-crowd.svg" width="376">
</p>

Sugabots is a self-hosted server where you can create workspaces for your teams.
Create bots, bring them into projects and work together in chats using built-in
tools and connectors.

<p align="center">
  <img alt="A Sugabots project where two members and two bots draft a pricing reply and check a discount together" src="packages/website/public/screenshots/project-chat-mac.webp" width="800">
</p>

Chats and settings are stored in your installation. Check
[who can read a bot's chats](https://sugabots.ai/docs/bots#who-can-use-a-bot)
before sharing sensitive details. Bots can send relevant content to the model
providers you choose and to connectors they're allowed to use.

## Run this branch

From a fresh checkout with [Docker and Compose](https://docs.docker.com/get-docker/)
installed, run

```sh
docker compose up --build -d
```

Open <http://localhost:3000> and create the first account. One image runs the
web app, API, SQLite database, bot workflows and export renderer on standalone
workerd. A named volume holds the installation, including generated keys.
This is a fresh-install build. It has no importer for earlier installations.
Keep their data separate.

## Host it for your team

For [Cloudflare Workers](cloudflare/README.md), the app uses Workers Static Assets,
a shared account directory, one SQLite Durable Object per workspace and a
private R2 bucket. One deployment serves every workspace on the same domain.
For a [single host](packages/docs/content/deploy-with-docker.mdx), use one local
volume and a reverse proxy for HTTPS. Both use the same application code.
You choose your model provider. Computers and external connectors are optional.

## Features

### Projects

A project brings teammates and bots together around a piece of work.
When you join, you can read earlier chats and open files to see what the team
has already done.

### Bots that work together

When a bot needs help, it mentions another bot in the project. The helper
replies right there in the same chat, so you can see exactly who said what.

### A different model for every bot

Connect Anthropic, OpenAI, any OpenAI- or Anthropic-compatible service, or a
model running on your own machine. Give each bot the model that suits its work: a
clever one for research, a cheap one for sorting the inbox, a local one for
private notes.

### Your apps and APIs, with approvals

Connect Linear, Notion, Stripe, Sentry, Jira, any MCP server or a plain HTTP
API once, and let your bots use it to do work. Choose which tools run straight
away and which wait for someone to say yes.

### Automations

An automation lets a bot work on a routine or when a webhook or GitHub event
starts it. The bot posts the result in the automation's feed for the team.

### Computers

Bots run code, use software and browse the web. Bots using the same project
computer can read files left there by other bots.

### And more

- **GitHub**: bots read their repositories, push branches, and open pull
  requests once someone allows it.
- **Files**: what members upload and bots make is kept for the team to open
  and review.
- **Usage and costs** show model requests and available costs by day, bot and model.
- **Web search**: bots search the web and read pages, through Exa, Brave Search,
  Tavily or your own SearXNG server.
- **Memberships** determine which workspaces and projects you belong to.
  See [roles and access](https://sugabots.ai/docs/members-and-roles).
- **Starter bot** is a personal bot that knows the workspace. Only you can talk to yours.
- **Ask a bot to set up an automation with a routine**, such as "check in
  with me every morning at 9".
- **Signed webhooks**: automations check calls from GitHub, Stripe, Slack and Linear,
  or any sender using HMAC, bearer, API key or basic auth.

## Community and support

- Ask questions and get help on the [Sugabots Discord](https://sugabots.ai/discord).
- Read the docs at [sugabots.ai/docs](https://sugabots.ai/docs).
- Report bugs and request features in
  [GitHub issues](https://github.com/nitrictech/sugabots/issues/new/choose).

## Contributing

To work on Sugabots, see the [contributing guide](CONTRIBUTING.md) and
[glossary](GLOSSARY.md).

## License

The software source code in this repository is licensed under the
[MIT License](LICENSE.md) unless otherwise stated. See the asset exceptions below
and the package-level licensing notices.

Sugabots is a product of Nitric Group Inc.

The Sugabots name, logo, brand identity, and supplied brand assets (including
illustrations and avatars) are not licensed under the MIT License. See the notices for
[logos and avatars](packages/avatars/README.md) and
[website brand and marketing assets](packages/website/README.md).

The avatar geometry, color definitions, and rendering code remain MIT licensed.

Forks and derivative products may use the MIT-licensed software, but should use
their own name and branding. Unofficial forks and derivative products must not
imply affiliation with, endorsement by, or maintenance by Nitric Group Inc. or Sugabots.

Third-party materials retain their respective licenses and notices, including
the [provider logos](packages/provider-logos/README.md).

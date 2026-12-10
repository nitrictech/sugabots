# @sugabots/desktop

The Sugabots desktop app, built with [Electron](https://www.electronjs.org/) and
[electron-vite](https://electron-vite.org/). On first launch it asks for the
address of a Sugabots server, checks that `/api/health` answers as one, saves
it, and opens that server's web app in a window.

The Workspace menu, in the window and the tray, lists the workspaces of every
account added by name, each account's between separators, and opens any of
them, with Ctrl/⌘+1 to 9 for the first nine. A name two workspaces share also
says which server and account each is on. An account with no workspace, such
as one signed out, is listed as itself. With only one place to go, the menu
lists none. Each account keeps its own session, so switching back finds you
still signed in. Add another account… asks for a server's address, filled in
with the open one's, so the same server can be signed in to as two accounts at
once, or another server added. Removing an account deletes its session. When a
server can't be reached, the window says so and offers to try again or switch.

While an account is signed in, the app links this machine to its server as
one of the member's linked computers, so their personal bots can use the MCP
servers on it that the member chose. It registers the machine with the
account's session, holds a WebSocket link open with the token that returns,
and answers the requests sent down it with its own MCP server, which offers
the tools of each MCP server added as `<handle>__<tool>`. This computer, in
the tray and the Workspace menu, is a page the app window shows over the
server's, until its Back button, Escape or Ctrl/⌘+[ returns to the server's
page as it was left, or a workspace is opened. It says whether each account's
link is online, and adds, signs in to and removes those MCP servers, which
must be on this machine (`localhost`, `127.0.0.1` or `[::1]`), as must everything
signing in to them reaches. They're kept for each account, by its member id,
in the app's settings folder, not on the server, with their OAuth sign-ins
encrypted by the operating system's keychain, so signing in as someone else
starts with none. One that can't be reached or needs signing in to offers no
tools. Removing the machine from your computers on the
server stops the app linking it for that account until you link it again on
that page. The server's page can ask the app to open This computer at one of
the member's linked computers, which it does only when it links this machine
as that computer; its preload offers the server's page nothing else.

The same page trusts folders, picked with the system's folder picker and
also kept only on this machine; a drive's root, the home folder and the
folders holding it can't be trusted. Each is kept with its identity, and one
moved or replaced since isn't used until it's trusted again. With at least
one, the gateway also offers the app's own tools under `files`:
`run_command`, `read_file`, `write_file` and `list_folder`. Every path is
followed through its symlinks and refused unless it lies inside a trusted
folder, and network paths are refused on Windows before they're looked at.
Commands run through your shell with only a few environment variables (PATH,
HOME, TMPDIR, USER, LOGNAME, SHELL, LANG, `LC_*`, TERM), for up to four
minutes, and are killed with everything they started when they time out or
are cancelled. On Linux they run in bubblewrap, taken from the system's
folders, or from PATH only where root owns it and you can't write to it. It
shows the system read-only, the trusted folders read-write and little of the
home folder; without `bwrap` installed, commands are refused. On macOS they run confined
by macOS, writing only to the trusted folders, a temporary folder of their
own and `/tmp`. On Windows they run unconfined, and This computer says so.

Closing the window leaves the app running in the tray; launching it again
reopens the window, and the tray's Quit ends it.

For development, `SUGABOTS_URL` opens that server without asking or saving it,
for example `SUGABOTS_URL=https://sugabots.localhost`. A development build keeps
its servers and sessions in a `Sugabots Development` folder, apart from an
installed copy's.

With `bun run dev` running, start it from the repository root with
`bun run dev:desktop`, or from this directory with `bun run start`. It rebuilds
on change, reloading the setup page and restarting Electron for the main
process and preload.

The `electron` package doesn't download its binary when installed, so `start`
runs its `install-electron` first, which does nothing once the binary is there.
On NixOS that binary can't find its libraries, so use nixpkgs' Electron of the
same major version:

```sh
ELECTRON_EXEC_PATH=$(nix build --no-link --print-out-paths nixpkgs#electron_45)/bin/electron \
  bun run dev:desktop
```

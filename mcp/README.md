# Lanefold MCP server

Lets an AI tool (Claude Desktop, Claude Code, Cursor, VS Code) read and change your Lanefold cards, the way a Trello
API key and a Trello MCP server did. It signs in **as you**, so it sees and changes only what you can in Lanefold; the
site checks every call (access, the read-only demo admin, rate limits of 120 reads and 60 writes a minute).

- No password is asked for or kept. You sign in once with a code emailed to you; what is kept is a refresh token, in
  `~/.config/lanefold-mcp/credentials.json`, readable by you only (0600). It is sent only to your Lanefold site.
- Each install has its own random id: it shows in Lanefold's **Account → Signed-in devices**, where you can end it.
- Answers carry ids and names, never anyone's email.

The site's side is the token clients' API, `/site-api/mobile/v1/` (`docs/api-contract-mobile-v1.md`); it must be
deployed first.

## Install (Node 20 or newer)

From a copy of this repository:

```sh
cd mcp
npm ci
npm run build
npm link            # puts `lanefold-mcp` on your PATH
```

Without `npm link`, use `node /full/path/to/lanefold/mcp/dist/cli.js` wherever this page says `lanefold-mcp`.

## Sign in

```sh
lanefold-mcp login --site https://your-lanefold-site.example
```

It asks for your email, then the 6-digit code from the email (and your authenticator code when two-step sign-in is on).

```sh
lanefold-mcp whoami    # your name and the site
lanefold-mcp logout    # ends the sign-in on the site and deletes the stored file
```

If the sign-in ends (you signed out everywhere, changed your password, or ended the device), the tools answer
"Not signed in" with the command to run again.

## Add it to your AI tool

The server talks MCP over stdio: the tool starts `lanefold-mcp` itself.

**Claude Code**

```sh
claude mcp add lanefold -- lanefold-mcp
```

**Claude Desktop**: Settings → Developer → Edit Config, then in `claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "lanefold": {"command": "lanefold-mcp"}
  }
}
```

Restart Claude Desktop. If it cannot find `lanefold-mcp`, use `"command": "node", "args": ["/full/path/to/lanefold/mcp/dist/cli.js"]`.

**Cursor**: `~/.cursor/mcp.json` (or `.cursor/mcp.json` in a project), the same `mcpServers` block as Claude Desktop.

**VS Code** (Copilot agent mode): `.vscode/mcp.json` in a project, or **MCP: Add Server** from the command palette:

```json
{
  "servers": {
    "lanefold": {"type": "stdio", "command": "lanefold-mcp"}
  }
}
```

Optional settings (as `env` in the same block):

| Variable | What |
| --- | --- |
| `LANEFOLD_MCP_FILES_ROOT` | `attach_file` only sends files inside this folder (recommended) |
| `LANEFOLD_MCP_CONFIG_DIR` | where the sign-in file is kept (default `~/.config/lanefold-mcp`) |

## Tools

Lists, labels, members and boards can be given **by name** (case does not matter) or by id. A name that matches nothing,
or more than one thing, answers with the choices to pick from.

| Tool | What it does |
| --- | --- |
| `list_workspaces` | your workspaces and your role in each |
| `list_boards` | the boards of a workspace you can see (30 a page) |
| `get_board` | a board's lists with their first cards; `listId` + `after` for more of one list |
| `search_cards` | the app's search: words, `"phrases"`, `board:` `list:` `label:` `member:me` `due:overdue` `is:done` `has:attachments`, `#42` |
| `get_card` | everything on a card: description, labels, members, dates, checklists, latest comments, attachments, sub-cards, links |
| `create_card` | a card at the bottom of a list, with description, due date, priority, labels, members |
| `update_card` | title, description, due date, priority; add or take off labels and members |
| `move_card` | to another list (top, bottom or after a card), or another board of the workspace |
| `set_card_done` | mark done or not done |
| `archive_card` | archive a card (marked destructive: your AI tool asks first) |
| `add_comment` | a comment, as you |
| `add_checklist` | a checklist with up to 20 items |
| `set_checklist_item` | tick, untick or reword a checklist item |
| `attach_file` | attach a file from this computer (images, PDF, text, CSV, JSON, ZIP, audio, video, Office files) |
| `add_sub_card` | a new sub-card by title, or make an existing card of the board a sub-card |
| `link_cards` | link two cards: relates, duplicates, duplicated_by |

Everything a tool changes shows up in Lanefold as if you had done it: the card's activity, live updates on open boards,
notifications, webhooks and Flows.

`attach_file` never sends hidden files or files in hidden folders (`.ssh`, `.env`…) or this server's own sign-in, and
the file's bytes go straight to the file storage, without your token.

## Develop

```sh
npm run typecheck   # the source and the tests
npm test            # token store, refresh, sign-in, and the server end to end over stdio
```

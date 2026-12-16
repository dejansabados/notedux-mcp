# About

MCP server for [Notedux](https://notedux.com), a no-login note-taking app. It exposes the same operations as the [Notedux CLI](https://github.com/dejansabados/notedux) so an MCP client can create a note, read it, append or replace text, and delete lines.

The server talks to the Notedux HTTPS API over stdio (Streamable HTTP for hosted version)

# Hosted MCP

Prefer a hosted MCP server? You can easily connect Notedux to your AI agent using the following **Streamable HTTP MCP endpoint**:

**https://mcp.notedux.com/**

No local installation required.

# Local installation

## Requirements

- Node.js 20 or newer
- npm

## Dependencies

The project uses the following npm packages:

- `@modelcontextprotocol/server` – MCP server implementation
- `zod` – Input schema validation

## Setup

```bash
git clone https://github.com/dejansabados/notedux-mcp.git
cd notedux-mcp
npm install
npm run build
npm start
```

`npm run dev` runs the TypeScript source directly with `tsx`.

## Cursor

Add the built server to your MCP config. Use the absolute path to `dist/index.js`:

```json
{
  "mcpServers": {
    "notedux": {
      "command": "node",
      "args": ["/absolute/path/to/notedux-mcp/dist/index.js"],
      "env": {
        "NOTEDUX_BASE_URL": "https://notedux.com"
      }
    }
  }
}
```

## Claude Code

Add Notedux using the CLI:

```bash
claude mcp add notedux \
  --env NOTEDUX_BASE_URL=https://notedux.com \
  -- node /absolute/path/to/notedux-mcp/dist/index.js
```

## OpenAI Codex CLI

```bash
codex mcp add notedux \
  --env NOTEDUX_BASE_URL=https://notedux.com \
  -- node /absolute/path/to/notedux-mcp/dist/index.js
```

## OpenCode

```bash
opencode mcp add notedux -- node /absolute/path/to/notedux-mcp/dist/index.js
```

## Configuration

| Variable | Default | Purpose |
|---|---|---|
| `NOTEDUX_BASE_URL` | `https://notedux.com` | Notedux website and API origin |
| `NOTEDUX_TOKEN` | unset | Default note token when a tool call omits `token` |
| `NOTEDUX_CONFIG` | `~/.notedux.conf` | File that stores `DEFAULT_TOKEN`, shared with the CLI |

Token lookup order for every note tool:

1. `token` argument on the tool call
2. `NOTEDUX_TOKEN`
3. `DEFAULT_TOKEN` in the config file

`notedux_generate_token` and `notedux_set_token` write that config file. `notedux_delete_token` removes the file only. It does not delete the note on the server.

## Tools

| Tool | What it does | API |
|---|---|---|
| `notedux_status` | Reports that the server is running and which base URL it uses | none |
| `notedux_generate_token` | Creates a note and saves its token. Fails if a default token is already saved | `POST /api/note/create` |
| `notedux_set_token` | Saves an existing token as the default | local config |
| `notedux_delete_token` | Deletes the saved default token | local config |
| `notedux_get_note` | Reads the note and numbers each line (`#1`, `#2`, …) | `POST /api/note/get` |
| `notedux_note_link` | Returns the browser URL (`{BASE}/n/{token}`). It does not open a browser | none |
| `notedux_add_line` | Appends one line | `POST /api/note/add` |
| `notedux_set_note` | Replaces the whole note | `POST /api/note/set` |
| `notedux_delete_all` | Clears the note. The token stays valid | `POST /api/note/deleteall` |
| `notedux_delete_last` | Deletes the last line | `POST /api/note/deletelast` |
| `notedux_delete_line` | Deletes one line by the number from `notedux_get_note` | `POST /api/note/deleten` |

Replace, delete, and token-save tools are marked destructive. The CLI asks for confirmation in a terminal. This server does not, because the client already chose the tool.



## API contract

Requests are `POST` with `application/x-www-form-urlencoded` bodies.

- `create` — no fields. Response JSON includes `token`.
- `get` — `token`. Body is the note. Lines are separated by the ASCII record separator (`0x1E`). `x-note-link` may carry the public URL.
- `add` — `token`, `text`.
- `set` — `token`, `text`.
- `deleteall` — `token`.
- `deletelast` — `token`.
- `deleten` — `token`, `line` (1-based).

A non-2xx response is returned to the client as a tool error, with the response body as the message.

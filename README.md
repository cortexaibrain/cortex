# Cortex: your own AI brain

Cortex is one shared memory for every AI you use: ChatGPT, Claude, Claude Code, Codex, Cursor and Gemini. Tell one of them something and the others can read it.

It runs on **your own free Cloudflare account**. Your notes stay in your account, and it costs $0: no paid plan, no card needed.

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/GAINAILLC/cortex)

---

## Setup (about 5 minutes)

1. **Make a free Cloudflare account** at <https://dash.cloudflare.com/sign-up> (skip this if you already have one).
2. **Click the Deploy to Cloudflare button** above. Cloudflare copies Cortex into your GitHub account, creates the free database (`cortex-brain`) and puts your brain online. Keep the Worker name `cortex`.
   If the setup page asks for **BRAIN_SECRET**, paste your lock there (see step 3) and skip step 3.
3. **Set your lock.** In the Cloudflare dashboard open **Workers & Pages → cortex → Settings → Variables and Secrets → Add**. Choose type **Secret**, name it `BRAIN_SECRET`, and paste a long random value (at least 32 characters, e.g. from a password generator or `openssl rand -hex 32`). Click **Deploy**.
   Anyone with this value can read and write your brain. Treat it like a password.
4. **Your brain link** is:
   ```
   https://cortex.YOURNAME.workers.dev/mcp/YOUR-SECRET
   ```
   `YOURNAME` is your workers.dev subdomain (shown on the Worker's page). `YOUR-SECRET` is your BRAIN_SECRET.
5. **Check it works**: open `https://cortex.YOURNAME.workers.dev/health`. It should say `ok`.
   If it says Cortex is running but BRAIN_SECRET is not set, redo step 3.

## Connect your AIs

Use your brain link from step 4 everywhere below.

| App | How |
|---|---|
| **ChatGPT** | Settings → Apps & Connectors → Advanced → turn on Developer mode → Create. Name `Brain`, URL = your brain link, Authentication = **No authentication**. |
| **Claude (web / desktop)** | Settings → Connectors → Add custom connector. Name `Brain`, URL = your brain link. Leave OAuth fields empty. |
| **Claude Code** | `claude mcp add --transport http brain https://cortex.YOURNAME.workers.dev/mcp/YOUR-SECRET` |
| **Codex** | In `~/.codex/config.toml`:<br>`[mcp_servers.brain]`<br>`url = "https://cortex.YOURNAME.workers.dev/mcp/YOUR-SECRET"` |
| **Cursor** | In `~/.cursor/mcp.json`:<br>`{ "mcpServers": { "brain": { "url": "https://cortex.YOURNAME.workers.dev/mcp/YOUR-SECRET" } } }` |
| **Gemini CLI** | In `~/.gemini/settings.json`:<br>`{ "mcpServers": { "brain": { "httpUrl": "https://cortex.YOURNAME.workers.dev/mcp/YOUR-SECRET" } } }` |

Apps that can send headers can instead use `https://cortex.YOURNAME.workers.dev/mcp` with the header `Authorization: Bearer YOUR-SECRET`. That keeps the secret out of the URL.

### Try it

In ChatGPT: *"Log to my brain: picked blue for the logo."*
Then in Claude: *"What did I pick for the logo? Check my brain."*

## What's inside

Four tables: **projects**, **tasks**, **decisions** and **log**.

| Tool | What it does |
|---|---|
| `get_overview` | Start here: projects, open tasks, recent decisions, latest log, which AIs wrote recently |
| `get_project` | One project with its tasks, decisions and log |
| `search` | Text search across everything |
| `upsert_project` | Create or update a project |
| `add_task` / `update_task` | Track tasks (todo, doing, waiting, done) |
| `add_decision` | Record a decision and why |
| `log_event` | Append a note to the shared log |

Every write needs a **source** tag: a short lowercase name for the AI writing, e.g. `chatgpt`, `claude`, `claude-code`, `codex`, `cursor` or `gemini`. When an AI connects, Cortex tells it to call `get_overview` first, log its work when done and always pass its source tag.

### Safety

- **Lock:** every request needs your BRAIN_SECRET, in the URL path or as a bearer header. It is checked in constant time. A wrong lock gets a plain 404 or 401 with no details. Only `/health` (which says `ok`) and `/` work without it.
- **No secrets stored:** Cortex refuses to save text that looks like a password, an API key or token, a payment card number (Luhn-checked), a bank account number, an SSN or your own BRAIN_SECRET. The AI gets a clear "Not saved" message that names the field.
- **Your data, your account:** everything lives in a D1 database in your Cloudflare account.

### Free plan limits

Cloudflare's free plan allows 100,000 Worker requests a day, plus 5 GB of D1 storage and 5 million row reads a day. A personal brain uses a tiny fraction of that.

## Changing the lock

Change `BRAIN_SECRET` in Settings → Variables and Secrets, then update the link in each app. The old link stops working right away.

## Developers

```bash
npm install
cp .dev.vars.example .dev.vars        # put a 32+ character test secret in it
npm run dev                           # local Worker + local D1 at http://127.0.0.1:8787
npm test                              # vitest inside the Workers runtime
BRAIN_SECRET=... npm run e2e          # MCP SDK client against the running dev server
```

- `src/index.ts`: routing, health, auth
- `src/mcp.ts`: stateless MCP Streamable HTTP transport (JSON responses; GET/DELETE return 405)
- `src/tools.ts`: the eight tools
- `src/guard.ts`: safety filter
- `src/schema.ts`: creates the tables on first request
- `migrations/`: the same schema as a D1 migration, if you prefer `npm run db:migrate:remote`

**Database setup:** the Deploy button creates the D1 database from the `d1_databases` entry in `wrangler.jsonc`. The Worker creates its tables itself on the first request (`CREATE TABLE IF NOT EXISTS`), so there is no migration step to run.

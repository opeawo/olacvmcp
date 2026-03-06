# hello.cv MCP Server

Deploy CV sites built in Claude directly to `.cv` domains via Vercel.
Hosted on Railway. Uses the MCP Streamable HTTP transport (spec 2025-03-26).

## How it works

1. User tells Claude: *"Build me a CV site and deploy it to opeyemi.cv"*
2. Claude generates `index.html`, `style.css`, etc.
3. Claude calls **`register_cv_domain`** → OlaCV registers the domain with Vercel nameservers
4. Claude calls **`deploy_cv_to_vercel`** → files go to Vercel, domain is attached, SSL is auto-issued
5. `opeyemi.cv` is live in ~2 minutes

---

## Deploy to Railway

### 1. Push to GitHub

```bash
git init
git add .
git commit -m "hello.cv MCP server"
gh repo create hellocv-mcp --public --push
```

### 2. Create Railway project

1. Go to [railway.app](https://railway.app) → **New Project**
2. Choose **Deploy from GitHub repo** → select your repo
3. Railway auto-detects Node.js and runs `npm start`

### 3. Set environment variables (optional fallbacks)

In Railway → your service → **Variables**, you can set server-wide fallback keys.
Per-user keys passed in request headers always take priority.

```
OLA_CV_API_KEY=your_olacv_key_here
VERCEL_TOKEN=your_vercel_token_here
VERCEL_TEAM_ID=                      # leave blank for personal accounts
```

Railway auto-assigns a public URL like `https://hellocv-mcp-production.up.railway.app`.

---

## Connect Claude Desktop

Edit `~/Library/Application Support/Claude/claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "hellocv": {
      "type": "streamable-http",
      "url": "https://your-app.up.railway.app/mcp",
      "headers": {
        "x-olacv-api-key": "YOUR_OLACV_API_KEY",
        "x-vercel-token": "YOUR_VERCEL_TOKEN"
      }
    }
  }
}
```

Restart Claude Desktop. The two tools will appear in the tools panel.

---

## API Keys

| Header | Where to get it |
|---|---|
| `x-olacv-api-key` | [developer.ola.cv](https://developer.ola.cv) → API Tokens |
| `x-vercel-token` | [vercel.com/account/tokens](https://vercel.com/account/tokens) |
| `x-vercel-team-id` | Vercel → Team Settings → General (only for team accounts) |

---

## Tools

### `register_cv_domain`

Registers a `.cv` domain and sets Vercel as the authoritative nameserver.

```json
{
  "domain": "opeyemi.cv",
  "registrant": {
    "name": "Opeyemi Awoyemi",
    "email": "ope@example.com",
    "phone": "+234 801 2345678",
    "address": "1 Marina Street",
    "city": "Lagos",
    "postcode": "100001",
    "country": "NG"
  }
}
```

Or if you already have an OlaCV contact ID:

```json
{
  "domain": "opeyemi.cv",
  "registrant_id": "01j3g1bptyg0ynstnb330v0nx8"
}
```

### `deploy_cv_to_vercel`

Deploys files and attaches the domain. Call after `register_cv_domain`.

```json
{
  "domain": "opeyemi.cv",
  "files": [
    { "path": "index.html", "content": "<!DOCTYPE html>..." },
    { "path": "style.css",  "content": "body { ... }" }
  ]
}
```

---

## Endpoints

| Route | Method | Purpose |
|---|---|---|
| `/mcp` | POST + GET | MCP Streamable HTTP endpoint |
| `/health` | GET | Railway health check → `{ "status": "ok" }` |

---

## Local development

```bash
npm install
OLA_CV_API_KEY=xxx VERCEL_TOKEN=xxx node index.js
```

Test the health check:
```bash
curl http://localhost:3000/health
```

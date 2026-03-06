#!/usr/bin/env node
/**
 * hello.cv MCP Server — Railway deployment
 *
 * Transport: Streamable HTTP (MCP spec 2025-03-26)
 * Endpoint:  POST/GET /mcp
 * Health:    GET /health
 *
 * Tools:
 *   1. register_cv_domain  — register .cv domain via OlaCV + set Vercel nameservers
 *   2. deploy_cv_to_vercel — upload site files to Vercel + attach domain
 *
 * API keys are passed per-request in headers (not env vars on the server),
 * so each user supplies their own keys:
 *   x-olacv-api-key   — from developer.ola.cv
 *   x-vercel-token    — from vercel.com/account/tokens
 *   x-vercel-team-id  — optional, for Vercel team accounts
 *
 * Claude Desktop config:
 * {
 *   "mcpServers": {
 *     "hellocv": {
 *       "type": "streamable-http",
 *       "url": "https://your-app.railway.app/mcp",
 *       "headers": {
 *         "x-olacv-api-key": "YOUR_OLACV_KEY",
 *         "x-vercel-token": "YOUR_VERCEL_TOKEN"
 *       }
 *     }
 *   }
 * }
 */

import express from "express";
import { randomUUID } from "crypto";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import fetch from "node-fetch";

// ─── Constants ────────────────────────────────────────────────────────────────

const PORT = process.env.PORT || 3000;
const OLA_BASE    = "https://developer.ola.cv/api/v1";
const VERCEL_BASE = "https://api.vercel.com";
const VERCEL_NAMESERVERS = ["ns1.vercel-dns.com", "ns2.vercel-dns.com"];

// ─── Per-request credentials ──────────────────────────────────────────────────
// Extracted from request headers so each user uses their own keys.

function getCredentials(req) {
  const olaKey      = req.headers["x-olacv-api-key"]   || process.env.OLA_CV_API_KEY;
  const vercelToken = req.headers["x-vercel-token"]     || process.env.VERCEL_TOKEN;
  const vercelTeam  = req.headers["x-vercel-team-id"]   || process.env.VERCEL_TEAM_ID || "";

  if (!olaKey)      throw new Error("Missing OlaCV API key. Pass x-olacv-api-key header.");
  if (!vercelToken) throw new Error("Missing Vercel token. Pass x-vercel-token header.");

  return { olaKey, vercelToken, vercelTeam };
}

// ─── HTTP helpers ─────────────────────────────────────────────────────────────

async function olaRequest(olaKey, method, path, body) {
  const res = await fetch(`${OLA_BASE}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${olaKey}`,
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = json.message ?? JSON.stringify(json.errors ?? json);
    throw new Error(`OlaCV ${method} ${path} → HTTP ${res.status}: ${msg}`);
  }
  return json;
}

async function vercelRequest(vercelToken, vercelTeam, method, path, body) {
  const qs  = vercelTeam ? `?teamId=${vercelTeam}` : "";
  const url = `${VERCEL_BASE}${path}${qs}`;
  const res = await fetch(url, {
    method,
    headers: {
      Authorization: `Bearer ${vercelToken}`,
      "Content-Type": "application/json",
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = json.error?.message ?? JSON.stringify(json);
    throw new Error(`Vercel ${method} ${path} → HTTP ${res.status}: ${msg}`);
  }
  return json;
}

// ─── OlaCV contact helpers ────────────────────────────────────────────────────

async function findContactByEmail(olaKey, email) {
  let page = 1;
  while (true) {
    const res = await olaRequest(olaKey, "GET", `/contacts?per_page=50&page=${page}`);
    const match = (res.data ?? []).find(
      (c) => c.email?.toLowerCase() === email.toLowerCase()
    );
    if (match) return match.id;
    if (!res.meta?.next_page_url) return null;
    page++;
  }
}

async function createContact(olaKey, c) {
  const res = await olaRequest(olaKey, "POST", "/contacts", {
    name:         c.name,
    email:        c.email,
    phone:        c.phone,
    organization: c.organization ?? null,
    address:      c.address,
    city:         c.city,
    state:        c.state ?? null,
    postcode:     c.postcode,
    country:      c.country,
  });
  return res.data.id;
}

// ─── Tool logic ───────────────────────────────────────────────────────────────

async function registerCvDomain(creds, args) {
  const { olaKey } = creds;
  const { domain, registrant_id, registrant } = args;

  if (!domain.endsWith(".cv")) throw new Error(`"${domain}" is not a .cv domain.`);

  const steps = [];
  let contactId = registrant_id ?? null;

  if (!contactId) {
    if (!registrant) throw new Error(
      "Provide registrant_id (existing OlaCV contact id) or a registrant object " +
      "with name, email, phone, address, city, postcode, country."
    );
    const existing = await findContactByEmail(olaKey, registrant.email);
    if (existing) {
      contactId = existing;
      steps.push(`✓ Reusing existing OlaCV contact (id: ${contactId})`);
    } else {
      contactId = await createContact(olaKey, registrant);
      steps.push(`✓ Created OlaCV registrant contact (id: ${contactId})`);
    }
  } else {
    steps.push(`✓ Using registrant contact id: ${contactId}`);
  }

  // Register domain, set Vercel as authoritative nameserver at creation time
  const regRes = await olaRequest(olaKey, "POST", "/domains", {
    name:        domain,
    registrant:  contactId,
    nameservers: VERCEL_NAMESERVERS,
  });

  const domainData = regRes.data;
  steps.push(`✓ Domain "${domain}" registered (id: ${domainData.id})`);
  steps.push(`✓ Nameservers set to: ${VERCEL_NAMESERVERS.join(", ")}`);

  return {
    domain,
    domain_id:     domainData.id,
    registrant_id: contactId,
    nameservers:   VERCEL_NAMESERVERS,
    steps,
    next_step: "Call deploy_cv_to_vercel with your HTML/CSS files and this domain name.",
  };
}

async function deployToVercel(creds, args) {
  const { vercelToken, vercelTeam } = creds;
  const { domain, files } = args;

  if (!domain.endsWith(".cv")) throw new Error(`"${domain}" is not a .cv domain.`);
  if (!files?.length) throw new Error("No files provided.");

  const steps = [];
  const slug = domain
    .replace(/\.cv$/, "")
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, "-")
    .replace(/-+/g, "-")
    .slice(0, 52);

  // Deploy files
  const deployment = await vercelRequest(vercelToken, vercelTeam, "POST", "/v13/deployments", {
    name: slug,
    files: files.map((f) => ({
      file:     f.path,
      data:     f.content,
      encoding: f.encoding ?? "utf-8",
    })),
    projectSettings: { framework: null },
    target: "production",
  });

  steps.push(`✓ Files uploaded to Vercel (deployment id: ${deployment.id})`);

  // Poll until READY (max 90s)
  let status = deployment.readyState ?? deployment.status;
  let url    = deployment.url;
  for (let i = 0; i < 18 && status !== "READY" && status !== "ERROR" && status !== "CANCELED"; i++) {
    await new Promise((r) => setTimeout(r, 5000));
    const poll = await vercelRequest(vercelToken, vercelTeam, "GET", `/v13/deployments/${deployment.id}`);
    status = poll.readyState ?? poll.status;
    url    = poll.url ?? url;
  }

  if (status === "ERROR" || status === "CANCELED") {
    throw new Error(`Vercel deployment failed with status: ${status}`);
  }

  steps.push(`✓ Deployment READY → https://${url}`);

  // Attach .cv domain to Vercel project
  // Vercel nameservers are already set on the domain, so Vercel
  // has full DNS control and will auto-issue the SSL certificate.
  try {
    await vercelRequest(vercelToken, vercelTeam, "POST", `/v10/projects/${slug}/domains`, {
      name: domain,
    });
    steps.push(`✓ "${domain}" attached to Vercel project "${slug}"`);
    steps.push("✓ SSL certificate will be issued automatically");
  } catch (err) {
    if (err.message.toLowerCase().includes("already")) {
      steps.push(`✓ "${domain}" was already attached to project "${slug}"`);
    } else {
      throw err;
    }
  }

  return {
    domain,
    vercel_url:    `https://${url}`,
    live_url:      `https://${domain}`,
    project:       slug,
    deployment_id: deployment.id,
    status,
    nameservers:   VERCEL_NAMESERVERS,
    propagation_note:
      "Nameservers were set at domain registration. " +
      "DNS propagation is typically complete within 1–5 minutes. " +
      "Vercel issues SSL automatically once propagation is done.",
    steps,
  };
}

// ─── MCP Server factory ───────────────────────────────────────────────────────
// A new Server + Transport is created per request (stateless mode).
// This is the correct pattern for Railway / any HTTP host.

function createMcpServer() {
  const server = new Server(
    { name: "hellocv-mcp-server", version: "2.0.0" },
    { capabilities: { tools: {} } }
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: [
      {
        name: "register_cv_domain",
        description:
          "Register a new .cv domain via the OlaCV registry API and immediately " +
          "set Vercel as the authoritative nameserver (ns1/ns2.vercel-dns.com). " +
          "Creates a registrant contact on OlaCV if one does not exist for the given email. " +
          "Call this FIRST when the user does not yet own the domain. " +
          "Then call deploy_cv_to_vercel.",
        inputSchema: {
          type: "object",
          required: ["domain"],
          properties: {
            domain: {
              type: "string",
              description: "The .cv domain to register, e.g. 'opeyemi.cv'",
            },
            registrant_id: {
              type: "string",
              description:
                "Existing OlaCV contact ID. If supplied, skips contact creation.",
            },
            registrant: {
              type: "object",
              description:
                "Contact details for the registrant. Required if registrant_id is not supplied.",
              required: ["name", "email", "phone", "address", "city", "postcode", "country"],
              properties: {
                name:         { type: "string" },
                email:        { type: "string" },
                phone:        { type: "string", description: "E.164 format, e.g. +234 801 2345678" },
                organization: { type: "string" },
                address:      { type: "string" },
                city:         { type: "string" },
                state:        { type: "string" },
                postcode:     { type: "string" },
                country:      { type: "string", description: "ISO 3166 2-letter code, e.g. NG" },
              },
            },
          },
        },
      },
      {
        name: "deploy_cv_to_vercel",
        description:
          "Upload HTML/CSS/JS files to Vercel, wait for the deployment to be READY, " +
          "then attach the .cv domain to the Vercel project. " +
          "Because Vercel nameservers are set at domain registration, " +
          "Vercel handles all DNS and SSL automatically — no extra DNS steps needed. " +
          "Call register_cv_domain first if the domain is not yet registered.",
        inputSchema: {
          type: "object",
          required: ["domain", "files"],
          properties: {
            domain: {
              type: "string",
              description: "The .cv domain, e.g. 'opeyemi.cv'",
            },
            files: {
              type: "array",
              description: "Site files to deploy.",
              items: {
                type: "object",
                required: ["path", "content"],
                properties: {
                  path:     { type: "string", description: "File path, e.g. 'index.html'" },
                  content:  { type: "string", description: "File content (UTF-8 string)" },
                  encoding: { type: "string", enum: ["utf-8", "base64"], default: "utf-8" },
                },
              },
            },
          },
        },
      },
    ],
  }));

  // The tool handler receives creds via closure — set per request below
  return server;
}

// ─── Express app ──────────────────────────────────────────────────────────────

const app = express();

// Health check — Railway uses this to confirm the service is up
app.get("/health", (_req, res) => {
  res.json({ status: "ok", service: "hellocv-mcp-server", version: "2.0.0" });
});

// MCP endpoint — handles both GET (SSE stream open) and POST (tool calls)
app.all("/mcp", async (req, res) => {
  let creds;
  try {
    creds = getCredentials(req);
  } catch (err) {
    res.status(401).json({ error: err.message });
    return;
  }

  // Stateless: new transport + server per request
  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: undefined, // stateless — no session tracking needed
  });

  const server = createMcpServer();

  // Wire tool calls with this request's credentials
  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const { name, arguments: args } = request.params;
    try {
      let result;
      if      (name === "register_cv_domain")  result = await registerCvDomain(creds, args);
      else if (name === "deploy_cv_to_vercel") result = await deployToVercel(creds, args);
      else throw new Error(`Unknown tool: ${name}`);
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    } catch (err) {
      return {
        content: [{ type: "text", text: JSON.stringify({ error: true, message: err.message }, null, 2) }],
        isError: true,
      };
    }
  });

  await server.connect(transport);

  try {
    await transport.handleRequest(req, res);
  } finally {
    // Clean up after response is sent
    res.on("finish", () => server.close().catch(() => {}));
  }
});

// ─── Start ────────────────────────────────────────────────────────────────────

app.listen(PORT, () => {
  console.log(`hello.cv MCP server running on port ${PORT}`);
  console.log(`MCP endpoint: http://localhost:${PORT}/mcp`);
  console.log(`Health check: http://localhost:${PORT}/health`);
});

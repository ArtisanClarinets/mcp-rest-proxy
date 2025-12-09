import express from "express";
import cors from "cors";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

/**
 * ==== EDIT THESE ====
 * Your stdio MCP servers launched via npx.
 * Each tool will be namespaced as: "<label>.<toolName>"
 */
const SERVERS = {
  "desktop-commander": {
    command: "npx",
    args: ["-y", "@wonderwhy-er/desktop-commander"]
  },
  "memory": {
    command: "npx",
    args: ["-y", "@modelcontextprotocol/server-memory@latest"]
  },
  "context7": {
    command: "npx",
    args: ["-y", "@upstash/context7-mcp@latest"]
  },
  "sequential-thinking": {
    command: "npx",
    args: ["-y", "@modelcontextprotocol/server-sequential-thinking"]
  },
  "critical-thinker": {
    command: "npx",
    args: ["-y", "mcp-server-actor-critic-thinking"]
  }
  // Add more here if you want
};

/**
 * Optional allowlist for safety.
 * Empty array => allow all tools.
 * Example:
 *   const ALLOWED_PREFIXES = ["memory.", "context7."];
 */
const ALLOWED_PREFIXES = [];

/** Server bind */
const PORT = process.env.PORT || 3333;
const HOST = process.env.HOST || "0.0.0.0";

const app = express();
app.use(cors());
app.use(express.json({ limit: "2mb" }));

/** Holds MCP clients by server label */
const clients = new Map();
/**
 * Tool registry:
 * fullName -> { serverLabel, tool }
 * where fullName = "<label>.<toolName>"
 */
const toolIndex = new Map();

function isAllowedTool(fullName) {
  if (ALLOWED_PREFIXES.length === 0) return true;
  return ALLOWED_PREFIXES.some((p) => fullName.startsWith(p));
}

/**
 * Start MCP servers and index tools.
 * Continues even if some servers fail.
 */
async function boot() {
  for (const [label, cfg] of Object.entries(SERVERS)) {
    console.log(`[boot] starting ${label}...`);

    try {
      const transport = new StdioClientTransport({
        command: cfg.command,
        args: cfg.args
      });

      // NOTE: v1.22+ connect signature:
      //   const client = new Client(meta);
      //   await client.connect(transport);
      const client = new Client({ name: label, version: "1.0.0" });
      await client.connect(transport);

      clients.set(label, client);

      const toolsResp = await client.listTools();
      const tools = toolsResp?.tools || [];

      for (const tool of tools) {
        const fullName = `${label}.${tool.name}`;
        toolIndex.set(fullName, { serverLabel: label, tool });
      }

      console.log(`[boot] ${label}: ${tools.length} tools indexed`);
    } catch (err) {
      console.error(`[boot] ${label} FAILED to start:`);
      console.error(err);
      console.error("Continuing without this server.\n");
    }
  }

  console.log(`[boot] total tools indexed: ${toolIndex.size}`);
}

/**
 * GET /tools
 * Lists every MCP tool this proxy can call.
 */
app.get("/tools", async (_req, res) => {
  try {
    const tools = [];
    for (const [fullName, entry] of toolIndex.entries()) {
      if (!isAllowedTool(fullName)) continue;
      tools.push({
        name: fullName,
        description: entry.tool.description ?? "",
        inputSchema: entry.tool.inputSchema ?? {}
      });
    }
    res.json({ tools });
  } catch (err) {
    res.status(500).json({ error: String(err) });
  }
});

/**
 * POST /tools/:toolName
 * Calls a tool. toolName must be fully qualified: "memory.store"
 * Body: { "arguments": { ... } }
 */
app.post("/tools/:toolName", async (req, res) => {
  const fullName = req.params.toolName;

  if (!toolIndex.has(fullName)) {
    return res.status(404).json({
      error: `Unknown tool: ${fullName}`,
      hint: "Use GET /tools to see valid tool names."
    });
  }
  if (!isAllowedTool(fullName)) {
    return res.status(403).json({ error: `Tool not allowed: ${fullName}` });
  }

  const { serverLabel, tool } = toolIndex.get(fullName);
  const client = clients.get(serverLabel);

  try {
    const args = req.body?.arguments ?? {};
    const result = await client.callTool({
      name: tool.name,
      arguments: args
    });

    res.json({
      tool: fullName,
      result
    });
  } catch (err) {
    res.status(500).json({
      tool: fullName,
      error: String(err)
    });
  }
});

/**
 * GET /health
 */
app.get("/health", (_req, res) => {
  res.json({ ok: true, tools: toolIndex.size });
});

/** Start everything */
boot().then(() => {
  app.listen(PORT, HOST, () => {
    console.log(`REST MCP proxy listening on http://${HOST}:${PORT}`);
  });
});

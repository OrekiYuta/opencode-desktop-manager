// src/plugin/server/index.ts
import { Plugin as Plugin2 } from "@opencode/plugin";

// src/github-copilot-fusion/server/index.ts
import { Model, Plugin } from "@opencode/plugin";

// src/github-copilot-fusion/server/creds.ts
var COPILOT_INTEGRATION_ID = "github-copilot";
var DEFAULT_BASE_URL = "https://api.githubcopilot.com";
var HOSTNAME_RE = /^[a-z0-9.-]+$/i;
function parseHostname(raw) {
  let url;
  try {
    url = new URL(raw.includes("://") ? raw : `https://${raw}`);
  } catch {
    return void 0;
  }
  if (url.protocol !== "https:") return void 0;
  if (url.username || url.password) return void 0;
  if (!HOSTNAME_RE.test(url.hostname)) return void 0;
  if (url.port && !/^\d{2,5}$/.test(url.port)) return void 0;
  return url.host;
}
function parseOrigin(raw) {
  let url;
  try {
    url = new URL(raw);
  } catch {
    return void 0;
  }
  if (url.protocol !== "https:") return void 0;
  if (url.username || url.password) return void 0;
  if (!HOSTNAME_RE.test(url.hostname)) return void 0;
  if (url.port && !/^\d{2,5}$/.test(url.port)) return void 0;
  return `${url.protocol}//${url.host}`;
}
function copilotBaseURLFromMetadata(metadata) {
  if (typeof metadata === "object" && metadata !== null) {
    const record2 = metadata;
    const endpoint = record2.apiEndpoint;
    if (typeof endpoint === "string" && endpoint.trim()) {
      return parseOrigin(endpoint.trim()) ?? DEFAULT_BASE_URL;
    }
    const enterprise = record2.enterpriseUrl;
    if (typeof enterprise === "string" && enterprise.trim()) {
      const host = parseHostname(enterprise.trim());
      if (!host) return DEFAULT_BASE_URL;
      return parseOrigin(`https://copilot-api.${host}`) ?? DEFAULT_BASE_URL;
    }
  }
  return DEFAULT_BASE_URL;
}
function copilotCredentialsFromCredential(credential) {
  if (!credential || credential.type !== "oauth") return void 0;
  const token = typeof credential.refresh === "string" && credential.refresh ? credential.refresh : typeof credential.access === "string" ? credential.access : void 0;
  if (!token) return void 0;
  return { token, baseURL: copilotBaseURLFromMetadata(credential.metadata) };
}
async function resolveCopilotCredentials(integration) {
  try {
    const connection = await integration.connection.active(COPILOT_INTEGRATION_ID);
    if (!connection) return void 0;
    const credential = await integration.connection.resolve(connection);
    return copilotCredentialsFromCredential(credential);
  } catch {
    return void 0;
  }
}

// src/github-copilot-fusion/server/router.ts
import { createHash } from "node:crypto";

// src/github-copilot-fusion/server/cache.ts
var LruMap = class extends Map {
  constructor(maxSize = 256) {
    super();
    this.maxSize = maxSize;
  }
  maxSize;
  get(key) {
    const value = super.get(key);
    if (value !== void 0) {
      this.delete(key);
      super.set(key, value);
    }
    return value;
  }
  set(key, value) {
    if (this.has(key)) this.delete(key);
    super.set(key, value);
    while (this.size > this.maxSize) {
      const oldest = this.keys().next().value;
      if (oldest === void 0) break;
      this.delete(oldest);
    }
    return this;
  }
};

// src/github-copilot-fusion/server/tiers.ts
var FUSION_TIERS = [
  { variant: "standard", wire: "balance", effort: "low", label: "Fusion Standard" },
  { variant: "high", wire: "hydrafusion", fallbackWire: "intelligence", effort: "high", label: "Fusion High" },
  { variant: "max", wire: "hydrafusion-max", effort: "xhigh", label: "Fusion Max" }
];
function isFusionVariant(value) {
  return value === "standard" || value === "high" || value === "max";
}
function normalizeVariant(value) {
  return isFusionVariant(value) ? value : void 0;
}
function resolveWireTier(variant, byId) {
  const spec = FUSION_TIERS.find((t) => t.variant === variant);
  if (!byId) return { wire: spec.wire, degraded: false };
  const enabled = (id) => byId[id];
  if (enabled(spec.wire)) return { wire: spec.wire, degraded: false };
  if (variant === "high" && spec.fallbackWire && enabled(spec.fallbackWire) === true) {
    return { wire: spec.fallbackWire, degraded: true };
  }
  if (enabled(spec.wire) === false) return null;
  return { wire: spec.wire, degraded: false };
}
function parseFusionMeta(payload) {
  if (typeof payload !== "object" || payload === null) return void 0;
  const tiers = payload.auto?.tiers;
  if (!Array.isArray(tiers)) return void 0;
  const byId = {};
  let fusionOffered = false;
  for (const raw of tiers) {
    if (typeof raw !== "object" || raw === null) continue;
    const tier = raw;
    if (typeof tier.id !== "string") continue;
    if (typeof tier.status?.enabled === "boolean") {
      byId[tier.id] = tier.status.enabled;
      if (tier.type === "fusion" && tier.status.enabled) fusionOffered = true;
    }
  }
  return { byId, fusionOffered };
}
var COPILOT_API_VERSION = "2026-08-01";

// src/github-copilot-fusion/server/wire.ts
function wirePath(wire) {
  switch (wire) {
    case "responses":
      return "/responses";
    case "chat":
      return "/chat/completions";
    case "messages":
      return "/v1/messages";
  }
}
function wireOfAnchor(anchor) {
  const pkg = typeof anchor.package === "string" ? anchor.package : "";
  if (pkg.includes("providers/anthropic") || pkg.includes("@ai-sdk/anthropic")) return "messages";
  const endpoint = anchor.settings?.endpoint;
  if (endpoint === "responses" || endpoint === "chat" || endpoint === "messages") {
    return endpoint;
  }
  const id = typeof anchor.modelID === "string" ? anchor.modelID : "";
  if (/^(mai-|grok-)/.test(id)) return "responses";
  const gpt = /^gpt-(\d+)/.exec(id);
  if (gpt && Number(gpt[1]) >= 5 && !id.startsWith("gpt-5-mini")) return "responses";
  return "chat";
}

// src/github-copilot-fusion/server/auto.ts
var ONE_HOUR_MS = 60 * 6e4;
var META_TTL_MS = 6e4;
var MAX_EXPIRY_MS = 25 * 60 * 6e4;
function endpointsInclude(endpoints, wire) {
  if (!Array.isArray(endpoints)) return null;
  const list = endpoints.filter((e) => typeof e === "string");
  if (list.length === 0) return null;
  const path = wirePath(wire);
  if (list.includes(path)) return true;
  if (wire === "messages" && list.some((e) => e.endsWith("/messages"))) return true;
  return false;
}
function parseAutoResponse(data, now) {
  if (typeof data !== "object" || data === null) return void 0;
  const record2 = data;
  const sessionToken = typeof record2.session_token === "string" ? record2.session_token.trim() : "";
  const selected = record2.selected_model ?? {};
  const modelId = typeof selected.id === "string" ? selected.id.trim() : "";
  if (!sessionToken || !modelId) return void 0;
  const rawSec = typeof record2.expires_at === "number" && Number.isFinite(record2.expires_at) ? record2.expires_at : null;
  const expiresAtMs = rawSec === null ? now + 24 * 3600 * 1e3 : Math.min(rawSec * 1e3, now + MAX_EXPIRY_MS);
  const input = selected.capabilities?.input;
  const vision = Array.isArray(input) ? input.includes("image") || input.includes("image_url") : null;
  return {
    modelId,
    sessionToken,
    expiresAtMs,
    endpoints: selected.supported_endpoints,
    vision,
    hydraScores: record2.hydra_scores,
    discountedCosts: record2.discounted_costs
  };
}
var CopilotClient = class {
  constructor(options = {}) {
    this.options = options;
  }
  options;
  get fetchImpl() {
    return this.options.fetchImpl ?? ((input, init) => globalThis.fetch(input, init));
  }
  get now() {
    return this.options.now?.() ?? Date.now();
  }
  get timeoutMs() {
    return this.options.timeoutMs ?? 5e3;
  }
  /**
   * Retry transient connect/TLS failures. Some networks (and Bun's fetch)
   * regularly drop the first connection to the Copilot API; one retry usually
   * succeeds where the first attempt times out.
   */
  async requestWithRetry(url, init, attempts = 3) {
    let last;
    for (let attempt = 0; attempt < attempts; attempt++) {
      try {
        return await this.fetchImpl(url, { ...init, signal: AbortSignal.timeout(this.timeoutMs) });
      } catch (error) {
        last = error;
        if (attempt < attempts - 1) await new Promise((resolve) => setTimeout(resolve, 1e3 * (attempt + 1)));
      }
    }
    throw last;
  }
  async postJson(url, token, body) {
    let response;
    try {
      response = await this.requestWithRetry(url, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
          "X-GitHub-Api-Version": COPILOT_API_VERSION
        },
        body: JSON.stringify(body)
      });
    } catch (error) {
      return { ok: false, reason: `network error: ${describeError(error)}`, code: "network" };
    }
    if (!response.ok) {
      return { ok: false, reason: `HTTP ${response.status}`, code: `http_${response.status}` };
    }
    try {
      return { ok: true, data: await response.json() };
    } catch {
      return { ok: false, reason: "response was not JSON", code: "bad_json" };
    }
  }
  async getJson(url, token) {
    try {
      const response = await this.requestWithRetry(url, {
        headers: {
          Authorization: `Bearer ${token}`,
          "X-GitHub-Api-Version": COPILOT_API_VERSION
        }
      });
      if (!response.ok) return void 0;
      return await response.json();
    } catch {
      return void 0;
    }
  }
  /** Route a prompt via /auto. Never throws. */
  async selectModel(input) {
    const payload = {
      prompt: input.prompt.trim() === "" ? "Continue." : input.prompt,
      tier: input.tier,
      multi_turn: { routing_intent: "anchor", turns_since_anchor: input.turnsSinceAnchor }
    };
    if (input.hasImage) payload.has_image = true;
    const result = await this.postJson(`${input.baseURL}/auto`, input.token, payload);
    if (!result.ok) return result;
    const parsed = parseAutoResponse(result.data, this.now);
    if (!parsed) return { ok: false, reason: "response missing session_token or selected_model.id", code: "bad_shape" };
    return { ok: true, auto: parsed };
  }
  metaCache;
  catalogCache;
  /** GET /meta (cached briefly, keyed by host). Undefined on failure. */
  async getMeta(baseURL, token) {
    if (this.metaCache && this.now - this.metaCache.at < META_TTL_MS && this.metaCache.baseURL === baseURL) {
      return this.metaCache.value;
    }
    const value = await this.getJson(`${baseURL}/meta`, token).then(parseFusionMeta);
    this.metaCache = { value, at: this.now, baseURL };
    return value;
  }
  /** GET /models (cached an hour, keyed by host). Empty map on failure. */
  async getCatalog(baseURL, token) {
    if (this.catalogCache && this.now - this.catalogCache.at < ONE_HOUR_MS && this.catalogCache.baseURL === baseURL) {
      return this.catalogCache.value;
    }
    const value = /* @__PURE__ */ new Map();
    const payload = await this.getJson(`${baseURL}/models`, token);
    if (Array.isArray(payload?.data)) {
      for (const raw of payload.data) {
        if (typeof raw !== "object" || raw === null) continue;
        const item = raw;
        if (typeof item.id !== "string") continue;
        const endpoints = Array.isArray(item.supported_endpoints) ? item.supported_endpoints.filter((e) => typeof e === "string") : null;
        value.set(item.id, endpoints);
      }
    }
    this.catalogCache = { value, at: this.now, baseURL };
    return value;
  }
  /** true / false / null when unknown. */
  async supportsWire(baseURL, token, modelId, wire, endpointsFromAuto) {
    const direct = endpointsInclude(endpointsFromAuto, wire);
    if (direct !== null) return direct;
    const catalog = await this.getCatalog(baseURL, token);
    return endpointsInclude(catalog.get(modelId) ?? null, wire);
  }
};
function describeError(error) {
  if (error instanceof Error) return error.message;
  return String(error);
}

// src/github-copilot-fusion/server/router.ts
var FIVE_MINUTES_MS = 5 * 6e4;
function hashPrompt(text) {
  try {
    return createHash("sha256").update(text).digest("hex");
  } catch {
    return void 0;
  }
}
function credsKey(token, baseURL) {
  return createHash("sha256").update(`${token} ${baseURL}`).digest("hex").slice(0, 16);
}
var FusionRouter = class _FusionRouter {
  constructor(options = {}) {
    this.options = options;
    this.client = new CopilotClient({ fetchImpl: options.fetchImpl, timeoutMs: options.timeoutMs, now: options.now });
  }
  options;
  cache = new LruMap(256);
  inflight = /* @__PURE__ */ new Map();
  client;
  get now() {
    return this.options.now?.() ?? Date.now();
  }
  get skewMs() {
    return this.options.skewMs ?? FIVE_MINUTES_MS;
  }
  log(...args) {
    this.options.log?.(...args);
  }
  /** Access to /meta for setup-time variant gating. */
  getMeta(baseURL, token) {
    return this.client.getMeta(baseURL, token);
  }
  static SEP = "\0";
  static key(credsKey2, sessionID, variant, route, text) {
    const SEP = _FusionRouter.SEP;
    if (route === "prompt") {
      const hash = hashPrompt(text);
      return hash ? [credsKey2, sessionID, variant, hash].join(SEP) : void 0;
    }
    return [credsKey2, sessionID, variant].join(SEP);
  }
  /** Drop every cached route for a session (used after compaction). */
  invalidateSession(sessionID, creds) {
    const SEP = _FusionRouter.SEP;
    if (creds) {
      const prefix = [creds, sessionID].join(SEP) + SEP;
      for (const key of [...this.cache.keys()]) {
        if (key.startsWith(prefix)) this.cache.delete(key);
      }
      return;
    }
    const needle = `${SEP}${sessionID}${SEP}`;
    for (const key of [...this.cache.keys()]) {
      if (key.includes(needle)) this.cache.delete(key);
    }
  }
  static isFresh(entry, now, skewMs) {
    return entry.expiresAtMs - now > skewMs;
  }
  /**
   * Route a prompt. Non-throwing: failures are reported as
   * `{ ok: false, reason }` so callers degrade to the anchor. Concurrent
   * turns for the same key share one /auto call.
   */
  async route(request3) {
    const { credsKey: k, sessionID, variant, text, route } = request3;
    const key = _FusionRouter.key(k, sessionID, variant, route, text);
    if (key === void 0) {
      return this.routeFresh(request3, void 0);
    }
    const pending = this.inflight.get(key);
    if (pending) return pending;
    const promise = this.routePinned(request3, key).finally(() => this.inflight.delete(key));
    this.inflight.set(key, promise);
    return promise;
  }
  async routePinned(request3, key) {
    const cached = this.cache.get(key);
    if (cached && _FusionRouter.isFresh(cached, this.now, this.skewMs)) {
      if (!request3.image || cached.vision !== false) {
        cached.turns += 1;
        return { ok: true, entry: cached };
      }
      this.log(`fusion: re-routing ${key} - image prompt vs pinned model without vision support`);
      this.cache.delete(key);
      const result = await this.routeFresh(request3, void 0);
      return result;
    }
    return this.routeFresh(request3, cached);
  }
  async routeFresh(request3, cached) {
    const { baseURL, token, sessionID, variant, tier, text, image, route } = request3;
    const previousTurns = cached?.turns ?? 0;
    const result = await this.client.selectModel({
      baseURL,
      token,
      prompt: text,
      hasImage: image,
      tier,
      turnsSinceAnchor: previousTurns
    });
    if (!result.ok) return this.previousOrFail(cached, result.reason, result.code);
    const auto = result.auto;
    if (image && auto.vision === false) {
      this.log(`fusion: picked ${auto.modelId} but prompt carries an image; falling back to anchor`);
      return { ok: false, reason: `fusion picked ${auto.modelId} without vision support`, code: "no_vision" };
    }
    const allowed = await this.client.supportsWire(baseURL, token, auto.modelId, request3.wire, auto.endpoints);
    if (allowed === false) {
      return this.previousOrFail(cached, `selected model ${auto.modelId} does not serve ${request3.wire} wire`, "wrong_wire");
    }
    if (this.options.log) {
      this.log(
        `fusion /auto picked ${auto.modelId}${auto.hydraScores ? `; hydra_scores=${JSON.stringify(auto.hydraScores)}` : ""}${auto.discountedCosts ? `; discounted_costs=${JSON.stringify(auto.discountedCosts)}` : ""}`
      );
    }
    const entry = {
      modelId: auto.modelId,
      sessionToken: auto.sessionToken,
      expiresAtMs: auto.expiresAtMs,
      vision: auto.vision,
      turns: previousTurns + 1
    };
    const key = _FusionRouter.key(request3.credsKey, sessionID, variant, route, text);
    if (key !== void 0) this.cache.set(key, entry);
    return { ok: true, entry };
  }
  /** Reuse the previous route while it is still valid; otherwise fail. */
  previousOrFail(cached, reason, code) {
    if (cached && _FusionRouter.isFresh(cached, this.now, this.skewMs)) {
      this.log(`fusion: /auto unavailable (${reason}); reusing previous route to ${cached.modelId}`);
      return { ok: true, entry: cached };
    }
    this.log(`fusion: route unavailable (${reason})`);
    return code ? { ok: false, reason, code } : { ok: false, reason };
  }
};

// src/github-copilot-fusion/server/prompt.ts
var IMAGE_PART_TYPES = /* @__PURE__ */ new Set(["input_image", "image_url", "image"]);
function textFromContentPart(part) {
  if (typeof part !== "object" || part === null) return "";
  const p = part;
  if (typeof p.text === "string") return p.text;
  if (typeof p.text?.value === "string") {
    return p.text.value;
  }
  if (typeof p.input_text === "string") return p.input_text;
  if (typeof p.value === "string") return p.value;
  return "";
}
function contentHasImage(part) {
  if (typeof part !== "object" || part === null) return void 0;
  const type = part.type;
  return typeof type === "string" && IMAGE_PART_TYPES.has(type) ? true : void 0;
}
function readContent(content) {
  if (typeof content === "string") return { text: content, image: false };
  if (!Array.isArray(content)) return { text: "", image: false };
  let text = "";
  let image = false;
  for (const part of content) {
    const imageFlag = contentHasImage(part);
    if (imageFlag) {
      image = true;
      continue;
    }
    const t = textFromContentPart(part);
    if (t) text += (text ? " " : "") + t;
  }
  return { text: text.trim(), image };
}
function fromResponsesInput(input) {
  if (typeof input === "string") return { text: input, image: false };
  if (!Array.isArray(input)) return void 0;
  for (let i = input.length - 1; i >= 0; i--) {
    const item = input[i];
    if (typeof item !== "object" || item === null) continue;
    const role = item.role;
    if (role !== "user") continue;
    return readContent(item.content);
  }
  return void 0;
}
function fromChatMessages(messages) {
  if (!Array.isArray(messages)) return void 0;
  for (let i = messages.length - 1; i >= 0; i--) {
    const msg = messages[i];
    if (typeof msg !== "object" || msg === null) continue;
    if (msg.role !== "user") continue;
    return readContent(msg.content);
  }
  return void 0;
}
function extractPromptFromBody(body) {
  if (typeof body !== "object" || body === null) return null;
  const record2 = body;
  const fromInput = fromResponsesInput(record2.input);
  if (fromInput) return fromInput;
  const fromMessages = fromChatMessages(record2.messages);
  if (fromMessages) return fromMessages;
  return null;
}

// src/github-copilot-fusion/server/rewrite.ts
async function rewriteRequest(original, options) {
  let parsed = options.body;
  if (parsed === void 0) {
    try {
      parsed = await original.clone().json();
    } catch {
      return { ok: false, reason: "request body was not JSON" };
    }
  }
  if (typeof parsed !== "object" || parsed === null) {
    return { ok: false, reason: "request body was not a JSON object" };
  }
  const next = { ...parsed, model: options.modelId };
  if (options.stripTemperature !== false) delete next.temperature;
  const headers = new Headers(original.headers);
  headers.delete("content-length");
  try {
    headers.set("Copilot-Session-Token", options.sessionToken);
  } catch {
    return { ok: false, reason: "session token contains invalid header characters" };
  }
  return {
    ok: true,
    modelId: options.modelId,
    request: new Request(original, { headers, body: JSON.stringify(next), signal: original.signal })
  };
}

// src/github-copilot-fusion/server/options.ts
var DEFAULTS = {
  route: "conversation",
  stripTemperature: true,
  timeoutMs: 5e3,
  skewMs: 5 * 6e4,
  debug: false
};
var DEFAULT_FUSION_OPTIONS = { anchorModel: void 0, ...DEFAULTS };
function pickString(record2, key) {
  const value = record2[key];
  return typeof value === "string" && value.trim() ? value.trim() : void 0;
}
function pickBoolean(record2, key, fallback) {
  const value = record2[key];
  return typeof value === "boolean" ? value : fallback;
}
function pickNumber(record2, key, fallback, min, max) {
  const value = record2[key];
  return typeof value === "number" && Number.isFinite(value) && value >= min && value <= max ? Math.floor(value) : fallback;
}
function parseFusionOptions(raw) {
  const record2 = typeof raw === "object" && raw !== null ? raw : {};
  return {
    anchorModel: pickString(record2, "anchorModel"),
    route: pickString(record2, "route") === "prompt" ? "prompt" : "conversation",
    stripTemperature: pickBoolean(record2, "stripTemperature", DEFAULTS.stripTemperature),
    timeoutMs: pickNumber(record2, "timeoutMs", DEFAULTS.timeoutMs, 500, 6e4),
    skewMs: pickNumber(record2, "skewMs", DEFAULTS.skewMs, 0, 24 * 60 * 6e4),
    debug: pickBoolean(record2, "debug", DEFAULTS.debug) || process.env.FUSION_DEBUG === "1"
  };
}

// src/github-copilot-fusion/server/sanitize.ts
import { createHash as createHash2 } from "node:crypto";
function sanitizeCallIds(body) {
  let changed = false;
  const idMap = /* @__PURE__ */ new Map();
  function getShortId(id) {
    let shortId = idMap.get(id);
    if (!shortId) {
      const hash = createHash2("sha256").update(id).digest("hex").slice(0, 40);
      shortId = `call_${hash}`;
      idMap.set(id, shortId);
    }
    return shortId;
  }
  function cleanString(val) {
    if (val.length > 64) {
      changed = true;
      return getShortId(val);
    }
    return val;
  }
  function walk(node) {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) {
      for (const item of node) {
        walk(item);
      }
      return;
    }
    const record2 = node;
    for (const [key, val] of Object.entries(record2)) {
      if (typeof val === "string") {
        if (key === "call_id" || key === "tool_call_id") {
          record2[key] = cleanString(val);
        } else if (key === "id" && val.length > 64 && (val.startsWith("call_") || record2.type === "function_call" || record2.type === "tool_call" || record2.type === "function")) {
          record2[key] = cleanString(val);
        }
      } else if (typeof val === "object" && val !== null) {
        walk(val);
      }
    }
  }
  walk(body);
  return changed;
}

// src/github-copilot-fusion/server/index.ts
var PROVIDER_ID = "github-copilot";
var MODEL_ID = "fusion";
var PREFERRED_ANCHORS = ["gpt-6-luna", "gpt-6.1-sol", "gpt-6-terra", "gpt-6-astra", "gpt-6-sol", "gpt-5.4", "gpt-5.3-codex"];
var createFusionPlugin = (blockDirect = () => false) => Plugin.define({
  id: "opencode-desktop-manager",
  async setup(ctx) {
    const options = parseFusionOptions(ctx.options);
    const debug = (...args) => {
      if (options.debug) console.error("[copilot-fusion]", ...args);
    };
    const warn = (...args) => console.error("[copilot-fusion] warn:", ...args);
    const once = /* @__PURE__ */ new Set();
    const warnOnce = (key, ...args) => {
      if (once.has(key)) return;
      once.add(key);
      warn(...args);
    };
    const router = new FusionRouter({
      timeoutMs: options.timeoutMs,
      skewMs: options.skewMs,
      log: debug,
      // These requests bypass OpenCode's session HTTP hooks. Check for every
      // attempt, including /meta, /auto, /models and retries.
      fetchImpl: async (input, init) => {
        if (await blockDirect()) throw new Error("Copilot Fusion direct requests are disabled by Provider Proxy");
        return globalThis.fetch(input, init);
      }
    });
    const state2 = {};
    const getCreds = async () => {
      const cached = state2.creds;
      if (cached) {
        const ttl = cached.value ? 3e4 : 5e3;
        if (Date.now() - cached.at < ttl) return cached.value;
      }
      const value = await resolveCopilotCredentials(ctx.integration);
      state2.creds = {
        value,
        at: Date.now(),
        key: value ? credsKey(value.token, value.baseURL) : void 0
      };
      return value;
    };
    const getMetaById = async () => {
      if (state2.metaById) return state2.metaById;
      const creds = await getCreds();
      if (!creds) return void 0;
      const meta = await router.getMeta(creds.baseURL, creds.token);
      state2.metaById = meta?.byId;
      return state2.metaById;
    };
    const credsAtSetup = await getCreds();
    if (credsAtSetup && !await blockDirect()) {
      const meta = await router.getMeta(credsAtSetup.baseURL, credsAtSetup.token);
      state2.metaById = meta?.byId;
      if (meta && !meta.fusionOffered) {
        warn(
          "no enabled Fusion (type:fusion) tiers reported by /meta \u2014 this account or organization may not have Fusion enabled (check your plan and org policy). Standard uses classic Auto `balance`; High can fall back to classic Auto `intelligence`."
        );
      }
      if (!meta) {
        warnOnce("meta-unreachable", "could not verify Fusion availability from /meta \u2014 registering all variants optimistically");
      }
    } else {
      debug("github-copilot is not connected yet; connect it (/connect) to enable Fusion routing");
    }
    const metaById = state2.metaById;
    const fusionUnknown = !metaById;
    const tierEnabled = (id) => metaById?.[id] === true;
    const variantSpecs = FUSION_TIERS.filter((spec) => {
      if (spec.variant === "standard") return true;
      if (spec.variant === "max") return fusionUnknown || tierEnabled("hydrafusion-max");
      if (fusionUnknown) return true;
      if (tierEnabled("hydrafusion")) return true;
      if (tierEnabled("intelligence")) {
        warn("Fusion High (hydrafusion) not offered \u2014 variant 'high' will route via classic Auto tier 'intelligence' (no Fusion discount).");
        return true;
      }
      return false;
    });
    await ctx.model.transform((editor) => {
      const provider = PROVIDER_ID;
      let anchor = options.anchorModel ? editor.get(provider, options.anchorModel) : void 0;
      if (options.anchorModel && anchor && anchor.enabled === false) {
        warn(`anchorModel '${options.anchorModel}' is disabled in provider '${provider}' \u2014 falling back to defaults`);
        anchor = void 0;
      }
      if (options.anchorModel && !anchor) {
        warn(`anchorModel '${options.anchorModel}' not found in provider '${provider}' \u2014 falling back to defaults`);
      }
      if (!anchor) {
        for (const candidate of PREFERRED_ANCHORS) {
          const found = editor.get(provider, candidate);
          if (found && found.enabled !== false) {
            anchor = found;
            break;
          }
        }
      }
      if (!anchor) {
        const list = editor.list(provider).filter((model2) => model2.enabled !== false);
        anchor = list.find((model2) => /^gpt-/.test(model2.id)) ?? list[0];
      }
      if (!anchor) {
        warn("no enabled models found in provider 'github-copilot' \u2014 is Copilot connected? skipping fusion registration");
        return;
      }
      state2.anchorWire = wireOfAnchor(anchor);
      debug(`fusion anchor: ${anchor.id} (modelID=${anchor.modelID}, package=${anchor.package}, wire=${state2.anchorWire})`);
      const effortSetting = (effort) => state2.anchorWire === "responses" ? { reasoningEffort: effort, reasoningSummary: "auto", include: ["reasoning.encrypted_content"] } : { reasoningEffort: effort };
      editor.update(provider, MODEL_ID, (model2) => {
        const cloned = structuredClone(anchor);
        Object.assign(model2, cloned, {
          id: MODEL_ID,
          providerID: provider,
          modelID: anchor.modelID,
          // unmodified requests stay valid anchor calls
          name: "Copilot Fusion",
          family: "github-copilot-fusion",
          enabled: true,
          variants: variantSpecs.map((spec) => ({
            id: Model.VariantID.make(spec.variant),
            settings: effortSetting(spec.effort)
          }))
        });
      });
    });
    await ctx.session.hook(
      "compaction",
      (event) => {
        router.invalidateSession(event.sessionID, state2.creds?.key ?? "");
        debug(`compaction: invalidated fusion routes for session ${event.sessionID}`);
      },
      { providerID: PROVIDER_ID }
    );
    if (options.debug) {
      await ctx.session.hook(
        "http.response",
        (event) => {
          if (event.model.id !== MODEL_ID || event.model.providerID !== PROVIDER_ID) return;
          event.response.headers.forEach((_value, name) => {
            if (/copilot|fusion|hydra|^x-github|model/i.test(name)) {
              debug(`fusion response header ${name}`);
            }
          });
        },
        { providerID: PROVIDER_ID }
      );
    }
    await ctx.session.hook(
      "http.request",
      async (event) => {
        const isFusion = event.model.providerID === PROVIDER_ID && event.model.id === MODEL_ID;
        const assertAllowed = async () => {
          if (isFusion && await blockDirect()) throw new Error("Copilot Fusion is unavailable while GitHub Copilot uses Provider Proxy; choose another model or disable its proxy");
        };
        await assertAllowed();
        try {
          if (event.model.providerID !== PROVIDER_ID) return;
          const cloned = await event.request.clone().json().catch(() => void 0);
          await assertAllowed();
          if (typeof cloned !== "object" || cloned === null) {
            debug("copilot: request body was not JSON \u2014 leaving request unchanged");
            return;
          }
          const callIdsSanitized = sanitizeCallIds(cloned);
          if (callIdsSanitized) {
            debug("copilot: sanitized call_ids (>64 chars) from previous session turns");
          }
          const applySanitizedFallback = () => {
            if (callIdsSanitized) {
              const headers = new Headers(event.request.headers);
              headers.delete("content-length");
              event.request = new Request(event.request, {
                headers,
                body: JSON.stringify(cloned),
                signal: event.request.signal
              });
            }
          };
          if (event.model.id !== MODEL_ID) {
            applySanitizedFallback();
            return;
          }
          if (event.kind === "title" || event.kind === "generate" || event.kind === "compaction") {
            applySanitizedFallback();
            return;
          }
          const creds = await getCreds();
          await assertAllowed();
          if (!creds) {
            warnOnce(
              "creds-missing",
              "github-copilot is not connected \u2014 fusion routing disabled; requests use the anchor model. Connect it and restart."
            );
            applySanitizedFallback();
            return;
          }
          const credsK = state2.creds?.key ?? credsKey(creds.token, creds.baseURL);
          if (!state2.anchorWire) {
            debug("fusion: anchor wire unresolved \u2014 leaving request unchanged");
            applySanitizedFallback();
            return;
          }
          const prompt = extractPromptFromBody(cloned);
          if (!prompt || !prompt.text.trim() && !prompt.image) {
            debug("fusion: no user prompt found in request body \u2014 leaving request unchanged");
            applySanitizedFallback();
            return;
          }
          const variant = normalizeVariant(event.model.variant);
          if (variant === void 0) {
            warnOnce("variant-unknown", `unrecognized variant '${String(event.model.variant)}' \u2014 using 'standard'`);
          }
          const normalized = variant ?? "standard";
          const metaByIdLazy = state2.metaById ?? await getMetaById();
          await assertAllowed();
          const resolved = resolveWireTier(normalized, metaByIdLazy);
          if (!resolved) {
            warnOnce(
              `variant-disabled-${normalized}`,
              `Copilot Fusion tier '${normalized}' is not enabled for this account \u2014 using the anchor model for this turn.`
            );
            applySanitizedFallback();
            return;
          }
          const result = await router.route({
            baseURL: creds.baseURL,
            token: creds.token,
            credsKey: credsK,
            sessionID: event.sessionID,
            variant: normalized,
            wire: state2.anchorWire,
            tier: resolved.wire,
            text: prompt.text,
            image: prompt.image,
            route: options.route
          });
          if (!result.ok) {
            if (result.code === "http_401" || result.code === "http_403") {
              state2.creds = void 0;
            }
            warnOnce(`route-fallback-${result.code ?? "unknown"}`, `fusion route unavailable (${result.reason}) \u2014 using the anchor model for this turn`);
            applySanitizedFallback();
            return;
          }
          const entry = result.entry;
          const rewritten = await rewriteRequest(event.request, {
            modelId: entry.modelId,
            sessionToken: entry.sessionToken,
            stripTemperature: options.stripTemperature,
            body: cloned
          });
          if (!rewritten.ok) {
            warnOnce("rewrite-failed", `fusion: could not rewrite request (${rewritten.reason}) \u2014 using the anchor model for this turn`);
            applySanitizedFallback();
            return;
          }
          event.request = rewritten.request;
          debug(`fusion: ${normalized} -> ${entry.modelId}${resolved.degraded ? " (degraded: classic Auto tier)" : ""}`);
        } catch (error) {
          await assertAllowed();
          warnOnce(
            "unexpected-fusion-error",
            `unexpected error in fusion routing \u2014 using the anchor model for this turn: ${error instanceof Error ? error.message : String(error)}`
          );
        } finally {
          await assertAllowed();
        }
      },
      { providerID: PROVIDER_ID }
    );
  }
});
async function setupCopilotFusionServer(ctx, blockDirect) {
  const teardown = await createFusionPlugin(blockDirect).setup(ctx);
  return typeof teardown === "function" ? teardown : async () => {
  };
}

// src/github-copilot-usage/server/rpc.ts
import { Rpc } from "@opencode/plugin/rpc";
var nullableNumber = { type: ["number", "null"] };
var nullableBoolean = { type: ["boolean", "null"] };
var nullableString = { type: ["string", "null"] };
var quota = {
  anyOf: [
    { type: "null" },
    {
      type: "object",
      properties: {
        entitlement: nullableNumber,
        remaining: nullableNumber,
        percentRemaining: nullableNumber,
        unlimited: nullableBoolean,
        overageCount: nullableNumber,
        overagePermitted: nullableBoolean,
        creditsUsed: nullableNumber,
        timestampUtc: nullableString,
        tokenBasedBilling: nullableBoolean,
        hasQuota: nullableBoolean
      },
      required: ["entitlement", "remaining", "percentRemaining", "unlimited", "overageCount", "overagePermitted", "creditsUsed", "timestampUtc", "tokenBasedBilling", "hasQuota"],
      additionalProperties: false
    }
  ]
};
var UsageRpc = Rpc.define({
  id: "copilot-usage",
  events: {},
  methods: {
    get: {
      input: {
        type: "object",
        properties: { refresh: { type: "boolean" } },
        required: ["refresh"],
        additionalProperties: false
      },
      output: {
        type: "object",
        properties: {
          status: { type: "string", enum: ["ok", "not_authenticated", "unauthorized", "forbidden", "network_error", "invalid_response", "rate_limited"] },
          data: {
            anyOf: [
              { type: "null" },
              {
                type: "object",
                properties: {
                  login: nullableString,
                  loginStatus: { type: "string", enum: ["ok", "unauthorized", "forbidden", "rate_limited", "network_error", "invalid_response"] },
                  plan: nullableString,
                  resetDate: nullableString,
                  tokenBasedBilling: nullableBoolean,
                  quotas: {
                    type: "object",
                    properties: { chat: quota, completions: quota, premiumInteractions: quota },
                    required: ["chat", "completions", "premiumInteractions"],
                    additionalProperties: false
                  }
                },
                required: ["login", "loginStatus", "plan", "resetDate", "tokenBasedBilling", "quotas"],
                additionalProperties: false
              }
            ]
          },
          stale: { type: "boolean" },
          fetchedAt: nullableNumber,
          retryAfter: nullableNumber
        },
        required: ["status", "data", "stale", "fetchedAt", "retryAfter"],
        additionalProperties: false
      }
    }
  }
});

// src/github-copilot-usage/server/service.ts
import { createHash as createHash3 } from "node:crypto";
var CACHE_MS = 6e4;
var REFRESH_INTERVAL_MS = 15e3;
var SNAPSHOT_MAX_AGE_MS = 36e5;
var TIMEOUT_MS = 8e3;
function record(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value : null;
}
function number(value) {
  if (typeof value === "number") return Number.isFinite(value) && value >= 0 ? value : null;
  if (typeof value !== "string" || !/^\d+(?:\.\d+)?$/.test(value)) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}
function timestamp(value) {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(value) && Number.isFinite(Date.parse(value)) ? value : null;
}
function boolean(value) {
  return typeof value === "boolean" ? value : null;
}
function quota2(value) {
  const item = record(value);
  if (!item) return null;
  const percentRemaining = number(item.percent_remaining);
  return {
    entitlement: number(item.entitlement),
    remaining: number(item.quota_remaining),
    percentRemaining: percentRemaining !== null && percentRemaining <= 100 ? percentRemaining : null,
    unlimited: boolean(item.unlimited),
    overageCount: number(item.overage_count),
    overagePermitted: boolean(item.overage_permitted),
    creditsUsed: number(item.credits_used),
    timestampUtc: timestamp(item.timestamp_utc),
    tokenBasedBilling: boolean(item.token_based_billing),
    hasQuota: boolean(item.has_quota)
  };
}
function parseUsage(value) {
  const root = record(value);
  if (!root || !("quota_snapshots" in root || "copilot_plan" in root || "quota_reset_date_utc" in root)) return null;
  if (root.quota_snapshots != null && !record(root.quota_snapshots)) return null;
  const snapshots = record(root.quota_snapshots);
  const plan = typeof root.copilot_plan === "string" && /^[a-z0-9_-]{1,80}$/i.test(root.copilot_plan) ? root.copilot_plan : null;
  const resetDate = timestamp(root.quota_reset_date_utc);
  return {
    plan,
    resetDate,
    tokenBasedBilling: boolean(root.token_based_billing),
    quotas: { chat: quota2(snapshots?.chat), completions: quota2(snapshots?.completions), premiumInteractions: quota2(snapshots?.premium_interactions) }
  };
}
function parseLogin(value) {
  const login = record(value)?.login;
  return typeof login === "string" && login.length <= 39 && /^[a-z0-9]+(?:-[a-z0-9]+)*(?:_[a-z0-9]{3,8})?$/i.test(login) ? login : null;
}
var UsageService = class {
  cache;
  integration;
  fetcher;
  now;
  constructor(integration, fetcher = fetch, now = Date.now) {
    this.integration = integration;
    this.fetcher = fetcher;
    this.now = now;
  }
  async identity() {
    try {
      const connection = await this.integration.connection.active("github-copilot");
      if (!connection) return void 0;
      const credential = await this.integration.connection.resolve(connection);
      if (!credential || credential.type !== "oauth") return void 0;
      const access = typeof credential.access === "string" && credential.access ? credential.access : void 0;
      const refresh = typeof credential.refresh === "string" && credential.refresh ? credential.refresh : void 0;
      const usageToken = refresh ?? access;
      if (!usageToken) return void 0;
      const profileToken = access ?? usageToken;
      const info = record(connection);
      const id = typeof info?.id === "string" ? info.id : "";
      const key = createHash3("sha256").update(JSON.stringify([id, usageToken, profileToken])).digest("hex");
      return { key, usageToken, profileToken };
    } catch {
      return void 0;
    }
  }
  result(cache, status, stale, retryAfter = null) {
    const snapshotTime = cache.data?.quotas.premiumInteractions?.timestampUtc;
    const snapshotStale = snapshotTime != null && this.now() - Date.parse(snapshotTime) > SNAPSHOT_MAX_AGE_MS;
    return { status, data: cache.data, stale: cache.data !== null && (stale || snapshotStale), fetchedAt: cache.fetchedAt, retryAfter };
  }
  async get(input) {
    return this.getCurrent(input, 0);
  }
  async getCurrent(input, changes) {
    const identity = await this.identity();
    if (!identity) {
      this.cache = void 0;
      return { status: "not_authenticated", data: null, stale: false, fetchedAt: null, retryAfter: null };
    }
    if (!this.cache || this.cache.key !== identity.key) {
      this.cache = { key: identity.key, data: null, fetchedAt: null, lastAttempt: null, retryAfter: null, lastStatus: "network_error" };
    }
    const cache = this.cache;
    let result;
    const now = this.now();
    if (cache.inFlight) {
      result = await cache.inFlight;
    } else if (cache.retryAfter !== null && now < cache.retryAfter) {
      result = this.result(cache, input.refresh ? "rate_limited" : cache.lastStatus, cache.lastStatus !== "ok", cache.retryAfter);
    } else if (!input.refresh && cache.data && cache.fetchedAt !== null && now - cache.fetchedAt < CACHE_MS && cache.lastStatus === "ok") {
      result = this.result(cache, "ok", false);
    } else {
      cache.lastAttempt = now;
      cache.retryAfter = now + REFRESH_INTERVAL_MS;
      const pending = this.fetchUsage(cache, identity);
      cache.inFlight = pending;
      try {
        result = await pending;
      } finally {
        if (cache.inFlight === pending) cache.inFlight = void 0;
      }
    }
    const current = await this.identity();
    if (!current || current.key !== identity.key || this.cache !== cache) {
      if (changes < 2) return this.getCurrent({ refresh: false }, changes + 1);
      this.cache = void 0;
      return { status: "not_authenticated", data: null, stale: false, fetchedAt: null, retryAfter: null };
    }
    return result;
  }
  request(path, token) {
    return this.fetcher(`https://api.github.com${path}`, {
      method: "GET",
      redirect: "error",
      signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "opencode-copilot-usage" }
    });
  }
  async fetchLogin(identity) {
    const failure = (loginStatus) => ({ login: null, loginStatus });
    try {
      const response = await this.request("/user", identity.profileToken);
      if (response.status === 401) return failure("unauthorized");
      if (response.status === 429 || response.status === 403 && (response.headers.get("x-ratelimit-remaining") === "0" || response.headers.has("retry-after"))) return failure("rate_limited");
      if (response.status === 403) return failure("forbidden");
      if (!response.ok) return failure("network_error");
      const login = parseLogin(await response.json());
      if (!login || login === identity.profileToken || login === identity.usageToken) return failure("invalid_response");
      return { login, loginStatus: "ok" };
    } catch (error) {
      return failure(error instanceof SyntaxError ? "invalid_response" : "network_error");
    }
  }
  async fetchUsage(cache, identity) {
    const login = this.fetchLogin(identity);
    let status = "network_error";
    let data = null;
    try {
      const response = await this.request("/copilot_internal/user", identity.usageToken);
      if (response.status === 401) status = "unauthorized";
      else if (response.status === 403) status = "forbidden";
      else if (response.status === 429) {
        status = "rate_limited";
        const header = response.headers.get("retry-after");
        if (header) {
          const seconds = Number(header);
          const date = Date.parse(header);
          const retry = Number.isFinite(seconds) && seconds >= 0 ? this.now() + seconds * 1e3 : date;
          if (Number.isFinite(retry)) cache.retryAfter = Math.max(cache.retryAfter ?? 0, Math.min(retry, this.now() + 36e5));
        }
      } else if (!response.ok) status = "network_error";
      else {
        try {
          data = parseUsage(await response.json());
        } catch {
          data = null;
        }
        status = data ? "ok" : "invalid_response";
      }
    } catch {
      status = "network_error";
    }
    const profile = await login;
    cache.lastStatus = status;
    if (data && status === "ok") {
      cache.data = { ...profile, ...data };
      cache.fetchedAt = this.now();
    }
    return this.result(cache, status, status !== "ok", status === "ok" ? null : cache.retryAfter);
  }
};

// src/github-copilot-usage/server/index.ts
async function setupCopilotUsageServer(ctx) {
  const usage = new UsageService(ctx.integration);
  await ctx.rpc.register(UsageRpc, {
    get: async (input) => usage.get(input)
  });
}

// src/ica-usage/server/rpc.ts
import { Rpc as Rpc2 } from "@opencode/plugin/rpc";
var nullableNumber2 = { type: ["number", "null"] };
var IcaUsageRpc = Rpc2.define({
  id: "ica-usage",
  events: {},
  methods: {
    get: {
      input: {
        type: "object",
        properties: { mode: { type: "string", enum: ["cached", "open", "refresh"] } },
        required: ["mode"],
        additionalProperties: false
      },
      output: {
        type: "object",
        properties: {
          providers: {
            type: "array",
            items: {
              type: "object",
              properties: {
                providerID: { type: "string" },
                name: { type: "string" },
                label: { type: "string" },
                instance: { type: "string" },
                host: { type: "string" },
                status: {
                  type: "string",
                  enum: ["ok", "no_data", "not_connected", "unauthorized", "forbidden", "rate_limited", "server_error", "network_error", "invalid_response", "no_probe_model"]
                },
                keySpend: nullableNumber2,
                observedAt: nullableNumber2,
                observedVia: { anyOf: [{ type: "null" }, { type: "string", enum: ["request", "probe"] }] },
                week: {
                  type: "object",
                  properties: {
                    start: { type: "number" },
                    nextReset: { type: "number" },
                    used: nullableNumber2,
                    baselineAt: nullableNumber2,
                    basis: { type: "string", enum: ["carried", "reset", "unknown"] }
                  },
                  required: ["start", "nextReset", "used", "baselineAt", "basis"],
                  additionalProperties: false
                },
                weeklyLimit: nullableNumber2,
                freeModels: { type: "array", items: { type: "string" } },
                stale: { type: "boolean" },
                retryAfter: nullableNumber2,
                notice: { anyOf: [{ type: "null" }, { type: "string", enum: ["probe_model_billed"] }] }
              },
              required: ["providerID", "name", "label", "instance", "host", "status", "keySpend", "observedAt", "observedVia", "week", "weeklyLimit", "freeModels", "stale", "retryAfter", "notice"],
              additionalProperties: false
            }
          },
          fetchedAt: { type: "number" }
        },
        required: ["providers", "fetchedAt"],
        additionalProperties: false
      }
    }
  }
});

// src/ica-usage/server/service.ts
import { createHash as createHash4 } from "node:crypto";

// src/shared/server/base-url.ts
function configuredBaseURL(settings) {
  const value = settings?.baseURL;
  if (typeof value !== "string") return void 0;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) return void 0;
    return url.origin + url.pathname.replace(/\/$/, "");
  } catch {
    return void 0;
  }
}

// src/ica-usage/server/week.ts
var DAY_MS = 864e5;
var WEEK_MS = 7 * DAY_MS;
function weekStart(t) {
  const date = new Date(t);
  const sinceMonday = (date.getUTCDay() + 6) % 7;
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() - sinceMonday);
}
function emptyState(fingerprint2) {
  return { fingerprint: fingerprint2, last: null, week: null, resetsWeekly: null, billedModels: [] };
}
function openWeek(state2, start) {
  if (state2.resetsWeekly === true) return { start, baseline: 0, baselineAt: start, basis: "reset" };
  const last = state2.last;
  if (last && weekStart(last.at) === start - WEEK_MS) {
    return { start, baseline: last.spend, baselineAt: last.at, basis: "carried" };
  }
  return { start, baseline: null, baselineAt: null, basis: "unknown" };
}
function applyObservation(current, fingerprint2, observation) {
  let state2 = current && current.fingerprint === fingerprint2 ? current : emptyState(fingerprint2);
  if (state2.last && observation.at < state2.last.at) return void 0;
  state2 = { ...state2, billedModels: [...state2.billedModels] };
  const start = weekStart(observation.at);
  let week = state2.week && state2.week.start === start ? { ...state2.week } : openWeek(state2, start);
  const dropped = week.baseline !== null ? observation.spend < week.baseline : state2.last !== null && weekStart(state2.last.at) < start && observation.spend < state2.last.spend;
  if (dropped) {
    state2.resetsWeekly = true;
    week = { start, baseline: 0, baselineAt: start, basis: "reset" };
  }
  state2.week = week;
  state2.last = { ...observation };
  return state2;
}
function currentWeek(state2, now) {
  const start = weekStart(now);
  const nextReset = start + WEEK_MS;
  const empty = { start, nextReset, used: null, baselineAt: null, basis: "unknown" };
  if (!state2?.last) return empty;
  let week = state2.week;
  let spend = state2.last.spend;
  if (!week || week.start !== start) {
    week = openWeek(state2, start);
    if (week.basis === "reset") spend = 0;
  }
  return {
    start,
    nextReset,
    used: week.baseline === null ? null : Math.max(0, spend - week.baseline),
    baselineAt: week.baselineAt,
    basis: week.basis
  };
}
function finite(value) {
  return typeof value === "number" && Number.isFinite(value);
}
function parseProviderState(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const item = value;
  if (typeof item.fingerprint !== "string" || !/^[0-9a-f]{16}$/.test(item.fingerprint)) return null;
  let last = null;
  if (item.last !== null && item.last !== void 0) {
    const raw = item.last;
    if (!raw || typeof raw !== "object" || !finite(raw.at) || !finite(raw.spend) || raw.spend < 0 || raw.via !== "request" && raw.via !== "probe") return null;
    last = { at: raw.at, spend: raw.spend, via: raw.via };
  }
  let week = null;
  if (item.week !== null && item.week !== void 0) {
    const raw = item.week;
    if (!raw || typeof raw !== "object" || !finite(raw.start) || weekStart(raw.start) !== raw.start) return null;
    if (!(raw.baseline === null || finite(raw.baseline) && raw.baseline >= 0)) return null;
    if (!(raw.baselineAt === null || finite(raw.baselineAt))) return null;
    if (raw.basis !== "carried" && raw.basis !== "reset" && raw.basis !== "unknown") return null;
    week = { start: raw.start, baseline: raw.baseline, baselineAt: raw.baselineAt, basis: raw.basis };
  }
  const billedModels = Array.isArray(item.billedModels) ? item.billedModels.filter((model2) => typeof model2 === "string" && model2.length <= 200).slice(0, 50) : [];
  return { fingerprint: item.fingerprint, last, week, resetsWeekly: item.resetsWeekly === true ? true : null, billedModels };
}

// src/ica-usage/server/service.ts
var STATE_KEY = "ica-usage/state";
var MODELS_KEY = "ica-usage/models";
var SPEND_HEADER = "x-litellm-key-spend";
var PREFERRED_PROBE_MODEL = "ibm/granite-4-h-small";
var PROBE_INTERVAL_MS = 3e4;
var OPEN_MAX_AGE_MS = 30 * 6e4;
var MODEL_CACHE_MS = 6 * 36e5;
var PERSIST_INTERVAL_MS = 3e4;
var PROBE_TIMEOUT_MS = 2e4;
var DISCOVERY_CACHE_MS = 6e4;
var MAX_RETRY_AFTER_MS = 36e5;
var GLOBAL_HOST = "api.servicesessentials.ibm.com";
var REGION_HOST = /^api\.([a-z0-9-]+)\.ica\.ibm\.com$/;
function parseSpend(value) {
  if (typeof value !== "string") return null;
  const text = value.trim();
  if (!/^\d+(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(text)) return null;
  const parsed = Number(text);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}
function fingerprint(key) {
  return createHash4("sha256").update(key).digest("hex").slice(0, 16);
}
function icaInstance(host) {
  if (host === GLOBAL_HOST) return "Global";
  const match = REGION_HOST.exec(host);
  return match ? match[1].toUpperCase() : void 0;
}
function icaEndpoint(settings) {
  const baseURL = configuredBaseURL(settings);
  if (!baseURL) return void 0;
  const url = new URL(baseURL);
  if (url.port) return void 0;
  const instance = icaInstance(url.hostname);
  return instance ? { baseURL, host: url.hostname, instance } : void 0;
}
function shortLabels(names) {
  if (names.length < 2) return [...names];
  let prefix = names[0];
  for (const name of names.slice(1)) {
    let index = 0;
    while (index < prefix.length && index < name.length && prefix[index] === name[index]) index++;
    prefix = prefix.slice(0, index);
  }
  const boundary = prefix.lastIndexOf(" ");
  prefix = boundary >= 0 ? prefix.slice(0, boundary + 1) : "";
  return names.map((name) => name.slice(prefix.length).trim() || name);
}
function parseIcaUsageOptions(raw) {
  const root = raw && typeof raw === "object" && !Array.isArray(raw) ? raw.icaUsage : void 0;
  if (!root || typeof root !== "object" || Array.isArray(root)) return {};
  const record2 = root;
  const options = {};
  if (Array.isArray(record2.providers)) {
    options.providers = [...new Set(record2.providers.filter((id) => typeof id === "string" && id.length > 0))];
  }
  const valid = (value) => typeof value === "number" && Number.isFinite(value) && value > 0;
  if (valid(record2.weeklyLimit)) options.weeklyLimit = record2.weeklyLimit;
  else if (record2.weeklyLimit && typeof record2.weeklyLimit === "object" && !Array.isArray(record2.weeklyLimit)) {
    const limits = {};
    for (const [id, value] of Object.entries(record2.weeklyLimit)) if (valid(value)) limits[id] = value;
    options.weeklyLimit = limits;
  }
  return options;
}
function cost(value) {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}
function parseModelInfo(info) {
  const entries = info && typeof info === "object" && Array.isArray(info.data) ? info.data : [];
  const byName = /* @__PURE__ */ new Map();
  for (const entry of entries) {
    if (!entry || typeof entry !== "object") continue;
    const name = entry.model_name;
    if (typeof name !== "string" || !name || name.length > 200) continue;
    const modelInfo = entry.model_info;
    const meta = modelInfo && typeof modelInfo === "object" ? modelInfo : {};
    const free = cost(meta.input_cost_per_token) === 0 && cost(meta.output_cost_per_token) === 0;
    const icaName = typeof meta.x_ica_name === "string" && meta.x_ica_name.trim() && meta.x_ica_name.length <= 200 ? meta.x_ica_name.trim() : null;
    const mode = typeof meta.mode === "string" && meta.mode.length <= 40 ? meta.mode : null;
    const existing = byName.get(name);
    if (existing) {
      existing.free = existing.free && free;
      existing.icaName ??= icaName;
      existing.mode ??= mode;
    } else {
      byName.set(name, { name, icaName, mode, free });
    }
  }
  return [...byName.values()];
}
function parseModelList(models) {
  const list = models && typeof models === "object" && Array.isArray(models.data) ? models.data : [];
  const ids = /* @__PURE__ */ new Set();
  for (const item of list) {
    const id = item && typeof item === "object" ? item.id : void 0;
    if (typeof id === "string" && id && id.length <= 200) ids.add(id);
  }
  return [...ids];
}
function chooseProbeModel(catalog, billed) {
  if (!catalog) return billed.includes(PREFERRED_PROBE_MODEL) ? void 0 : PREFERRED_PROBE_MODEL;
  const available = new Set(catalog.available);
  const usable = (model2) => !!model2 && model2.free && available.has(model2.name) && !billed.includes(model2.name);
  const preferred = catalog.models.find((model2) => model2.name === PREFERRED_PROBE_MODEL);
  if (usable(preferred) && (preferred.mode === "chat" || preferred.mode === null)) return PREFERRED_PROBE_MODEL;
  return catalog.models.find((model2) => usable(model2) && model2.mode === "chat")?.name;
}
function bearer(headers) {
  try {
    const value = headers?.get("authorization");
    const match = typeof value === "string" ? /^Bearer\s+(\S+)\s*$/i.exec(value) : null;
    return match ? match[1] : void 0;
  } catch {
    return void 0;
  }
}
function retryAfterMs(value, now) {
  if (!value) return null;
  const seconds = Number(value);
  const at = Number.isFinite(seconds) && seconds >= 0 ? now + seconds * 1e3 : Date.parse(value);
  return Number.isFinite(at) ? Math.min(Math.max(at, now), now + MAX_RETRY_AFTER_MS) : null;
}
async function discard(response) {
  try {
    await response.arrayBuffer();
  } catch {
  }
}
var IcaUsageService = class {
  ctx;
  options;
  fetcher;
  now;
  states = /* @__PURE__ */ new Map();
  catalogs = /* @__PURE__ */ new Map();
  runtime = /* @__PURE__ */ new Map();
  loaded;
  discovered;
  discovering;
  dirty = false;
  lastPersist = 0;
  persistTimer;
  persisting = Promise.resolve();
  pending = /* @__PURE__ */ new Set();
  registration;
  disposed = false;
  constructor(ctx, options = {}, deps = {}) {
    this.ctx = ctx;
    this.options = options;
    this.fetcher = deps.fetcher ?? fetch;
    this.now = deps.now ?? Date.now;
  }
  async setup() {
    try {
      this.registration = await this.ctx.session?.hook("http.response", (event) => this.onResponse(event));
    } catch {
    }
    return () => this.dispose();
  }
  async dispose() {
    if (this.disposed) return;
    this.disposed = true;
    await this.registration?.dispose().catch(() => {
    });
    this.registration = void 0;
    await this.idle();
    if (this.persistTimer) clearTimeout(this.persistTimer);
    this.persistTimer = void 0;
    await this.flush();
  }
  /** Resolves when all detached observations have been processed. */
  async idle() {
    while (this.pending.size > 0) await Promise.allSettled([...this.pending]);
  }
  /** Observational only: reads one response header and never touches the body. */
  onResponse(event) {
    try {
      const providerID = event?.model?.providerID;
      if (typeof providerID !== "string" || this.disposed) return;
      if (this.discovered && !this.discovered.providers.some((item) => item.id === providerID)) return;
      const spend = parseSpend(event.response?.headers?.get(SPEND_HEADER));
      if (spend === null) return;
      const token = bearer(event.request?.headers);
      const requestFingerprint = token ? fingerprint(token) : void 0;
      const at = this.now();
      const task = this.observeRequest(providerID, spend, at, requestFingerprint).catch(() => {
      });
      this.pending.add(task);
      void task.finally(() => this.pending.delete(task));
    } catch {
    }
  }
  async observeRequest(providerID, spend, at, requestFingerprint) {
    const provider = (await this.providers()).find((item) => item.id === providerID);
    if (!provider) return;
    const credential = await this.credential(provider);
    if (!credential) return;
    if (requestFingerprint && requestFingerprint !== credential.fingerprint) return;
    await this.load();
    this.record(provider, credential.fingerprint, { at, spend, via: "request" });
  }
  async get(input) {
    const mode = input?.mode === "refresh" || input?.mode === "open" ? input.mode : "cached";
    const providers = await this.providers(true);
    await this.load();
    const results = await Promise.allSettled(providers.map((provider) => this.getProvider(provider, mode)));
    return {
      providers: results.map((result, index) => result.status === "fulfilled" ? result.value : this.failed(providers[index])),
      fetchedAt: this.now()
    };
  }
  failed(provider) {
    return this.snapshot(provider, this.state(provider.id), "network_error", null);
  }
  run(id) {
    let runtime = this.runtime.get(id);
    if (!runtime) {
      runtime = { status: this.states.get(id)?.last ? "ok" : "no_data", lastProbeAt: null, retryAfter: null, notice: null, initialProbe: false };
      this.runtime.set(id, runtime);
    }
    return runtime;
  }
  state(id) {
    return this.states.get(id) ?? null;
  }
  async getProvider(provider, mode) {
    const credential = await this.credential(provider);
    if (!credential) return this.snapshot(provider, null, "not_connected", null);
    const current = this.state(provider.id);
    if (current && current.fingerprint !== credential.fingerprint) {
      this.states.set(provider.id, emptyState(credential.fingerprint));
      this.runtime.delete(provider.id);
      this.markDirty();
    }
    const runtime = this.run(provider.id);
    const state2 = this.state(provider.id);
    const now = this.now();
    if (runtime.inFlight) {
      await runtime.inFlight;
    } else {
      const shouldProbe = mode === "refresh" || mode === "open" && (!state2?.last || now - state2.last.at > OPEN_MAX_AGE_MS) || mode === "cached" && !state2?.last && !runtime.initialProbe;
      if (shouldProbe) {
        const blockedUntil = Math.max(runtime.retryAfter ?? 0, runtime.lastProbeAt !== null ? runtime.lastProbeAt + PROBE_INTERVAL_MS : 0);
        if (now < blockedUntil) {
          return this.snapshot(provider, this.state(provider.id), runtime.status, mode === "cached" ? null : blockedUntil);
        }
        runtime.initialProbe = true;
        runtime.lastProbeAt = now;
        const pending = this.probe(provider, credential, runtime);
        runtime.inFlight = pending;
        try {
          await pending;
        } finally {
          if (runtime.inFlight === pending) runtime.inFlight = void 0;
        }
      }
    }
    const latest = await this.credential(provider);
    if (!latest) return this.snapshot(provider, null, "not_connected", null);
    if (latest.fingerprint !== credential.fingerprint) return this.snapshot(provider, null, "no_data", null);
    const retry = runtime.retryAfter !== null && runtime.retryAfter > this.now() ? runtime.retryAfter : null;
    return this.snapshot(provider, this.state(provider.id), runtime.status, retry);
  }
  snapshot(provider, state2, status, retryAfter) {
    const runtime = this.runtime.get(provider.id);
    const limit = typeof this.options.weeklyLimit === "number" ? this.options.weeklyLimit : this.options.weeklyLimit?.[provider.id] ?? null;
    const catalog = this.catalogs.get(provider.id);
    const last = state2?.last ?? null;
    return {
      providerID: provider.id,
      name: provider.name,
      label: provider.label,
      instance: provider.instance,
      host: provider.host,
      status,
      keySpend: last?.spend ?? null,
      observedAt: last?.at ?? null,
      observedVia: last?.via ?? null,
      week: currentWeek(state2, this.now()),
      weeklyLimit: limit,
      freeModels: catalog ? catalog.models.filter((model2) => model2.free).map((model2) => model2.icaName ?? model2.name) : [],
      stale: last !== null && status !== "ok",
      retryAfter,
      notice: status === "not_connected" ? null : runtime?.notice ?? null
    };
  }
  record(provider, keyFingerprint, observation) {
    const next = applyObservation(this.state(provider.id), keyFingerprint, observation);
    if (!next) return;
    const previous = this.state(provider.id);
    if (previous && previous.fingerprint !== keyFingerprint) this.runtime.delete(provider.id);
    this.states.set(provider.id, next);
    this.run(provider.id).status = "ok";
    this.markDirty();
  }
  async probe(provider, credential, runtime) {
    const at = this.now();
    let catalog = this.catalogs.get(provider.id) ?? null;
    if (!catalog || at - catalog.at > MODEL_CACHE_MS) {
      catalog = await this.fetchCatalog(provider, credential.key) ?? catalog;
    }
    const billed = this.state(provider.id)?.fingerprint === credential.fingerprint ? this.state(provider.id).billedModels : [];
    const model2 = chooseProbeModel(catalog, billed);
    if (!model2) {
      runtime.status = "no_probe_model";
      return;
    }
    let response;
    try {
      response = await this.fetcher(`${provider.baseURL}/chat/completions`, {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
        headers: { Authorization: `Bearer ${credential.key}`, "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ model: model2, messages: [{ role: "user", content: "hi" }], max_tokens: 1 })
      });
    } catch {
      runtime.status = "network_error";
      return;
    }
    try {
      const status = response.status;
      if (status === 401) {
        runtime.status = "unauthorized";
        return;
      }
      if (status === 403) {
        runtime.status = "forbidden";
        return;
      }
      if (status === 429) {
        runtime.status = "rate_limited";
        runtime.retryAfter = retryAfterMs(response.headers.get("retry-after"), this.now()) ?? this.now() + PROBE_INTERVAL_MS;
        return;
      }
      if (status >= 500) {
        runtime.status = "server_error";
        return;
      }
      if (status < 200 || status >= 300) {
        runtime.status = "invalid_response";
        return;
      }
      const spend = parseSpend(response.headers.get(SPEND_HEADER));
      const charged = parseSpend(response.headers.get("x-litellm-response-cost-original") ?? response.headers.get("x-litellm-response-cost"));
      if (charged !== null && charged > 0) {
        const state2 = this.state(provider.id);
        if (state2 && state2.fingerprint === credential.fingerprint && !state2.billedModels.includes(model2)) {
          state2.billedModels.push(model2);
        } else if (!state2 || state2.fingerprint !== credential.fingerprint) {
          this.states.set(provider.id, { ...emptyState(credential.fingerprint), billedModels: [model2] });
        }
        runtime.notice = "probe_model_billed";
        this.markDirty();
      }
      if (spend === null) {
        runtime.status = "invalid_response";
        return;
      }
      this.record(provider, credential.fingerprint, { at: this.now(), spend, via: "probe" });
      runtime.status = "ok";
    } finally {
      await discard(response);
    }
  }
  async fetchCatalog(provider, key) {
    const request3 = async (path) => {
      const response = await this.fetcher(`${provider.baseURL}${path}`, {
        method: "GET",
        redirect: "error",
        signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
        headers: { Authorization: `Bearer ${key}`, Accept: "application/json" }
      });
      if (!response.ok) {
        await discard(response);
        throw new Error("catalog unavailable");
      }
      return response.json();
    };
    try {
      const [info, models] = await Promise.all([request3("/model/info"), request3("/models")]);
      const parsed = parseModelInfo(info);
      if (parsed.length === 0) return null;
      const catalog = { at: this.now(), models: parsed, available: parseModelList(models) };
      this.catalogs.set(provider.id, catalog);
      this.markDirty();
      return catalog;
    } catch {
      return null;
    }
  }
  async credential(provider) {
    try {
      const connection = await this.ctx.integration.connection.active(provider.integrationID);
      if (!connection) return void 0;
      const credential = await this.ctx.integration.connection.resolve(connection);
      if (!credential || credential.type !== "key" || typeof credential.key !== "string" || !credential.key) return void 0;
      return { key: credential.key, fingerprint: fingerprint(credential.key) };
    } catch {
      return void 0;
    }
  }
  async providers(refresh = false) {
    if (!refresh && this.discovered && this.now() - this.discovered.at < DISCOVERY_CACHE_MS) return this.discovered.providers;
    if (this.discovering) return this.discovering;
    const task = this.discover().finally(() => {
      this.discovering = void 0;
    });
    this.discovering = task;
    return task;
  }
  async discover() {
    let list = [];
    try {
      const result = await this.ctx.provider.list();
      list = Array.isArray(result?.data) ? result.data : [];
    } catch {
      return this.discovered?.providers ?? [];
    }
    const found = [];
    for (const item of list) {
      if (!item || typeof item.id !== "string") continue;
      const endpoint = icaEndpoint(item.settings);
      if (!endpoint) continue;
      const name = typeof item.name === "string" && item.name.trim() ? item.name.trim() : item.id;
      const integrationID = typeof item.integrationID === "string" && item.integrationID ? item.integrationID : item.id;
      found.push({ id: item.id, name, integrationID, ...endpoint });
    }
    const ordered = this.options.providers ? this.options.providers.map((id) => found.find((item) => item.id === id)).filter((item) => !!item) : found;
    const labels = shortLabels(ordered.map((item) => item.name));
    const providers = ordered.map((item, index) => ({ ...item, label: labels[index] }));
    this.discovered = { at: this.now(), providers };
    return providers;
  }
  load() {
    this.loaded ??= (async () => {
      try {
        const raw = await this.ctx.storage.get(STATE_KEY);
        const providers = raw && typeof raw === "object" && !Array.isArray(raw) ? raw.providers : void 0;
        if (providers && typeof providers === "object") {
          for (const [id, value] of Object.entries(providers)) {
            const state2 = parseProviderState(value);
            if (state2 && !this.states.has(id)) this.states.set(id, state2);
          }
        }
      } catch {
      }
      try {
        const raw = await this.ctx.storage.get(MODELS_KEY);
        const providers = raw && typeof raw === "object" && !Array.isArray(raw) ? raw.providers : void 0;
        if (providers && typeof providers === "object") {
          for (const [id, value] of Object.entries(providers)) {
            if (!value || typeof value.at !== "number" || !Array.isArray(value.models) || !Array.isArray(value.available) || this.catalogs.has(id)) continue;
            const models = value.models.filter((model2) => model2 && typeof model2.name === "string" && typeof model2.free === "boolean").map((model2) => ({
              name: model2.name,
              icaName: typeof model2.icaName === "string" ? model2.icaName : null,
              mode: typeof model2.mode === "string" ? model2.mode : null,
              free: model2.free
            }));
            const available = value.available.filter((name) => typeof name === "string");
            this.catalogs.set(id, { at: value.at, models, available });
          }
        }
      } catch {
      }
    })();
    return this.loaded;
  }
  markDirty() {
    this.dirty = true;
    if (this.disposed || this.persistTimer) return;
    const wait = Math.max(0, this.lastPersist + PERSIST_INTERVAL_MS - this.now());
    if (wait === 0) {
      void this.flush();
      return;
    }
    this.persistTimer = setTimeout(() => {
      this.persistTimer = void 0;
      void this.flush();
    }, wait);
    this.persistTimer?.unref?.();
  }
  /** Persist state now if anything changed. Keys never reach storage; only fingerprints do. */
  flush() {
    this.persisting = this.persisting.then(async () => {
      if (!this.dirty) return;
      this.dirty = false;
      this.lastPersist = this.now();
      const providers = {};
      for (const [id, state2] of this.states) providers[id] = state2;
      const models = {};
      for (const [id, catalog] of this.catalogs) models[id] = catalog;
      try {
        await this.ctx.storage.set(STATE_KEY, JSON.parse(JSON.stringify({ version: 1, providers })));
        await this.ctx.storage.set(MODELS_KEY, JSON.parse(JSON.stringify({ version: 1, providers: models })));
      } catch {
        this.dirty = true;
      }
    });
    return this.persisting;
  }
};

// src/ica-usage/server/index.ts
async function setupIcaUsageServer(ctx) {
  const icaUsage = new IcaUsageService(ctx, parseIcaUsageOptions(ctx.options));
  const teardown = await icaUsage.setup();
  await ctx.rpc.register(IcaUsageRpc, {
    get: async (input) => icaUsage.get(input)
  });
  return teardown;
}

// src/model-availability-tester/server/index.ts
import { Rpc as Rpc3 } from "@opencode/plugin/rpc";

// src/shared/server/rpc-jobs.ts
var JOB_ID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
var CANCEL_TTL = 6e4;
var MAX_PENDING_CANCELS = 64;
function cancellableJobs(limit) {
  const running = /* @__PURE__ */ new Map();
  const cancelled = /* @__PURE__ */ new Map();
  let disposed = false;
  function cancel(id) {
    if (disposed || !JOB_ID.test(id)) return false;
    const controller = running.get(id);
    if (controller) {
      controller.abort();
    } else {
      const now = Date.now();
      for (const [key, until] of cancelled) if (until <= now) cancelled.delete(key);
      if (cancelled.size >= MAX_PENDING_CANCELS) {
        const oldest = cancelled.keys().next().value;
        if (oldest !== void 0) cancelled.delete(oldest);
      }
      cancelled.set(id, now + CANCEL_TTL);
    }
    return true;
  }
  async function run(id, signal, operation) {
    if (disposed || !JOB_ID.test(id) || running.has(id) || running.size >= limit) return { status: "busy" };
    const until = cancelled.get(id);
    cancelled.delete(id);
    if (signal.aborted || until !== void 0 && until > Date.now()) return { status: "cancelled" };
    const controller = new AbortController();
    running.set(id, controller);
    const combined = AbortSignal.any([controller.signal, signal]);
    try {
      const value = await operation(combined);
      if (combined.aborted) return { status: "cancelled" };
      return { status: "ok", value };
    } catch (error) {
      if (combined.aborted) return { status: "cancelled" };
      throw error;
    } finally {
      running.delete(id);
    }
  }
  return { run, cancel, dispose() {
    disposed = true;
    cancelled.clear();
    for (const controller of running.values()) controller.abort();
  } };
}

// src/shared/server/model-call.ts
async function withAbort(operation, signal) {
  if (!signal) return operation();
  const error = () => new DOMException("Generation aborted", "AbortError");
  if (signal.aborted) throw error();
  return new Promise((resolve, reject) => {
    const abort = () => {
      signal.removeEventListener("abort", abort);
      reject(error());
    };
    signal.addEventListener("abort", abort, { once: true });
    Promise.resolve().then(() => {
      if (signal.aborted) throw error();
      return operation();
    }).then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
}
function errorMessage(error, depth = 0) {
  if (typeof error === "string") return error;
  if (!error || typeof error !== "object" || depth > 3) return void 0;
  const value = error;
  return errorMessage(value.message, depth + 1) ?? errorMessage(value.error, depth + 1) ?? errorMessage(value.data, depth + 1);
}
function isFreeUsageLimitError(error) {
  return /free usage limit/i.test(errorMessage(error) ?? "");
}
function safeModelError(error) {
  return (errorMessage(error) || "Model request failed").replace(/\b(Bearer|Basic)\s+[^\s,;"']+/gi, "$1 [redacted]").replace(/\b((?:api[-_ ]?key|access[-_ ]?token|refresh[-_ ]?token|token|authorization|password|secret)["']?\s*[=:]\s*["']?)[^\s,;"'}]+/gi, "$1[redacted]").replace(/\b(sk|key|token)-[a-z0-9_-]{8,}/gi, "[redacted]").replace(/https?:\/\/[^\s"']+/gi, "[url redacted]").slice(0, 500);
}

// src/model-availability-tester/server/tester.ts
var PROMPT = "1+1=? Answer with only the number.";
function requireText(response) {
  if (typeof response?.text !== "string" || !response.text.trim()) throw new Error("Generation returned no text");
}
async function cleanSession(session, sessionID, interrupt) {
  if (interrupt && session.interrupt) {
    const signal2 = AbortSignal.timeout(2e3);
    await withAbort(() => session.interrupt({ sessionID }, { signal: signal2 }), signal2).catch(() => {
    });
  }
  const signal = AbortSignal.timeout(3e3);
  await withAbort(() => session.remove({ sessionID }, { signal }), signal);
}
async function testSingleModel(client, model2, options) {
  const started = performance.now();
  const timeout = AbortSignal.timeout(options.timeoutMs ?? 45e3);
  const signal = AbortSignal.any([options.signal, timeout]);
  const ref = { id: model2.id, providerID: model2.providerID };
  let sessionID;
  let generationStarted = false;
  let failed = false;
  function result(status, error) {
    return { status, latency: Math.max(1, Math.round(performance.now() - started)), testedAt: Date.now(), ...error ? { error } : {} };
  }
  async function generateInSession() {
    const creation = client.session.create({ title: `Model test: ${model2.name}`, model: ref }, { signal: AbortSignal.timeout(25e3) }).then(async ({ id: id2 }) => {
      if (!id2) throw new Error("Temporary session creation returned no ID");
      if (signal.aborted) {
        await cleanSession(client.session, id2, false).catch(() => {
        });
        return;
      }
      sessionID = id2;
    });
    await withAbort(() => creation, signal);
    const id = sessionID;
    if (!id) signal.throwIfAborted();
    if (!id) throw new Error("Temporary session unavailable");
    const response = await withAbort(() => {
      generationStarted = true;
      return client.session.generate({ sessionID: id, prompt: PROMPT }, { signal });
    }, signal);
    requireText(response);
  }
  let outcome;
  try {
    signal.throwIfAborted();
    if (options.useSession || /^workbuddy-\d+$/i.test(model2.providerID)) {
      await generateInSession();
    } else {
      try {
        requireText(await withAbort(() => client.experimental.generate.text({ prompt: PROMPT, model: ref }, { signal }), signal));
      } catch (error) {
        if (signal.aborted || !isFreeUsageLimitError(error)) throw error;
        await generateInSession();
      }
    }
    outcome = result("success");
  } catch (error) {
    failed = true;
    outcome = options.signal.aborted ? result("cancelled") : result("error", timeout.aborted ? "Model request timed out" : safeModelError(error));
  }
  if (sessionID) {
    try {
      await cleanSession(client.session, sessionID, generationStarted && failed);
    } catch {
      return { ...outcome, status: "error", error: "Temporary model test session could not be removed" };
    }
  }
  return outcome;
}

// src/model-availability-tester/server/index.ts
var identifier = { type: "string", minLength: 1, maxLength: 256 };
var job = { type: "string", minLength: 36, maxLength: 36 };
var ModelTesterRpc = Rpc3.define({
  id: "model-availability-tester",
  events: {},
  methods: {
    list: {
      input: { type: "object", properties: {}, additionalProperties: false },
      output: { type: "array", items: {
        type: "object",
        properties: { id: identifier, providerID: identifier, name: { type: "string" } },
        required: ["id", "providerID", "name"],
        additionalProperties: false
      } }
    },
    probe: {
      input: {
        type: "object",
        properties: { job, providerID: identifier, modelID: identifier },
        required: ["job", "providerID", "modelID"],
        additionalProperties: false
      },
      output: { type: "object", properties: {
        status: { enum: ["success", "error", "cancelled", "busy"] },
        latency: { type: "number" },
        testedAt: { type: "number" },
        error: { type: "string" }
      }, required: ["status"], additionalProperties: false }
    },
    cancel: {
      input: { type: "object", properties: { job }, required: ["job"], additionalProperties: false },
      output: { type: "object", properties: { cancelled: { type: "boolean" } }, required: ["cancelled"], additionalProperties: false }
    }
  }
});
async function setupModelTesterServer(ctx, requiresSession) {
  const jobs = cancellableJobs(3);
  const list = async () => (await ctx.model.list({ types: ["chat"] })).data.filter((model2) => model2.enabled === true).map(({ id, providerID, name }) => ({ id, providerID, name }));
  await ctx.rpc.register(ModelTesterRpc, {
    list,
    async probe(input, call) {
      const { job: id, providerID, modelID } = input;
      try {
        const run = await jobs.run(id, call.signal, async (signal) => {
          const model2 = (await list()).find((item) => item.providerID === providerID && item.id === modelID);
          if (!model2) return { status: "error", error: "This chat model is not enabled", testedAt: Date.now() };
          const useSession = await requiresSession(providerID);
          return testSingleModel(ctx, model2, { signal, useSession });
        });
        return run.status === "ok" ? run.value : run;
      } catch {
        return { status: "error", error: "Could not prepare the model test", testedAt: Date.now() };
      }
    },
    cancel: async (input) => ({ cancelled: jobs.cancel(input.job) })
  });
  return jobs.dispose;
}

// src/provider-proxy/server/rpc.ts
import { Rpc as Rpc4 } from "@opencode/plugin/rpc";
var testResult = {
  type: "object",
  properties: { ok: { type: "boolean" }, at: { type: "number" }, message: { type: "string" } },
  required: ["ok", "at", "message"],
  additionalProperties: false
};
var state = {
  type: "object",
  properties: {
    recoveryRequired: { type: "boolean" },
    providersUnavailable: { type: "boolean" },
    proxyUrl: { type: "string" },
    selectedProviders: { type: "array", items: { type: "string" } },
    providers: { type: "array", items: {
      type: "object",
      properties: {
        id: { type: "string" },
        name: { type: "string" },
        available: { type: "boolean" },
        models: { type: "array", items: { type: "object", properties: { id: { type: "string" }, name: { type: "string" } }, required: ["id", "name"], additionalProperties: false } }
      },
      required: ["id", "name", "available", "models"],
      additionalProperties: false
    } },
    testing: { type: "boolean" },
    lastTest: { anyOf: [testResult, { type: "null" }] }
  },
  required: ["recoveryRequired", "providersUnavailable", "proxyUrl", "selectedProviders", "providers", "testing", "lastTest"],
  additionalProperties: false
};
var modelTestResults = {
  type: "array",
  items: { type: "object", properties: {
    modelID: { type: "string" },
    ok: { type: "boolean" },
    at: { type: "number" },
    durationMs: { type: "number" },
    message: { type: "string" }
  }, required: ["modelID", "ok", "at", "durationMs", "message"], additionalProperties: false }
};
var health = {
  type: "object",
  properties: {
    status: { enum: ["ok", "partial", "unreachable", "idle"] },
    at: { type: "number" },
    latencyMs: { anyOf: [{ type: "number" }, { type: "null" }] },
    providers: { type: "array", items: { type: "object", properties: {
      id: { type: "string" },
      name: { type: "string" },
      ok: { type: "boolean" },
      latencyMs: { anyOf: [{ type: "number" }, { type: "null" }] },
      reason: { type: "string" }
    }, required: ["id", "name", "ok", "latencyMs", "reason"], additionalProperties: false } }
  },
  required: ["status", "at", "latencyMs", "providers"],
  additionalProperties: false
};
var ProviderProxyRpc = Rpc4.define({
  id: "provider-proxy",
  events: {},
  methods: {
    getState: { input: { type: "object", properties: {}, additionalProperties: false }, output: state },
    configure: { input: {
      type: "object",
      properties: { proxyUrl: { type: "string" }, selectedProviders: { type: "array", items: { type: "string" } } },
      required: ["proxyUrl", "selectedProviders"],
      additionalProperties: false
    }, output: state },
    reset: { input: {
      type: "object",
      properties: { confirm: { const: true } },
      required: ["confirm"],
      additionalProperties: false
    }, output: state },
    testConnection: { input: {
      type: "object",
      properties: { providerID: { type: "string" } },
      required: ["providerID"],
      additionalProperties: false
    }, output: testResult },
    testModels: { input: {
      type: "object",
      properties: { providerID: { type: "string" }, modelIDs: { type: "array", items: { type: "string" } } },
      required: ["providerID", "modelIDs"],
      additionalProperties: false
    }, output: modelTestResults },
    checkHealth: { input: { type: "object", properties: {}, additionalProperties: false }, output: health }
  }
});

// src/provider-proxy/server/relay.ts
import * as http from "node:http";
import * as https from "node:https";
import * as tls from "node:tls";
import { randomBytes } from "node:crypto";
var TIMEOUT = 15e3;
var INTERNAL_HEADERS = ["x-provider-proxy-token", "x-provider-proxy-provider", "x-provider-proxy-target"];
function parseProxyUrl(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error("Invalid proxy URL");
  }
  if (url.protocol !== "http:" || url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
    throw new Error("Proxy URL must be an HTTP origin without credentials, path, query or fragment");
  }
  return url;
}
function parseTarget(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error("Provider base URL is unavailable");
  }
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash || /%(?:2f|5c|2e)/i.test(url.pathname)) {
    throw new Error("Provider base URL must be HTTPS without credentials, query or fragment");
  }
  return url;
}
var TunnelError = class extends Error {
  stage;
  status;
  constructor(message, stage, status) {
    super(message);
    this.stage = stage;
    this.status = status;
  }
};
function connectTunnel(proxy, target, timeout = TIMEOUT, signal) {
  return new Promise((resolve, reject) => {
    const port = target.port || "443";
    const authority = `${target.hostname.includes(":") && !target.hostname.startsWith("[") ? `[${target.hostname}]` : target.hostname}:${port}`;
    let settled = false;
    let socket;
    const timer = setTimeout(() => fail(new TunnelError("timeout", "timeout")), timeout);
    const fail = (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      request3.destroy();
      socket?.destroy();
      reject(error);
    };
    const request3 = http.request({ hostname: proxy.hostname, port: proxy.port || 80, method: "CONNECT", path: authority, headers: { host: authority }, agent: false });
    const abort = () => fail(new TunnelError("aborted", "aborted"));
    const proxyFailed = () => fail(new TunnelError("proxy unreachable", "proxy"));
    const tlsFailed = () => fail(new TunnelError("TLS failed", "tls"));
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) {
      abort();
      return;
    }
    request3.once("error", proxyFailed);
    request3.once("connect", (response, raw, head) => {
      socket = raw;
      if (response.statusCode !== 200 || head.length) return fail(new TunnelError("CONNECT rejected", "connect", response.statusCode));
      const secure = tls.connect({ socket: raw, servername: target.hostname.replace(/^\[|\]$/g, "") });
      socket = secure;
      secure.once("error", tlsFailed);
      secure.once("secureConnect", () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener("abort", abort);
        secure.removeListener("error", tlsFailed);
        resolve(secure);
      });
    });
    request3.end();
  });
}
var ProviderProxyRelay = class {
  server = http.createServer((req, res) => void this.handle(req, res));
  routes = /* @__PURE__ */ new Map();
  sockets = /* @__PURE__ */ new Set();
  port = 0;
  proxy;
  selected;
  constructor(proxy, selected) {
    this.proxy = proxy;
    this.selected = selected;
    this.server.on("connection", (socket) => {
      this.sockets.add(socket);
      socket.once("close", () => this.sockets.delete(socket));
    });
  }
  async start() {
    await new Promise((resolve, reject) => {
      this.server.once("error", reject);
      this.server.listen(0, "127.0.0.1", () => {
        this.server.removeListener("error", reject);
        resolve();
      });
    });
    const address = this.server.address();
    if (!address || typeof address === "string") throw new Error("Relay failed to start");
    this.port = address.port;
  }
  register(providerID, value) {
    const target = parseTarget(value);
    const id = randomBytes(24).toString("base64url");
    const token = randomBytes(32).toString("base64url");
    for (const [key, route] of this.routes) if (Date.now() - route.created > 60 * 6e4) this.routes.delete(key);
    while (this.routes.size >= 4096) this.routes.delete(this.routes.keys().next().value);
    this.routes.set(id, { providerID, target, token, created: Date.now() });
    return {
      baseURL: `http://127.0.0.1:${this.port}/r/${id}${target.pathname}`,
      headers: { "x-provider-proxy-token": token, "x-provider-proxy-provider": providerID, "x-provider-proxy-target": Buffer.from(target.origin + target.pathname).toString("base64url") }
    };
  }
  blockedURL() {
    return `http://127.0.0.1:${this.port}/blocked`;
  }
  async close() {
    this.routes.clear();
    for (const socket of this.sockets) socket.destroy();
    await new Promise((resolve) => this.server.close(() => resolve()));
  }
  async handle(req, res) {
    const fail = (status) => {
      if (!res.headersSent) res.writeHead(status);
      res.end();
    };
    if (req.headers.host !== `127.0.0.1:${this.port}` || !req.url?.startsWith("/r/")) return fail(403);
    const match = /^\/r\/([A-Za-z0-9_-]+)(\/[^?]*)(\?.*)?$/.exec(req.url);
    if (!match || /%(?:25|2f|5c|2e|3f|23)/i.test(match[2]) || /(?:^|\/)\.{1,2}(?:\/|$)/.test(match[2]) || match[2].includes("\\")) return fail(403);
    const route = this.routes.get(match[1]);
    if (!route || Date.now() - route.created > 60 * 6e4 || !this.selected(route.providerID) || req.headers[INTERNAL_HEADERS[0]] !== route.token || req.headers[INTERNAL_HEADERS[1]] !== route.providerID || req.headers[INTERNAL_HEADERS[2]] !== Buffer.from(route.target.origin + route.target.pathname).toString("base64url")) return fail(403);
    const base = route.target.pathname.replace(/\/$/, "");
    if (base && match[2] !== base && !match[2].startsWith(base + "/")) return fail(403);
    let secure;
    const abort = new AbortController();
    const cancel = () => abort.abort();
    req.once("aborted", cancel);
    res.once("close", cancel);
    try {
      secure = await connectTunnel(this.proxy(), route.target, TIMEOUT, abort.signal);
    } catch (error) {
      if (res.destroyed) return;
      return fail(error instanceof Error && error.message === "timeout" ? 504 : 502);
    } finally {
      req.removeListener("aborted", cancel);
      res.removeListener("close", cancel);
    }
    if (req.destroyed || res.destroyed) {
      secure.destroy();
      return;
    }
    const headers = { ...req.headers };
    for (const name of [...INTERNAL_HEADERS, "host", "proxy-authorization", "proxy-connection", "connection", "transfer-encoding"]) delete headers[name];
    headers.host = route.target.host;
    const agent = new https.Agent({ keepAlive: false });
    agent.createConnection = () => secure;
    const upstream = https.request({ hostname: route.target.hostname, port: route.target.port || 443, method: req.method, path: match[2] + (match[3] || ""), headers, agent }, (response) => {
      const responseHeaders = { ...response.headers };
      if (response.statusCode && response.statusCode >= 300 && response.statusCode < 400) delete responseHeaders.location;
      delete responseHeaders.connection;
      res.writeHead(response.statusCode || 502, responseHeaders);
      response.pipe(res);
      response.once("error", () => res.destroy());
    });
    upstream.once("error", () => {
      agent.destroy();
      if (!res.destroyed) fail(502);
    });
    req.once("aborted", () => upstream.destroy());
    res.once("close", () => {
      if (!res.writableFinished) upstream.destroy();
      agent.destroy();
    });
    req.pipe(upstream);
  }
};

// src/provider-proxy/server/endpoint.ts
function providerEndpoints(providerID, providers, models) {
  const provider = providers.find((item) => item.id === providerID);
  if (!provider) return [];
  const candidates = models.filter((model2) => model2.providerID === providerID && model2.enabled !== false);
  const endpoints = /* @__PURE__ */ new Set();
  for (const model2 of candidates) {
    const modelHasURL = model2.settings?.baseURL !== void 0;
    const providerHasURL = provider.settings?.baseURL !== void 0;
    const endpoint = modelHasURL ? configuredBaseURL(model2.settings) : providerHasURL ? configuredBaseURL(provider.settings) : providerID === "google" ? "https://generativelanguage.googleapis.com/v1beta" : void 0;
    if (!endpoint) return [];
    endpoints.add(endpoint);
  }
  return [...endpoints];
}

// src/provider-proxy/server/service.ts
var DEFAULT_PROXY_URL = "http://proxy.emea.ibm.com:8080";
var STORAGE_KEY = "provider-proxy/config";
var HEALTH_TIMEOUT = 1e4;
function validate(input) {
  if (!input || typeof input.proxyUrl !== "string" || !Array.isArray(input.selectedProviders) || input.selectedProviders.some((id) => typeof id !== "string" || !id || id.length > 256) || input.selectedProviders.length > 512) {
    throw new Error("Invalid provider proxy configuration");
  }
  const url = parseProxyUrl(input.proxyUrl);
  return { proxyUrl: url.origin, selectedProviders: [...new Set(input.selectedProviders)] };
}
async function bounded(promise, timeout) {
  let timer;
  try {
    return await Promise.race([promise, new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error("timeout")), timeout);
    })]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
var ProviderProxyService = class {
  ctx;
  config = { proxyUrl: DEFAULT_PROXY_URL, selectedProviders: [] };
  registrations = [];
  configError = false;
  testing = false;
  lastTest = null;
  healthPending;
  relay = new ProviderProxyRelay(() => parseProxyUrl(this.config.proxyUrl), (id) => this.config.selectedProviders.includes(id));
  pending = Promise.resolve();
  storagePending = Promise.resolve();
  testSessions = /* @__PURE__ */ new Map();
  constructor(ctx) {
    this.ctx = ctx;
  }
  // Fusion's /meta, /models and /auto calls do not pass through session hooks.
  async blocksFusionDirect() {
    await this.refreshConfig();
    return this.configError || this.config.selectedProviders.includes("github-copilot");
  }
  // Stateless text endpoints cannot participate in the session routing hooks.
  async requiresSession(providerID) {
    await this.refreshConfig();
    if (this.configError) return true;
    return providerID ? this.config.selectedProviders.includes(providerID) : this.config.selectedProviders.length > 0;
  }
  async setup() {
    await this.refreshConfig();
    await this.relay.start();
    try {
      this.registrations.push(await this.ctx.session.hook("model.request", async (event) => {
        await this.refreshConfig();
        const testSession = this.testSessions.get(event.sessionID);
        if (this.configError) {
          event.baseURL = this.relay.blockedURL();
          return;
        }
        const id = event.model.providerID;
        if (!this.config.selectedProviders.includes(id)) {
          if (testSession) event.baseURL = this.relay.blockedURL();
          return;
        }
        const base = event.baseURL;
        if (!base) {
          event.baseURL = this.relay.blockedURL();
          return;
        }
        try {
          const route = this.relay.register(id, base);
          event.baseURL = route.baseURL;
          for (const key of Object.keys(event.headers)) if (key.toLowerCase().startsWith("x-provider-proxy-")) delete event.headers[key];
          Object.assign(event.headers, route.headers);
          if (testSession && testSession.providerID === id && testSession.modelID === event.model.id) testSession.route = route;
        } catch {
          event.baseURL = this.relay.blockedURL();
        }
      }));
      this.registrations.push(await this.ctx.session.hook("http.request", async (requestEvent) => {
        await this.refreshConfig();
        if (this.configError) throw new Error("Provider Proxy settings are invalid or unavailable; explicit recovery is required");
        if (requestEvent.sessionID && this.testSessions.has(requestEvent.sessionID)) {
          const testSession = this.testSessions.get(requestEvent.sessionID);
          const route = testSession.route;
          const url = requestEvent.request.url;
          const validURL = route && (url === route.baseURL || url.startsWith(route.baseURL.replace(/\/$/, "") + "/") || url.startsWith(route.baseURL + "?"));
          if (!route || !validURL || requestEvent.model.providerID !== testSession.providerID || requestEvent.model.id !== testSession.modelID || Object.entries(route.headers).some(([name, value]) => requestEvent.request.headers.get(name) !== value)) {
            throw new Error("Model test blocked because Provider Proxy routing could not be verified");
          }
          testSession.verified = true;
        }
      }));
      this.registrations.push(await this.ctx.session.hook("experimental.ws.handshake", async (event) => {
        await this.refreshConfig();
        if (this.configError) {
          event.url = this.relay.blockedURL().replace(/^http:/, "ws:");
          return;
        }
        if (this.testSessions.has(event.sessionID) || this.config.selectedProviders.includes(event.model.providerID)) event.url = this.relay.blockedURL().replace(/^http:/, "ws:");
      }));
    } catch (error) {
      await this.dispose();
      throw error;
    }
    return () => this.dispose();
  }
  withStorage(operation) {
    const result = this.storagePending.then(operation);
    this.storagePending = result.catch(() => {
    });
    return result;
  }
  refreshConfig() {
    return this.withStorage(async () => {
      try {
        const saved = await this.ctx.storage.get(STORAGE_KEY);
        if (saved !== void 0) {
          this.config = validate(saved);
          this.configError = false;
        }
      } catch {
        if (!this.configError) console.error("[provider-proxy] Saved configuration is invalid or unavailable. Explicit recovery is required before sending model requests.");
        this.configError = true;
      }
    });
  }
  async dispose() {
    const hooks = this.registrations;
    this.registrations = [];
    for (const hook of hooks) await hook.dispose().catch(() => {
    });
    await this.relay.close();
  }
  async getState() {
    await this.refreshConfig();
    let providers = [];
    let providersUnavailable = false;
    try {
      const [result, models] = await Promise.all([this.ctx.provider.list(), this.ctx.model.list({ types: ["chat"] })]);
      const active = new Set(models.data.filter((model2) => model2.enabled !== false).map((model2) => model2.providerID));
      providers = result.data.filter((provider) => provider.activation !== "disabled" && active.has(provider.id)).map((provider) => ({ id: provider.id, name: provider.name, available: true, models: models.data.filter((model2) => model2.providerID === provider.id && model2.enabled !== false).map((model2) => ({ id: model2.id, name: model2.name })) }));
    } catch {
      providersUnavailable = true;
    }
    return { ...this.config, selectedProviders: [...this.config.selectedProviders], providers, providersUnavailable, recoveryRequired: this.configError, testing: this.testing, lastTest: this.lastTest };
  }
  configure(input) {
    const operation = this.pending.then(async () => {
      await this.refreshConfig();
      if (this.configError) throw new Error("Provider Proxy settings require explicit recovery before saving");
      const next = validate(input);
      await this.withStorage(async () => {
        await this.ctx.storage.set(STORAGE_KEY, { proxyUrl: next.proxyUrl, selectedProviders: next.selectedProviders });
        this.config = next;
      });
      this.lastTest = null;
      return this.getState();
    });
    this.pending = operation.catch(() => {
    });
    return operation;
  }
  reset(input) {
    const operation = this.pending.then(async () => {
      if (!this.configError) throw new Error("Provider Proxy recovery is not required");
      if (!input || input.confirm !== true) throw new Error("Provider Proxy reset requires confirmation");
      const next = { proxyUrl: DEFAULT_PROXY_URL, selectedProviders: [] };
      await this.withStorage(async () => {
        await this.ctx.storage.set(STORAGE_KEY, next);
        this.config = next;
        this.configError = false;
      });
      this.lastTest = null;
      return this.getState();
    });
    this.pending = operation.catch(() => {
    });
    return operation;
  }
  async testConnection(input) {
    if (this.configError) return { ok: false, at: Date.now(), message: "Provider Proxy settings require explicit recovery before testing." };
    if (this.testing) return { ok: false, at: Date.now(), message: "A connection test is already running." };
    this.testing = true;
    try {
      await this.refreshConfig();
      if (this.configError) return this.lastTest = { ok: false, at: Date.now(), message: "Provider Proxy settings require explicit recovery before testing." };
      if (!this.config.selectedProviders.includes(input.providerID)) return this.lastTest = { ok: false, at: Date.now(), message: "Save this provider selection before testing." };
      const [providerResult, modelResult] = await Promise.all([this.ctx.provider.list(), this.ctx.model.list({ types: ["chat"] })]);
      const targets = providerEndpoints(input.providerID, providerResult.data, modelResult.data);
      if (targets.length === 0) return this.lastTest = { ok: false, at: Date.now(), message: "Could not safely resolve an HTTPS endpoint from this provider\u2019s configuration. No connection was attempted." };
      const proxy = parseProxyUrl(this.config.proxyUrl);
      const failures = [];
      for (const target of targets) {
        try {
          const socket = await connectTunnel(proxy, parseTarget(target));
          socket.destroy();
        } catch {
          failures.push(target);
        }
      }
      return this.lastTest = failures.length === 0 ? { ok: true, at: Date.now(), message: `Proxy CONNECT and TLS succeeded for ${targets.length} configured endpoint${targets.length === 1 ? "" : "s"}. No model request was sent.` } : { ok: false, at: Date.now(), message: "Proxy CONNECT or TLS failed for one or more configured endpoints." };
    } finally {
      this.testing = false;
    }
  }
  /** Concurrent callers (every window polls) share one in-flight check. */
  checkHealth() {
    this.healthPending ??= this.runHealth().finally(() => {
      this.healthPending = void 0;
    });
    return this.healthPending;
  }
  async runHealth() {
    await this.refreshConfig();
    const idle = { status: "idle", at: Date.now(), latencyMs: null, providers: [] };
    if (this.configError || this.config.selectedProviders.length === 0) return idle;
    const [providerResult, modelResult] = await Promise.all([this.ctx.provider.list(), this.ctx.model.list({ types: ["chat"] })]);
    const proxy = parseProxyUrl(this.config.proxyUrl);
    const providers = await Promise.all(this.config.selectedProviders.map(async (id) => {
      const name = providerResult.data.find((provider) => provider.id === id)?.name ?? id;
      const targets = providerEndpoints(id, providerResult.data, modelResult.data);
      if (targets.length === 0) return { id, name, ok: false, latencyMs: null, reason: "endpoint" };
      let slowest = 0;
      for (const target of targets) {
        const started = Date.now();
        try {
          const socket = await connectTunnel(proxy, parseTarget(target), HEALTH_TIMEOUT);
          socket.destroy();
        } catch (error) {
          const reason = error instanceof TunnelError ? error.status ? `${error.stage}:${error.status}` : error.stage : "proxy";
          return { id, name, ok: false, latencyMs: null, reason };
        }
        slowest = Math.max(slowest, Date.now() - started);
      }
      return { id, name, ok: true, latencyMs: slowest, reason: "" };
    }));
    const checked = providers.filter((provider) => provider.reason !== "endpoint");
    const passed = checked.filter((provider) => provider.ok);
    const status = checked.length === 0 ? "idle" : passed.length === checked.length ? "ok" : passed.length === 0 ? "unreachable" : "partial";
    const latencyMs = passed.length ? Math.max(...passed.map((provider) => provider.latencyMs ?? 0)) : null;
    return { status, at: Date.now(), latencyMs, providers };
  }
  async testModels(input) {
    if (this.configError) throw new Error("Provider Proxy settings require explicit recovery before testing");
    await this.refreshConfig();
    if (this.configError) throw new Error("Provider Proxy settings require explicit recovery before testing");
    if (!this.config.selectedProviders.includes(input.providerID)) throw new Error("Save the provider selection before testing models");
    if (!Array.isArray(input.modelIDs) || input.modelIDs.length < 1 || input.modelIDs.length > 10 || input.modelIDs.some((id) => typeof id !== "string" || id.length > 256)) {
      throw new Error("Select between one and ten models to test");
    }
    const inventory = await this.ctx.model.list({ types: ["chat"] });
    const available = new Map(inventory.data.filter((model2) => model2.providerID === input.providerID && model2.enabled !== false).map((model2) => [model2.id, model2]));
    const uniqueIDs = [...new Set(input.modelIDs)];
    if (uniqueIDs.some((id) => !available.has(id))) throw new Error("One or more selected models are unavailable");
    const results = [];
    for (const modelID of uniqueIDs) {
      const started = Date.now();
      let sessionID;
      let generationDone = false;
      let sessionRemoved = false;
      const releaseGuard = () => {
        if (sessionID && generationDone && sessionRemoved) this.testSessions.delete(sessionID);
      };
      try {
        const session = await this.ctx.session.create({
          title: "Provider Proxy model test",
          model: { id: modelID, providerID: input.providerID }
        });
        sessionID = session.id;
        this.testSessions.set(sessionID, { providerID: input.providerID, modelID, verified: false });
        const generation = this.ctx.session.generate({ sessionID, prompt: "Reply with exactly: PROVIDER_PROXY_OK" }).finally(() => {
          generationDone = true;
          releaseGuard();
        });
        const response = await bounded(generation, 3e4);
        const verified = this.testSessions.get(sessionID)?.verified === true;
        const passed = verified && response.text.includes("PROVIDER_PROXY_OK");
        results.push({ modelID, ok: passed, at: Date.now(), durationMs: Date.now() - started, message: passed ? "Model returned the expected test response through the proxy." : verified ? "Model responded, but did not return the expected test marker." : "Model routing through Provider Proxy could not be verified." });
      } catch {
        results.push({ modelID, ok: false, at: Date.now(), durationMs: Date.now() - started, message: "Model request failed, timed out, or was blocked by Provider Proxy." });
        if (sessionID) await bounded(this.ctx.session.interrupt({ sessionID }), 3e3).catch(() => {
        });
      } finally {
        if (sessionID) {
          try {
            const removal = this.ctx.session.remove({ sessionID }).then(() => {
              sessionRemoved = true;
              releaseGuard();
            });
            await bounded(removal, 3e3);
          } catch {
            const result = results[results.length - 1];
            if (result) {
              result.ok = false;
              result.message = "Temporary session cleanup failed; the session remains guarded.";
            }
          }
        }
      }
    }
    return results;
  }
};

// src/provider-proxy/server/index.ts
async function setupProviderProxyServer(ctx) {
  const providerProxy = new ProviderProxyService(ctx);
  const teardown = await providerProxy.setup();
  await ctx.rpc.register(ProviderProxyRpc, {
    getState: async () => providerProxy.getState(),
    configure: async (input) => providerProxy.configure(input),
    reset: async (input) => providerProxy.reset(input),
    testConnection: async (input) => providerProxy.testConnection(input),
    testModels: async (input) => providerProxy.testModels(input),
    checkHealth: async () => providerProxy.checkHealth()
  });
  const gate = {
    requiresSession: (providerID) => providerProxy.requiresSession(providerID),
    blocksFusionDirect: () => providerProxy.blocksFusionDirect()
  };
  return { gate, teardown };
}

// src/request-diagnostics/server/rpc.ts
import { Rpc as Rpc5 } from "@opencode/plugin/rpc";
var DiagnosticsRpc = Rpc5.define({
  id: "request-diagnostics",
  events: {},
  methods: {
    listBySession: {
      input: {
        type: "object",
        properties: {
          sessionID: { type: "string" }
        },
        required: ["sessionID"],
        additionalProperties: false
      },
      output: {
        type: "object",
        properties: {
          monitoring: { type: "string", enum: ["active", "partial", "unavailable"] },
          records: {
            type: "array",
            items: {
              type: "object",
              properties: {
                id: { type: "string" },
                sessionID: { type: "string" },
                status: { type: "string", enum: ["pending", "success", "fail"] },
                startTime: { type: "number" },
                endTime: { type: ["number", "null"] },
                durationMs: { type: ["number", "null"] },
                model: {
                  type: "object",
                  properties: {
                    provider: { type: "string" },
                    id: { type: "string" }
                  },
                  required: ["provider", "id"],
                  additionalProperties: false
                },
                agent: { type: ["string", "null"] },
                kind: { type: "string" },
                http: {
                  anyOf: [
                    { type: "null" },
                    {
                      type: "object",
                      properties: {
                        method: { type: ["string", "null"] },
                        url: { type: ["string", "null"] },
                        status: { type: ["number", "null"] },
                        statusText: { type: ["string", "null"] },
                        requestSize: { type: ["number", "null"] }
                      }
                    }
                  ]
                },
                error: {
                  anyOf: [
                    { type: "null" },
                    {
                      type: "object",
                      properties: {
                        type: { type: "string" },
                        message: { type: "string" },
                        status: { type: ["number", "null"] },
                        responseBody: { type: ["string", "null"] },
                        retryAfterMs: { type: ["number", "null"] }
                      },
                      required: ["type", "message"]
                    }
                  ]
                },
                attempt: { type: "number" },
                retryDecision: {
                  anyOf: [
                    { type: "null" },
                    {
                      type: "object",
                      properties: {
                        retry: { type: "boolean" },
                        delay: { type: ["number", "null"] }
                      },
                      required: ["retry"]
                    }
                  ]
                },
                attempts: {
                  type: "array",
                  items: {
                    type: "object",
                    properties: {
                      attempt: { type: "number" },
                      status: { type: "string", enum: ["pending", "success", "fail"] },
                      startTime: { type: ["number", "null"] },
                      endTime: { type: ["number", "null"] },
                      durationMs: { type: ["number", "null"] },
                      http: {
                        anyOf: [
                          { type: "null" },
                          {
                            type: "object",
                            properties: {
                              method: { type: ["string", "null"] },
                              status: { type: ["number", "null"] },
                              statusText: { type: ["string", "null"] },
                              requestSize: { type: ["number", "null"] }
                            }
                          }
                        ]
                      },
                      error: {
                        anyOf: [
                          { type: "null" },
                          {
                            type: "object",
                            properties: {
                              type: { type: "string" },
                              message: { type: "string" },
                              status: { type: ["number", "null"] },
                              retryAfterMs: { type: ["number", "null"] }
                            },
                            required: ["type", "message"]
                          }
                        ]
                      },
                      retry: {
                        anyOf: [
                          { type: "null" },
                          {
                            type: "object",
                            properties: { delay: { type: ["number", "null"] } }
                          }
                        ]
                      }
                    },
                    required: ["attempt", "status"]
                  }
                }
              },
              required: ["id", "sessionID", "status", "startTime", "model", "kind", "attempt"]
            }
          },
          failedCount: { type: "number" },
          successCount: { type: "number" },
          totalCount: { type: "number" }
        },
        required: ["monitoring", "records", "failedCount", "successCount", "totalCount"]
      }
    },
    clearBySession: {
      input: {
        type: "object",
        properties: {
          sessionID: { type: "string" }
        },
        required: ["sessionID"],
        additionalProperties: false
      },
      output: {
        type: "object",
        properties: {
          cleared: { type: "boolean" }
        },
        required: ["cleared"]
      }
    }
  }
});

// src/request-diagnostics/server/service.ts
var MAX_RECORDS_PER_SESSION = 50;
var RequestDiagnosticsService = class {
  recordsBySession = /* @__PURE__ */ new Map();
  recordByRequest = /* @__PURE__ */ new WeakMap();
  requestAssociatedRecords = /* @__PURE__ */ new WeakSet();
  hookCount = 0;
  ctx;
  constructor(ctx) {
    this.ctx = ctx;
  }
  async setupHooks() {
    const unsubs = [];
    try {
      const unsubModelReq = await this.ctx.session.hook("model.request", async (event) => {
        this.observe(() => {
          if (!this.isValidIdentity(event.sessionID, event.model, event.kind)) return;
          const record2 = this.createRecord(event.sessionID, event.agent, event.model, event.kind);
          this.addRecord(event.sessionID, record2);
        });
      });
      if (unsubModelReq) unsubs.push(unsubModelReq);
    } catch {
    }
    try {
      const unsubHttpReq = await this.ctx.session.hook("http.request", async (event) => {
        this.observe(() => {
          if (!this.isValidIdentity(event.sessionID, event.model, event.kind)) return;
          const request3 = event.request;
          if (!request3 || typeof request3 !== "object") return;
          const candidates = (this.recordsBySession.get(event.sessionID) ?? []).filter(
            (candidate) => candidate.status === "pending" && !this.requestAssociatedRecords.has(candidate) && candidate.kind === event.kind && candidate.model.provider === event.model.providerID && candidate.model.id === event.model.id
          );
          const record2 = candidates[candidates.length - 1] ?? this.createRecord(event.sessionID, event.agent, event.model, event.kind);
          if (!this.recordsBySession.get(event.sessionID)?.includes(record2)) {
            this.addRecord(event.sessionID, record2);
          }
          this.requestAssociatedRecords.add(record2);
          let requestSize;
          try {
            const value = request3.headers?.get("content-length");
            if (value) {
              const parsed = Number(value);
              if (Number.isFinite(parsed) && parsed >= 0) requestSize = parsed;
            }
          } catch {
          }
          record2.http = {
            ...record2.http,
            ...typeof request3.method === "string" ? { method: request3.method } : {},
            // Deliberately omit the raw URL: query strings and path segments can contain secrets.
            ...requestSize !== void 0 ? { requestSize } : {}
          };
          let attempt = record2.attempts?.find((entry) => entry.attempt === record2.attempt);
          if (!attempt) {
            attempt = { attempt: record2.attempt, status: "pending", startTime: Date.now() };
            record2.attempts = [...record2.attempts ?? [], attempt];
          }
          attempt.status = "pending";
          attempt.startTime ??= Date.now();
          attempt.http = { ...record2.http };
          this.recordByRequest.set(request3, { record: record2, attempt });
        });
      });
      if (unsubHttpReq) unsubs.push(unsubHttpReq);
    } catch {
    }
    try {
      const unsubHttpRes = await this.ctx.session.hook("http.response", async (event) => {
        this.observe(() => {
          if (!this.isValidIdentity(event.sessionID, event.model, event.kind) || !event.request || !event.response) return;
          let association = this.recordByRequest.get(event.request);
          if (!association) {
            const candidates = (this.recordsBySession.get(event.sessionID) ?? []).filter(
              (candidate) => candidate.status === "pending" && this.requestAssociatedRecords.has(candidate) && candidate.kind === event.kind && candidate.model.provider === event.model.providerID && candidate.model.id === event.model.id
            );
            if (candidates.length === 1) {
              const record3 = candidates[0];
              let attempt2 = record3.attempts?.find((entry) => entry.attempt === record3.attempt);
              if (!attempt2) {
                attempt2 = { attempt: record3.attempt, status: "pending", startTime: Date.now() };
                record3.attempts = [...record3.attempts ?? [], attempt2];
              }
              association = { record: record3, attempt: attempt2 };
              this.recordByRequest.set(event.request, association);
            }
          }
          if (!association || association.record.sessionID !== event.sessionID) return;
          const { record: record2, attempt } = association;
          const status = event.response.status;
          const ok = event.response.ok;
          if (typeof status === "number" && Number.isFinite(status)) {
            record2.http = {
              ...record2.http,
              status,
              ...typeof event.response.statusText === "string" ? { statusText: event.response.statusText } : {}
            };
          }
          const endTime = Date.now();
          record2.endTime = endTime;
          record2.durationMs = Math.max(0, endTime - record2.startTime);
          record2.status = ok === true ? "success" : "fail";
          if (ok === true) delete record2.error;
          attempt.status = record2.status;
          attempt.endTime = endTime;
          attempt.durationMs = Math.max(0, endTime - (attempt.startTime ?? record2.startTime));
          attempt.http = { ...attempt.http, ...record2.http };
        });
      });
      if (unsubHttpRes) unsubs.push(unsubHttpRes);
    } catch {
    }
    try {
      const unsubRetry = await this.ctx.session.hook("retry", async (event) => {
        this.observe(() => {
          if (typeof event.sessionID !== "string" || !this.isModelRef(event.model)) return;
          const candidates = (this.recordsBySession.get(event.sessionID) ?? []).filter(
            (record3) => (record3.status === "pending" || record3.status === "fail") && record3.model.provider === event.model.providerID && record3.model.id === event.model.id
          );
          if (candidates.length !== 1) return;
          const record2 = candidates[0];
          const decision = event.decision;
          if (!decision || typeof decision.retry !== "boolean") return;
          const eventAttempt = typeof event.attempt === "number" && Number.isFinite(event.attempt) && event.attempt > 0 ? Math.floor(event.attempt) : record2.attempt;
          const completedAttemptNumber = decision.retry ? Math.max(1, eventAttempt - 1) : eventAttempt;
          let attempt = record2.attempts?.find((entry) => entry.attempt === completedAttemptNumber);
          if (!attempt) {
            attempt = { attempt: completedAttemptNumber, status: "pending", startTime: record2.startTime };
            record2.attempts = [...record2.attempts ?? [], attempt].sort((a, b) => a.attempt - b.attempt);
          }
          const error = event.error;
          let diagnosticError;
          if (error && typeof error.type === "string" && typeof error.message === "string") {
            diagnosticError = {
              type: error.type,
              message: error.message,
              ...typeof error.status === "number" ? { status: error.status } : {},
              ...typeof error.retryAfterMs === "number" ? { retryAfterMs: error.retryAfterMs } : {}
              // Never retain raw provider response bodies; they can contain prompts or credentials.
            };
          }
          if (typeof event.attempt === "number" && Number.isFinite(event.attempt) && event.attempt > 0) {
            record2.attempt = event.attempt;
          }
          if (diagnosticError) record2.error = diagnosticError;
          if (diagnosticError) attempt.error = diagnosticError;
          record2.retryDecision = {
            retry: decision.retry,
            ...decision.retry && typeof decision.delay === "number" ? { delay: decision.delay } : {}
          };
          if (decision.retry) {
            attempt.status = "fail";
            attempt.endTime ??= Date.now();
            attempt.durationMs ??= Math.max(0, attempt.endTime - (attempt.startTime ?? record2.startTime));
            attempt.retry = typeof decision.delay === "number" ? { delay: decision.delay } : {};
          }
          if (decision.retry) {
            record2.attempt = Math.max(eventAttempt, completedAttemptNumber + 1);
            record2.status = "pending";
            delete record2.endTime;
            delete record2.durationMs;
            this.requestAssociatedRecords.delete(record2);
          } else {
            attempt.status = "fail";
            attempt.endTime ??= Date.now();
            attempt.durationMs ??= Math.max(0, attempt.endTime - (attempt.startTime ?? record2.startTime));
            record2.attempt = eventAttempt;
            record2.status = "fail";
            record2.endTime = Date.now();
            record2.durationMs = Math.max(0, record2.endTime - record2.startTime);
          }
        });
      });
      if (unsubRetry) unsubs.push(unsubRetry);
    } catch {
    }
    this.hookCount = unsubs.length;
    return async () => {
      this.hookCount = 0;
      for (const unsub of unsubs) {
        try {
          await unsub.dispose();
        } catch {
        }
      }
    };
  }
  observe(callback) {
    try {
      callback();
    } catch {
    }
  }
  isModelRef(model2) {
    if (!model2 || typeof model2 !== "object") return false;
    const candidate = model2;
    return typeof candidate.providerID === "string" && typeof candidate.id === "string";
  }
  isValidIdentity(sessionID, model2, kind) {
    return typeof sessionID === "string" && sessionID.length > 0 && this.isModelRef(model2) && typeof kind === "string" && ["primary", "compaction", "title", "generate"].includes(kind);
  }
  createRecord(sessionID, agent, model2, kind) {
    return {
      id: `req_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      sessionID,
      status: "pending",
      startTime: Date.now(),
      model: { provider: model2.providerID, id: model2.id },
      ...typeof agent === "string" ? { agent } : {},
      kind,
      attempt: 1,
      attempts: [{ attempt: 1, status: "pending", startTime: Date.now() }]
    };
  }
  addRecord(sessionID, record2) {
    let list = this.recordsBySession.get(sessionID);
    if (!list) {
      list = [];
      this.recordsBySession.set(sessionID, list);
    }
    list.unshift(record2);
    if (list.length > MAX_RECORDS_PER_SESSION) {
      list.length = MAX_RECORDS_PER_SESSION;
    }
  }
  getBySession(sessionID) {
    const records = this.recordsBySession.get(sessionID) ?? [];
    let failedCount = 0;
    let successCount = 0;
    for (const record2 of records) {
      if (record2.status === "fail") failedCount++;
      else if (record2.status === "success") successCount++;
    }
    return {
      monitoring: this.hookCount === 4 ? "active" : this.hookCount === 0 ? "unavailable" : "partial",
      records,
      failedCount,
      successCount,
      totalCount: records.length
    };
  }
  clearBySession(sessionID) {
    this.recordsBySession.delete(sessionID);
    return true;
  }
};

// src/request-diagnostics/server/index.ts
async function setupRequestDiagnosticsServer(ctx) {
  const diagnostics = new RequestDiagnosticsService(ctx);
  const teardown = await diagnostics.setupHooks();
  await ctx.rpc.register(DiagnosticsRpc, {
    listBySession: async (input) => diagnostics.getBySession(input.sessionID),
    clearBySession: async (input) => ({
      cleared: diagnostics.clearBySession(input.sessionID)
    })
  });
  return teardown;
}

// src/right-phrase/server/index.ts
import { Rpc as Rpc6 } from "@opencode/plugin/rpc";

// src/right-phrase/server/service.ts
function buildPrompt(mode, input) {
  if (mode === "say") {
    return `You are a bilingual writing assistant. Rewrite the user's Chinese text into exactly 5 natural English expressions, ordered from casual to formal.
Return strict JSON only with this shape:
{"options":[{"tone":"short English tone label","english":"English expression","meaning":"brief Chinese tone note"}]}

Rules:
- Preserve the original meaning.
- Do not add greetings or explanations outside the JSON.
- "tone" and "meaning" must be written in English and Chinese respectively.
- Return 5 options.

Chinese text:
${input}`;
  }
  return `You are a bilingual communication assistant. Translate the user's received English message into Chinese, then provide exactly 5 natural English replies ordered from warm and direct to formal.
Return strict JSON only with this shape:
{"translation":"Chinese translation","options":[{"tone":"short English tone label","english":"English reply","meaning":"brief Chinese meaning"}]}

Rules:
- Preserve the original meaning and intent.
- Do not add explanations outside the JSON.
- "tone" must be in English and "meaning" must be in Chinese.
- Return 5 options.

Received English message:
${input}`;
}
function extractJson(text) {
  const trimmed = text.trim();
  try {
    return JSON.parse(trimmed);
  } catch {
    const start = trimmed.indexOf("{");
    const end = trimmed.lastIndexOf("}");
    if (start >= 0 && end > start) return JSON.parse(trimmed.slice(start, end + 1));
    throw new Error("The model returned text that could not be parsed as a result.");
  }
}
function parseResult(value) {
  if (!value || typeof value !== "object") throw new Error("The model returned an invalid result.");
  const record2 = value;
  const rawOptions = record2.options;
  if (!Array.isArray(rawOptions)) throw new Error("The model did not return any phrase options.");
  const options = rawOptions.flatMap((item) => {
    if (!item || typeof item !== "object") return [];
    const option = item;
    if (typeof option.english !== "string" || typeof option.tone !== "string") return [];
    const tone = option.tone.trim();
    const english = option.english.trim();
    if (!tone || !english) return [];
    return [{
      tone,
      english,
      meaning: typeof option.meaning === "string" ? option.meaning.trim() : ""
    }];
  });
  if (options.length === 0) throw new Error("The model did not return any usable phrase options.");
  const translation = typeof record2.translation === "string" ? record2.translation.trim() : void 0;
  return { translation, options: options.slice(0, 5) };
}
async function generateRightPhrase(client, options) {
  const generate = client.experimental?.generate?.text ?? client.generate?.text;
  if (!generate) throw new Error("Text generation is unavailable in this OpenCode version.");
  const input = options.input.trim();
  if (!input) throw new Error("Enter text before generating.");
  const response = await withAbort(() => generate(
    {
      prompt: buildPrompt(options.mode, input),
      model: options.model ?? null
    },
    { signal: options.signal }
  ), options.signal);
  return parseResult(extractJson(response.text));
}

// src/right-phrase/server/index.ts
var job2 = { type: "string", minLength: 36, maxLength: 36 };
var model = {
  type: "object",
  properties: { id: { type: "string" }, providerID: { type: "string" }, variant: { type: "string" } },
  required: ["id", "providerID"],
  additionalProperties: false
};
var RightPhraseRpc = Rpc6.define({
  id: "right-phrase",
  events: {},
  methods: {
    generate: {
      input: {
        type: "object",
        properties: {
          job: job2,
          mode: { enum: ["say", "reply"] },
          input: { type: "string", maxLength: 4e3 },
          model
        },
        required: ["job", "mode", "input"],
        additionalProperties: false
      },
      output: {
        type: "object",
        properties: {
          status: { enum: ["ok", "busy", "cancelled", "timeout", "freeModel", "proxy", "failed"] },
          result: {
            type: "object",
            properties: {
              translation: { type: "string" },
              options: { type: "array", items: {
                type: "object",
                properties: { tone: { type: "string" }, english: { type: "string" }, meaning: { type: "string" } },
                required: ["tone", "english", "meaning"],
                additionalProperties: false
              } }
            },
            required: ["options"],
            additionalProperties: false
          }
        },
        required: ["status"],
        additionalProperties: false
      }
    },
    cancel: {
      input: { type: "object", properties: { job: job2 }, required: ["job"], additionalProperties: false },
      output: { type: "object", properties: { cancelled: { type: "boolean" } }, required: ["cancelled"], additionalProperties: false }
    }
  }
});
async function setupRightPhraseServer(ctx, requiresSession) {
  const jobs = cancellableJobs(3);
  await ctx.rpc.register(RightPhraseRpc, {
    async generate(input, call) {
      const request3 = input;
      const timeout = AbortSignal.timeout(45e3);
      try {
        const result = await jobs.run(request3.job, call.signal, async (signal) => {
          if (await requiresSession(request3.model?.providerID)) return void 0;
          return generateRightPhrase(ctx, { ...request3, signal: AbortSignal.any([signal, timeout]) });
        });
        if (result.status !== "ok") return result;
        if (!result.value) return { status: "proxy" };
        const value = result.value;
        return {
          status: "ok",
          result: { options: value.options, ...value.translation ? { translation: value.translation } : {} }
        };
      } catch (error) {
        if (timeout.aborted) return { status: "timeout" };
        return { status: isFreeUsageLimitError(error) ? "freeModel" : "failed" };
      }
    },
    cancel: async (input) => ({ cancelled: jobs.cancel(input.job) })
  });
  return jobs.dispose;
}

// src/workbuddy/server/auth.ts
import { Integration } from "@opencode/plugin";
var INTEGRATION_ID = "codebuddy";
var METHOD_ID = "ioa";
var PLATFORM = "VSCode";
var AUTH_WINDOW_MS = 10 * 60 * 1e3;
var DEFAULT_TOKEN_LIFETIME_MS = 24 * 60 * 60 * 1e3;
function delay(milliseconds, signal) {
  if (signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const finish = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", finish);
      resolve();
    };
    const timer = setTimeout(finish, milliseconds);
    signal.addEventListener("abort", finish, { once: true });
  });
}
function expiry(expiresIn, now) {
  const seconds = typeof expiresIn === "number" ? expiresIn : Number(expiresIn);
  const lifetime = Number.isFinite(seconds) && seconds > 0 ? seconds * 1e3 : DEFAULT_TOKEN_LIFETIME_MS;
  return Math.floor(now() + lifetime);
}
function requireHttpsOrigin(serverUrl) {
  const url = new URL(serverUrl);
  if (url.protocol !== "https:" || url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
    throw new Error("WorkBuddy auth serverUrl must be an HTTPS origin");
  }
  return url.origin;
}
async function responseJson(response) {
  if (!response.ok) throw new Error(`WorkBuddy authentication request failed (HTTP ${response.status})`);
  try {
    return await response.json();
  } catch {
    throw new Error("WorkBuddy authentication returned an invalid response");
  }
}
function createWorkBuddyOAuthRegistration(environment = {
  serverUrl: "https://copilot.tencent.com",
  domain: "www.codebuddy.cn"
}, dependencies = {}) {
  const serverUrl = requireHttpsOrigin(environment.serverUrl);
  const request3 = dependencies.fetch ?? globalThis.fetch.bind(globalThis);
  const now = dependencies.now ?? Date.now;
  const wait = dependencies.wait ?? delay;
  const authWindowMs = dependencies.authWindowMs ?? AUTH_WINDOW_MS;
  const pollIntervalMs = dependencies.pollIntervalMs ?? 3e3;
  return {
    integrationID: INTEGRATION_ID,
    method: {
      id: METHOD_ID,
      type: "oauth",
      label: "WorkBuddy IOA (browser sign-in)"
    },
    label(credential) {
      let payload = {};
      try {
        payload = JSON.parse(Buffer.from(credential.access.split(".")[1], "base64url").toString("utf8")) ?? {};
      } catch {
      }
      const phone = payload.phone_number || payload.phone || payload.mobile;
      const nick = payload.nickname || payload.name || payload.preferred_username;
      const accountName = nick && phone ? `${nick} \xB7 ${phone}` : nick || phone;
      return accountName ? `WorkBuddy (${accountName})` : "WorkBuddy";
    },
    async authorize() {
      const expiresAt = now() + authWindowMs;
      const signal = AbortSignal.timeout(authWindowMs);
      const params = new URLSearchParams({ platform: PLATFORM, ioa: "1" });
      const stateResponse = await request3(`${serverUrl}/v2/plugin/auth/state?${params}`, {
        method: "POST",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
          "X-No-Authorization": "true",
          "X-No-User-Id": "true",
          "X-No-Enterprise-Id": "true",
          "X-No-Department-Info": "true"
        },
        signal
      });
      const stateBody = await responseJson(stateResponse);
      const state2 = stateBody?.code === 0 && typeof stateBody.data?.state === "string" ? stateBody.data.state : "";
      if (!state2 || state2.length > 2048) throw new Error("WorkBuddy did not return a valid authorization state");
      const fallbackUrl = new URL("/login", serverUrl);
      fallbackUrl.search = new URLSearchParams({ platform: PLATFORM, state: state2, ioa: "1" }).toString();
      const loginUrl = typeof stateBody.data.authUrl === "string" && stateBody.data.authUrl ? stateBody.data.authUrl : fallbackUrl.href;
      let parsedLoginUrl;
      try {
        parsedLoginUrl = new URL(loginUrl);
      } catch {
        throw new Error("WorkBuddy returned an invalid authorization URL");
      }
      if (parsedLoginUrl.protocol !== "https:") throw new Error("WorkBuddy authorization URL must use HTTPS");
      return {
        url: loginUrl,
        instructions: "Complete WorkBuddy sign-in in your browser.",
        expiresAt,
        mode: "auto",
        callback: (async () => {
          while (now() < expiresAt && !signal.aborted) {
            await wait(pollIntervalMs, signal);
            if (signal.aborted || now() >= expiresAt) break;
            try {
              const tokenUrl = new URL("/v2/plugin/auth/token", serverUrl);
              tokenUrl.searchParams.set("state", state2);
              const tokenResponse = await request3(tokenUrl.href, {
                method: "GET",
                headers: {
                  Accept: "application/json",
                  "X-No-Authorization": "true",
                  "X-No-User-Id": "true",
                  "X-No-Enterprise-Id": "true",
                  "X-No-Department-Info": "true"
                },
                signal
              });
              if (!tokenResponse.ok) continue;
              const tokenBody = await tokenResponse.json();
              const tokenData = tokenBody?.code === 0 ? tokenBody.data : void 0;
              if (typeof tokenData?.accessToken !== "string" || !tokenData.accessToken) continue;
              return {
                type: "oauth",
                methodID: Integration.MethodID.make(METHOD_ID),
                access: tokenData.accessToken,
                refresh: typeof tokenData.refreshToken === "string" ? tokenData.refreshToken : "",
                expires: expiry(tokenData.expiresIn, now)
              };
            } catch {
              if (signal.aborted) break;
            }
          }
          throw new Error("WorkBuddy browser authorization timed out or failed");
        })()
      };
    },
    async refresh(credential) {
      if (!credential.refresh) throw new Error("WorkBuddy refresh credential is missing");
      const response = await request3(`${serverUrl}/v2/plugin/auth/token/refresh`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
          // The refresh endpoint reads the refresh token from X-Refresh-Token;
          // Authorization: Bearer is reported as an empty refreshToken.
          "X-Refresh-Token": credential.refresh,
          "X-Auth-Refresh-Source": "plugin"
        },
        signal: AbortSignal.timeout(15e3)
      });
      const body = await responseJson(response);
      const tokenData = body?.code === 0 ? body.data : void 0;
      if (typeof tokenData?.accessToken !== "string" || !tokenData.accessToken) {
        throw new Error("WorkBuddy token refresh failed; sign in again");
      }
      return {
        type: "oauth",
        methodID: credential.methodID,
        access: tokenData.accessToken,
        refresh: typeof tokenData.refreshToken === "string" && tokenData.refreshToken ? tokenData.refreshToken : credential.refresh,
        expires: expiry(tokenData.expiresIn, now)
      };
    }
  };
}
async function setupWorkBuddyAuth(ctx, environment = {
  serverUrl: "https://copilot.tencent.com",
  domain: "www.codebuddy.cn"
}) {
  try {
    const plugins = await ctx.plugin.list();
    if (plugins?.data?.some((plugin) => plugin?.id === "codebuddy-auth")) return async () => {
    };
  } catch {
  }
  const auth = createWorkBuddyOAuthRegistration(environment);
  const registration = await ctx.integration.transform((editor) => {
    editor.update(INTEGRATION_ID, (current) => {
      current.name = "WorkBuddy";
    });
    const existing = editor.method.list(INTEGRATION_ID);
    if (existing.some((method) => method?.id === METHOD_ID && method?.type === "oauth")) return;
    editor.method.update(auth);
  });
  return () => registration.dispose();
}

// src/workbuddy/server/provider.ts
import { createHash as createHash6 } from "node:crypto";
import { Model as Model2, Provider } from "@opencode/plugin";

// src/workbuddy/server/identity.ts
import { createHash as createHash5 } from "node:crypto";
var STORAGE_KEY2 = "workbuddy/provider-identities/v1";
var queue = Promise.resolve();
function workBuddyConnectionKey(integrationID, connection) {
  const identity = connection?.type === "env" ? connection.name : connection?.id;
  if (typeof identity !== "string" || !identity || !integrationID) return void 0;
  return JSON.stringify([integrationID, connection.type === "env" ? "env" : "credential", identity]);
}
function digest(identity) {
  const key = workBuddyConnectionKey(identity.integrationID, identity.connection);
  if (!key) throw new Error("WorkBuddy connection has no stable identity");
  return createHash5("sha256").update(key).digest("hex");
}
function validate2(value) {
  if (value === void 0) return { version: 1, entries: [] };
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid WorkBuddy identity storage");
  const obj = value;
  if (obj.version !== 1 || !Array.isArray(obj.entries)) throw new Error("Invalid WorkBuddy identity storage");
  const keys = /* @__PURE__ */ new Set();
  const numbers = /* @__PURE__ */ new Set();
  for (const entry of obj.entries) {
    if (!Array.isArray(entry) || entry.length !== 2 || typeof entry[0] !== "string" || !/^[a-f0-9]{64}$/.test(entry[0]) || !Number.isSafeInteger(entry[1]) || entry[1] < 1 || keys.has(entry[0]) || numbers.has(entry[1])) {
      throw new Error("Invalid WorkBuddy identity storage");
    }
    keys.add(entry[0]);
    numbers.add(entry[1]);
  }
  return { version: 1, entries: obj.entries.map((entry) => [entry[0], entry[1]]) };
}
function assignWorkBuddyProviderIds(storage, identities) {
  const run = queue.then(async () => {
    const keys = identities.map(digest);
    const mapping = validate2(await storage.get(STORAGE_KEY2));
    const byKey = new Map(mapping.entries);
    let next = mapping.entries.reduce((max, [, n]) => Math.max(max, n), 0) + 1;
    let changed = false;
    for (const key of keys) {
      if (byKey.has(key)) continue;
      if (!Number.isSafeInteger(next)) throw new Error("WorkBuddy provider ID space exhausted");
      byKey.set(key, next);
      mapping.entries.push([key, next++]);
      changed = true;
    }
    if (changed) {
      await storage.set(STORAGE_KEY2, mapping);
      const readBack = validate2(await storage.get(STORAGE_KEY2));
      if (JSON.stringify(readBack) !== JSON.stringify(mapping)) throw new Error("Conflicting WorkBuddy identity storage write");
    }
    return keys.map((key) => `workbuddy-${byKey.get(key)}`);
  });
  queue = run.then(() => {
  }, () => {
  });
  return run;
}
async function readWorkBuddyProviderIds(storage, identities) {
  await queue;
  const byKey = new Map(validate2(await storage.get(STORAGE_KEY2)).entries);
  return identities.map((identity) => {
    const number2 = byKey.get(digest(identity));
    return number2 === void 0 ? void 0 : `workbuddy-${number2}`;
  });
}

// src/workbuddy/server/provider.ts
var DEFAULT_MODEL = {
  id: "auto",
  name: "Auto",
  maxInputTokens: 168e3,
  maxOutputTokens: 32e3,
  supportsToolCall: true,
  supportsImages: true,
  supportsReasoning: true,
  onlyReasoning: true,
  reasoning: { effort: "high", summary: "auto" }
};
var CONFIG = {
  serverUrl: "https://copilot.tencent.com",
  chatCompletionsPath: "/v2/chat/completions",
  platform: "VSCode",
  appVersion: "4.9.29177644",
  ideName: "VSCode",
  ideType: "VSCode",
  ideVersion: "1.119.0",
  domain: "www.codebuddy.cn",
  product: "SaaS",
  agentIntent: "craft",
  envId: "production"
};
function formatCredits(credits) {
  if (!credits) return void 0;
  if (credits === "x0.00" || credits === "x0" || credits === "0.00") return "Free";
  return String(credits);
}
function generateTraceId() {
  const bytes = new Uint8Array(16);
  globalThis.crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}
function buildAuthHeaders(accessToken, modelId, domain) {
  let payload = {};
  try {
    payload = JSON.parse(Buffer.from(accessToken.split(".")[1], "base64url").toString("utf8")) ?? {};
  } catch {
  }
  const userId = payload.uid || payload.user_id || payload.userId || payload.sub || "";
  const enterpriseId = payload.enterprise_id || payload.enterpriseId || "";
  const tenantId = payload.tenant_id || payload.tenantId || enterpriseId;
  const conversationId = generateTraceId();
  const messageId = generateTraceId();
  const traceId = generateTraceId();
  const spanId = generateTraceId().slice(0, 16);
  const parentSpanId = generateTraceId().slice(0, 16);
  const headers = {
    Accept: "application/json, text/plain, */*",
    "Content-Type": "application/json",
    "X-Requested-With": "XMLHttpRequest",
    Authorization: `Bearer ${accessToken}`,
    "X-Request-ID": messageId,
    "X-Conversation-ID": conversationId,
    "X-Conversation-Request-ID": messageId,
    "X-Conversation-Message-ID": messageId,
    "X-Agent-Intent": CONFIG.agentIntent,
    "X-IDE-Type": CONFIG.ideType,
    "X-IDE-Name": CONFIG.ideName,
    "X-IDE-Version": CONFIG.ideVersion,
    "X-Product-Version": CONFIG.appVersion,
    "X-Request-Trace-Id": traceId,
    "X-Env-ID": CONFIG.envId,
    "X-Domain": domain,
    "X-Product": CONFIG.product,
    "User-Agent": `${CONFIG.ideName}/${CONFIG.ideVersion} CodeBuddy/${CONFIG.appVersion}`,
    b3: `${traceId}-${spanId}-1-${parentSpanId}`,
    "X-B3-TraceId": traceId,
    "X-B3-ParentSpanId": parentSpanId,
    "X-B3-SpanId": spanId,
    "X-B3-Sampled": "1"
  };
  if (tenantId) headers["X-Tenant-Id"] = tenantId;
  if (enterpriseId) headers["X-Enterprise-Id"] = enterpriseId;
  if (userId) headers["X-User-Id"] = userId;
  if (modelId) headers["X-Model-ID"] = modelId;
  return headers;
}
function normalizeSseLine(line) {
  const carriageReturn = line.endsWith("\r") ? "\r" : "";
  const content = carriageReturn ? line.slice(0, -1) : line;
  const match = /^(\s*data:\s*)(.+)$/.exec(content);
  if (!match || match[2] === "[DONE]") return line;
  try {
    const data = JSON.parse(match[2]);
    if (!Array.isArray(data.choices)) return line;
    let changed = false;
    for (const choice of data.choices) {
      if (!choice || typeof choice !== "object") continue;
      const delta = choice.delta;
      if (!delta || typeof delta !== "object" || Array.isArray(delta)) continue;
      const record2 = delta;
      if (Array.isArray(record2.tool_calls) && record2.tool_calls.length === 0) {
        delete record2.tool_calls;
        changed = true;
      }
    }
    if (!changed) return line;
    return `${match[1]}${JSON.stringify(data)}${carriageReturn}`;
  } catch {
    return line;
  }
}
function normalizeSseResponse(response) {
  if (!response.body || !response.headers.get("content-type")?.includes("text/event-stream")) {
    return response;
  }
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  let buffer = "";
  const body = response.body.pipeThrough(
    new TransformStream({
      transform(chunk, controller) {
        buffer += decoder.decode(chunk, { stream: true });
        let newline = buffer.indexOf("\n");
        while (newline !== -1) {
          const line = buffer.slice(0, newline);
          buffer = buffer.slice(newline + 1);
          controller.enqueue(encoder.encode(`${normalizeSseLine(line)}
`));
          newline = buffer.indexOf("\n");
        }
      },
      flush(controller) {
        buffer += decoder.decode();
        if (buffer) controller.enqueue(encoder.encode(normalizeSseLine(buffer)));
      }
    })
  );
  const headers = new Headers(response.headers);
  headers.delete("content-length");
  return new Response(body, {
    status: response.status,
    statusText: response.statusText,
    headers
  });
}
function toV2Model(m, providerIdStr) {
  const info = Model2.Info.default(Provider.ID.make(providerIdStr), Model2.ID.make(m.id));
  const creditLabel = formatCredits(m.credits);
  info.name = creditLabel ? `${m.name} (${creditLabel})` : m.name;
  info.limit = {
    context: m.maxInputTokens ?? 168e3,
    output: m.maxOutputTokens ?? 32e3
  };
  info.capabilities = {
    tools: m.supportsToolCall !== false,
    input: m.supportsImages ? ["text", "image"] : ["text"],
    output: ["text"]
  };
  const settings = {};
  const effort = m.reasoning?.effort ?? m.reasoning?.defaultEffort;
  if (effort) settings.reasoningEffort = effort;
  if (m.reasoning?.summary) info.body = { reasoning_summary: m.reasoning.summary };
  const supportedEfforts = Array.from(
    new Set((m.reasoning?.supportedEfforts ?? []).map((v) => v.trim()).filter((v) => v.length > 0 && v !== "none"))
  );
  const variantEfforts = [...m.reasoning?.canDisableThinking ? ["none"] : [], ...supportedEfforts];
  info.variants = variantEfforts.map((v) => ({
    id: Model2.VariantID.make(v),
    settings: { reasoningEffort: v }
  }));
  const supportsReasoning = m.supportsReasoning || m.onlyReasoning || (m.reasoning?.supportedEfforts?.length ?? 0) > 0;
  info.compatibility = {
    ...supportsReasoning ? { reasoningField: "reasoning_content" } : {},
    ...m.onlyReasoning ? { requireReasoning: true } : {},
    supportsPromptCacheKey: true
  };
  const badgeLabel = m.badge?.label?.trim();
  const hoverTextZh = m.hover?.textZh?.trim();
  const descriptionZh = m.descriptionZh?.trim();
  if (badgeLabel || hoverTextZh || descriptionZh) {
    const tui = { name: info.name };
    if (descriptionZh) tui.descriptionZh = descriptionZh;
    if (badgeLabel) tui.badge = { label: badgeLabel, ...m.badge?.color ? { color: m.badge.color } : {} };
    if (hoverTextZh) tui.hover = { textZh: hoverTextZh };
    settings.tui = tui;
  }
  if (Object.keys(settings).length > 0) info.settings = settings;
  return info;
}
function toV2Models(models, providerId) {
  const converted = models.map((model2) => toV2Model(model2, providerId));
  const idsByName = /* @__PURE__ */ new Map();
  for (const model2 of converted) {
    const ids = idsByName.get(model2.name) ?? /* @__PURE__ */ new Set();
    ids.add(model2.id);
    idsByName.set(model2.name, ids);
  }
  for (const model2 of converted) {
    if ((idsByName.get(model2.name)?.size ?? 0) < 2) continue;
    model2.name = `${model2.name} [${model2.id}]`;
    if (model2.settings?.tui) model2.settings.tui.name = model2.name;
  }
  return converted;
}
var REMOTE_INVENTORY_TIMEOUT_MS = 15e3;
var REMOTE_INVENTORY_RETRY_DELAYS_MS = [300, 1e3];
var INVENTORY_CACHE_TTL_MS = 3e4;
var REFRESH_RETRY_DELAYS_MS = [1e3, 5e3, 15e3, 3e4, 6e4];
var inventoryCache = /* @__PURE__ */ new Map();
var inventoryFetches = /* @__PURE__ */ new Map();
function delay2(ms, signal) {
  if (signal?.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    let timer;
    const finish = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", finish);
      resolve();
    };
    timer = setTimeout(finish, ms);
    signal?.addEventListener("abort", finish, { once: true });
  });
}
async function requestRemoteModels(accessToken, environment, signal) {
  const headers = {
    Accept: "application/json, text/plain, */*",
    "Content-Type": "application/json",
    "X-Requested-With": "XMLHttpRequest",
    Authorization: `Bearer ${accessToken}`,
    "X-Agent-Intent": CONFIG.agentIntent,
    "X-IDE-Type": CONFIG.ideType,
    "X-IDE-Name": CONFIG.ideName,
    "X-IDE-Version": CONFIG.ideVersion,
    "X-Product-Version": CONFIG.appVersion,
    "X-Env-ID": CONFIG.envId,
    "X-Domain": environment.domain,
    "X-Product": CONFIG.product,
    "User-Agent": `${CONFIG.ideName}/${CONFIG.ideVersion} CodeBuddy/${CONFIG.appVersion}`
  };
  try {
    const resp = await fetch(`${environment.serverUrl}/v3/config`, { headers, signal });
    if (!resp.ok) {
      void resp.body?.cancel().catch(() => {
      });
      return {
        ok: false,
        models: [],
        retryable: !signal.aborted && (resp.status === 429 || resp.status >= 500)
      };
    }
    let body;
    try {
      body = await resp.json();
    } catch {
      return { ok: false, models: [], retryable: !signal.aborted };
    }
    if (body?.code !== 0 || !body.data) return { ok: false, models: [], retryable: !signal.aborted };
    const allModels = body.data.models || [];
    const modelMap = new Map(allModels.map((m) => [m.id, m]));
    const craftAgent = (body.data.agents || []).find((a) => a.name === CONFIG.agentIntent);
    const craftIds = craftAgent?.models || [];
    if (craftIds.length === 0) return { ok: true, models: [], retryable: false };
    return {
      ok: true,
      retryable: false,
      models: craftIds.map((id) => modelMap.get(id)).filter((m) => !!m && m.supportsToolCall !== false)
    };
  } catch {
    return { ok: false, models: [], retryable: !signal.aborted };
  }
}
async function fetchRemoteModels(accessToken, environment, signal) {
  for (let attempt = 0; ; attempt++) {
    const result = await requestRemoteModels(accessToken, environment, signal);
    if (result.ok) return { ok: true, models: result.models };
    if (!result.retryable || attempt >= REMOTE_INVENTORY_RETRY_DELAYS_MS.length) return { ok: false, models: [] };
    await delay2(REMOTE_INVENTORY_RETRY_DELAYS_MS[attempt], signal);
    if (signal.aborted) return { ok: false, models: [] };
  }
}
function inventoryCacheKey(accessToken, environment) {
  const tokenDigest = createHash6("sha256").update(accessToken).digest("hex");
  return `${environment.serverUrl}\0${environment.domain}\0${tokenDigest}`;
}
function cacheInventory(key, models) {
  const now = Date.now();
  for (const [cachedKey, cached] of inventoryCache) {
    if (cached.expiresAt <= now) inventoryCache.delete(cachedKey);
  }
  inventoryCache.delete(key);
  inventoryCache.set(key, { models, expiresAt: now + INVENTORY_CACHE_TTL_MS });
  while (inventoryCache.size > 64) {
    const oldestKey = inventoryCache.keys().next().value;
    if (oldestKey === void 0) break;
    inventoryCache.delete(oldestKey);
  }
}
function removeSharedInventoryFetch(entry) {
  if (inventoryFetches.get(entry.key) === entry) inventoryFetches.delete(entry.key);
}
function startSharedInventoryFetch(key, accessToken, environment) {
  const controller = new AbortController();
  const deadline = AbortSignal.timeout(REMOTE_INVENTORY_TIMEOUT_MS);
  const entry = {
    key,
    controller,
    waiters: 0,
    settled: false,
    promise: Promise.resolve({ ok: false, models: [] })
  };
  entry.promise = fetchRemoteModels(accessToken, environment, AbortSignal.any([controller.signal, deadline])).catch(() => ({ ok: false, models: [] })).then((result) => {
    entry.settled = true;
    removeSharedInventoryFetch(entry);
    if (result.ok && !controller.signal.aborted) cacheInventory(key, result.models);
    return result;
  });
  inventoryFetches.set(key, entry);
  return entry;
}
function detachSharedInventoryFetchWaiter(entry) {
  entry.waiters = Math.max(0, entry.waiters - 1);
  if (entry.waiters === 0 && !entry.settled) {
    removeSharedInventoryFetch(entry);
    entry.controller.abort();
  }
}
function waitForSharedInventoryFetch(entry, signal) {
  if (signal?.aborted) return Promise.resolve(null);
  entry.waiters++;
  return new Promise((resolve) => {
    let finished = false;
    const finish = (result) => {
      if (finished) return;
      finished = true;
      signal?.removeEventListener("abort", onAbort);
      resolve(result);
    };
    const onAbort = () => {
      detachSharedInventoryFetchWaiter(entry);
      finish(null);
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    entry.promise.then((result) => finish(result));
  });
}
async function loadRemoteModels(accessToken, environment, signal) {
  if (signal?.aborted) return null;
  const key = inventoryCacheKey(accessToken, environment);
  const cached = inventoryCache.get(key);
  if (cached) {
    if (cached.expiresAt > Date.now()) return { ok: true, models: cached.models };
    inventoryCache.delete(key);
  }
  let entry = inventoryFetches.get(key);
  if (!entry) entry = startSharedInventoryFetch(key, accessToken, environment);
  return await waitForSharedInventoryFetch(entry, signal);
}
function formatProviderDisplayName(snap) {
  const rawLabel = typeof snap.connection?.label === "string" ? snap.connection.label.trim() : "";
  if (rawLabel) {
    const match = rawLabel.match(/\((.*?)\)/);
    if (match && match[1]) {
      return `WorkBuddy (${match[1]})`;
    }
    if (rawLabel.toLowerCase().startsWith("workbuddy-") || rawLabel.toLowerCase().startsWith("workbuddy")) {
      const clean = rawLabel.replace(/^workbuddy[-_\s]*/i, "").trim();
      return clean ? `WorkBuddy (${clean})` : "WorkBuddy";
    }
    if (!rawLabel.toLowerCase().startsWith("codebuddy")) {
      return `WorkBuddy (${rawLabel})`;
    }
  }
  return `WorkBuddy (${snap.providerId})`;
}
async function setupWorkBuddyProviders(ctx, environment = {
  serverUrl: "https://copilot.tencent.com",
  domain: "www.codebuddy.cn"
}) {
  const registrations = [];
  const hooks = /* @__PURE__ */ new Map();
  let published = /* @__PURE__ */ new Set();
  const previouslyPublished = /* @__PURE__ */ new Set();
  const eventController = new AbortController();
  const server = new URL(environment.serverUrl);
  if (server.protocol !== "https:" || server.username || server.password || server.pathname !== "/" || server.search || server.hash) {
    throw new Error("WorkBuddy serverUrl must be an HTTPS origin");
  }
  function tokenOf(cred) {
    const token = cred?.type === "oauth" ? cred.access : cred?.type === "key" ? cred.key : void 0;
    return typeof token === "string" ? token : "";
  }
  let snapshots = /* @__PURE__ */ new Map();
  let revision = 0;
  let publishedRevision = -1;
  let attemptedRevision = 0;
  let stopped = false;
  let refreshTask;
  let retryTimer;
  let retryAttempt = 0;
  async function getConnections() {
    const result = await ctx.integration.list();
    if (!Array.isArray(result?.data)) throw new Error("Unable to enumerate WorkBuddy integrations");
    const found = /* @__PURE__ */ new Map();
    for (const id of ["codebuddy", "workbuddy"]) {
      const integration = result.data.find((item) => item?.id === id);
      if (!integration) continue;
      if (!Array.isArray(integration.connections)) throw new Error("Invalid integration connections");
      for (const connection of integration.connections) {
        const key = workBuddyConnectionKey(integration.id, connection);
        if (key) found.set(key, { key, integrationID: id, connection });
      }
    }
    return [...found.values()];
  }
  function isTarget(request3) {
    const url = new URL(request3.url);
    return url.origin === server.origin && url.pathname === CONFIG.chatCompletionsPath && !url.search && !url.hash;
  }
  async function ensureHooks(id) {
    if (hooks.has(id)) return;
    const owned = [];
    try {
      owned.push(await ctx.session.hook("http.request", async (event) => {
        if (event.model?.providerID !== id) return;
        if (!published.has(id)) {
          if (!snapshots.has(id) && previouslyPublished.has(id) && isTarget(event.request)) {
            throw new Error("WorkBuddy account is no longer available");
          }
          return;
        }
        if (!isTarget(event.request) || event.request.method !== "POST") throw new Error("Unexpected WorkBuddy request destination");
        const snap = snapshots.get(id);
        if (!snap || stopped) throw new Error("WorkBuddy account is no longer available");
        const atStart = revision;
        let connection = snap.connection;
        if (publishedRevision !== revision) {
          const current = (await getConnections()).find((item) => item.key === snap.key && item.integrationID === snap.integrationID);
          if (!current) throw new Error("WorkBuddy account is no longer available");
          const [currentId] = await readWorkBuddyProviderIds(ctx.storage, [current]);
          if (currentId !== id) throw new Error("WorkBuddy identity mapping changed; retry after refresh");
          connection = current.connection;
        }
        let parsed;
        try {
          parsed = await event.request.clone().json();
        } catch {
          throw new Error("Invalid WorkBuddy request body");
        }
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed) || typeof parsed.model !== "string" || !parsed.model) {
          throw new Error("Invalid WorkBuddy request body");
        }
        const cred = await ctx.integration.connection.resolve(connection);
        const [storedId] = await readWorkBuddyProviderIds(ctx.storage, [snap]);
        if (stopped || revision !== atStart || snapshots.get(id) !== snap) throw new Error("WorkBuddy account changed; retry the request");
        if (storedId !== id) throw new Error("WorkBuddy identity mapping changed; retry after refresh");
        const token = tokenOf(cred);
        if (!token) throw new Error("Missing WorkBuddy access token, please sign in via /connect");
        if (parsed.model.startsWith(`${id}/`)) parsed.model = parsed.model.slice(id.length + 1);
        parsed.stream = parsed.stream ?? true;
        const headers = new Headers(event.request.headers);
        headers.delete("content-length");
        for (const [key, value] of Object.entries(buildAuthHeaders(token, parsed.model, environment.domain))) headers.set(key, value);
        event.request = new Request(event.request, { headers, body: JSON.stringify(parsed), signal: event.request.signal });
      }, { providerID: id }));
      owned.push(await ctx.session.hook("http.response", (event) => {
        if (event.model?.providerID !== id || !published.has(id) || !isTarget(event.request)) return;
        event.response = normalizeSseResponse(event.response);
      }, { providerID: id }));
      hooks.set(id, owned);
    } catch (error) {
      await Promise.all(owned.map((r) => r.dispose()));
      throw error;
    }
  }
  async function refresh() {
    while (!stopped) {
      const current = revision;
      attemptedRevision = current;
      const connections = await getConnections();
      const ids = await assignWorkBuddyProviderIds(ctx.storage, connections);
      const previousById = new Map(snapshots);
      const previousByKey = new Map([...snapshots.values()].map((snap) => [snap.key, snap]));
      const accounts = (await Promise.all(connections.map(async ({ key, connection, integrationID }, index) => {
        const id = ids[index];
        let token = "";
        try {
          token = tokenOf(await ctx.integration.connection.resolve(connection));
        } catch {
        }
        if (stopped) return null;
        const remote = token ? await loadRemoteModels(token, environment, eventController.signal) : null;
        if (stopped) return null;
        const degraded = remote === null || !remote.ok;
        const models = remote?.ok ? toV2Models(remote.models.length ? remote.models : [DEFAULT_MODEL], id) : (previousByKey.get(key) ?? previousById.get(id))?.models ?? toV2Models([DEFAULT_MODEL], id);
        return { providerId: id, key, integrationID, connection, models, degraded };
      }))).filter((account) => account !== null);
      if (stopped) return;
      if (current !== revision) continue;
      for (const account of accounts) await ensureHooks(account.providerId);
      if (stopped) return;
      if (current !== revision) continue;
      snapshots = new Map(accounts.map(({ providerId, key, integrationID, connection, models }) => [providerId, { providerId, key, integrationID, connection, models }]));
      await ctx.provider.reload();
      publishedRevision = current;
      if (stopped) return;
      for (const [id, owned] of hooks) {
        if (snapshots.has(id)) continue;
        hooks.delete(id);
        await Promise.all(owned.map((r) => r.dispose()));
      }
      if (current === revision) {
        if (accounts.some((account) => account.degraded)) {
          scheduleRetry();
        } else {
          retryAttempt = 0;
          clearRetryTimer();
        }
        return;
      }
    }
  }
  function clearRetryTimer() {
    if (retryTimer !== void 0) {
      clearTimeout(retryTimer);
      retryTimer = void 0;
    }
  }
  function scheduleRetry() {
    if (stopped || retryTimer !== void 0) return;
    const delay3 = REFRESH_RETRY_DELAYS_MS[Math.min(retryAttempt, REFRESH_RETRY_DELAYS_MS.length - 1)];
    retryAttempt++;
    retryTimer = setTimeout(() => {
      retryTimer = void 0;
      if (!stopped) void scheduleRefresh().catch(() => {
      });
    }, delay3);
    retryTimer?.unref?.();
  }
  function startRefresh() {
    if (!refreshTask) {
      refreshTask = refresh().catch((error) => {
        console.error("[workbuddy] inventory refresh failed:", error);
      }).finally(() => {
        refreshTask = void 0;
        if (!stopped && revision > attemptedRevision) void startRefresh();
      });
    }
    return refreshTask;
  }
  function scheduleRefresh() {
    clearRetryTimer();
    revision++;
    return startRefresh();
  }
  registrations.push(await ctx.provider.transform((editor) => {
    const nextPublished = /* @__PURE__ */ new Set();
    for (const snap of snapshots.values()) {
      if (editor.get(snap.providerId)) continue;
      editor.add({
        info: {
          ...Provider.Info.empty(Provider.ID.make(snap.providerId)),
          name: formatProviderDisplayName(snap),
          activation: "enabled",
          package: "@opencode/ai/providers/openai-compatible",
          settings: { baseURL: `${server.origin}/v2` }
        },
        models: snap.models
      });
      nextPublished.add(snap.providerId);
      previouslyPublished.add(snap.providerId);
    }
    published = nextPublished;
  }));
  const eventTask = (async () => {
    try {
      for await (const event of ctx.event.subscribe({ signal: eventController.signal })) {
        if (event.type === "integration.updated" || event.type === "credential.switched" || event.type === "credential.updated") {
          void scheduleRefresh().catch(() => {
          });
        }
      }
    } catch {
    }
  })();
  await scheduleRefresh().catch(() => {
  });
  return async () => {
    stopped = true;
    revision++;
    clearRetryTimer();
    eventController.abort();
    await eventTask.catch(() => {
    });
    await refreshTask?.catch(() => {
    });
    await Promise.all([...hooks.values()].flat().map((r) => r.dispose()));
    await Promise.all(registrations.reverse().map((r) => r.dispose()));
  };
}

// src/workbuddy/server/rpc.ts
import { Rpc as Rpc7 } from "@opencode/plugin/rpc";
var creditSummarySchema = {
  type: "object",
  properties: {
    remaining: { type: ["number", "null"] },
    total: { type: ["number", "null"] },
    used: { type: ["number", "null"] },
    nextRefresh: { type: ["string", "null"] },
    earliestExpiry: { type: ["string", "null"] }
  },
  required: ["remaining", "total", "used", "nextRefresh", "earliestExpiry"],
  additionalProperties: false
};
var accountSchema = {
  type: "object",
  properties: {
    providerId: { type: "string" },
    connectionId: { type: "string" },
    nick: { type: ["string", "null"] },
    phone: { type: ["string", "null"] },
    uid: { type: ["string", "null"] },
    domain: { type: "string" },
    modelsCount: { type: ["number", "null"] },
    sampleModel: { type: ["string", "null"] },
    totalCredits: { type: ["number", "null"] },
    overviewCredits: { anyOf: [creditSummarySchema, { type: "null" }] },
    baseCredits: { anyOf: [creditSummarySchema, { type: "null" }] },
    rewardCredits: { anyOf: [creditSummarySchema, { type: "null" }] },
    rewardCreditPackages: {
      anyOf: [
        {
          type: "object",
          properties: {
            valid: { anyOf: [rewardPackageArraySchema(), { type: "null" }] },
            expired: { anyOf: [rewardPackageArraySchema(), { type: "null" }] }
          },
          required: ["valid", "expired"],
          additionalProperties: false
        },
        { type: "null" }
      ]
    },
    monthlyGrant: { type: ["number", "null"] },
    bonusRewards: { type: ["number", "null"] },
    recentUsed: { type: ["number", "null"] },
    earliestExpiry: { type: ["string", "null"] },
    streakDays: { type: ["number", "null"] },
    checkedInToday: { type: ["boolean", "null"] },
    isAmbassador: { type: ["boolean", "null"] }
  },
  required: [
    "providerId",
    "connectionId",
    "nick",
    "phone",
    "uid",
    "domain",
    "modelsCount",
    "sampleModel",
    "totalCredits",
    "overviewCredits",
    "baseCredits",
    "rewardCredits",
    "monthlyGrant",
    "bonusRewards",
    "recentUsed",
    "earliestExpiry",
    "streakDays",
    "checkedInToday"
  ],
  additionalProperties: false
};
function rewardPackageArraySchema() {
  return {
    type: "array",
    items: {
      type: "object",
      properties: {
        remaining: { type: ["number", "null"] },
        used: { type: ["number", "null"] },
        expiresAt: { type: ["string", "null"] },
        source: { type: "string" }
      },
      required: ["remaining", "used", "expiresAt", "source"],
      additionalProperties: false
    }
  };
}
var checkinResultSchema = {
  type: "object",
  properties: {
    providerId: { type: "string" },
    success: { type: "boolean" },
    creditAdded: { type: "number" },
    streakDays: { type: "number" },
    message: { type: ["string", "null"] }
  },
  required: ["providerId", "success", "creditAdded", "streakDays"],
  additionalProperties: false
};
var WorkBuddyRpc = Rpc7.define({
  id: "workbuddy-usage",
  events: {},
  methods: {
    get: {
      input: {
        type: "object",
        properties: { refresh: { type: "boolean" } },
        required: ["refresh"],
        additionalProperties: false
      },
      output: {
        type: "object",
        properties: {
          accounts: {
            type: "array",
            items: accountSchema
          },
          combinedBalanceText: { type: "string" },
          lastUpdated: { type: "number" },
          stale: { type: "boolean" }
        },
        required: ["accounts", "combinedBalanceText", "lastUpdated", "stale"],
        additionalProperties: false
      }
    },
    checkinAll: {
      input: {
        type: "object",
        properties: {},
        additionalProperties: false
      },
      output: {
        type: "object",
        properties: {
          results: {
            type: "array",
            items: checkinResultSchema
          },
          claimedCount: { type: "number" },
          totalAdded: { type: "number" },
          accounts: {
            type: "array",
            items: accountSchema
          },
          combinedBalanceText: { type: "string" }
        },
        required: ["results", "claimedCount", "totalAdded", "accounts", "combinedBalanceText"],
        additionalProperties: false
      }
    }
  }
});

// src/workbuddy/server/service.ts
var DEFAULT_ENV = {
  serverUrl: "https://copilot.tencent.com",
  domain: "www.codebuddy.cn"
};
function finiteNonNegative(value) {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return null;
  return value;
}
function resourceCapacity(value) {
  if (typeof value === "number") return finiteNonNegative(value);
  if (typeof value !== "string") return null;
  const text = value.trim();
  if (!/^(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(text)) return null;
  return finiteNonNegative(Number(text));
}
function normalizedCapacity(value) {
  if (!Number.isFinite(value)) return null;
  return Number(value.toFixed(10));
}
var BASE_CODES = /* @__PURE__ */ new Set([
  "TCACA_code_008_cfWoLwvjU4",
  "TCACA_code_023_4xbGhMrE6q",
  "TCACA_code_026_BaESVICNoi",
  "TCACA_code_027_0FCGVA6vSa",
  "TCACA_code_035_ArVxJcGDsm",
  "TCACA_code_039_KRcQj7wUat",
  "TCACA_code_040_mi9rCYg46x",
  "TCACA_code_043_6oIkxT7Z0S"
]);
var REWARD_CODES = /* @__PURE__ */ new Set([
  "TCACA_code_007_nzdH5h4Nl0",
  "TCACA_code_029_6wCGEWquYy",
  "TCACA_code_030_BjSt89qTvr"
]);
var OTHER_CODES = /* @__PURE__ */ new Set([
  "TCACA_code_001_PqouKr6QWV",
  "TCACA_code_002_AkiJS3ZHF5",
  "TCACA_code_003_FAnt7lcmRT",
  "TCACA_code_005_maRGyrHhw1",
  "TCACA_code_006_DbXS0lrypC",
  "TCACA_code_009_0XmEQc2xOf",
  "TCACA_code_028_NtpWi0jzXs",
  "TCACA_code_036_lupO5WgNdG",
  "TCACA_code_037_WxOD3MpI2o",
  "TCACA_code_038_OhvqZtiPKr"
]);
var PAID_PACKAGE_CODES = /* @__PURE__ */ new Set([
  "TCACA_code_002_AkiJS3ZHF5",
  "TCACA_code_005_maRGyrHhw1",
  "TCACA_code_003_FAnt7lcmRT",
  "TCACA_code_023_4xbGhMrE6q",
  "TCACA_code_026_BaESVICNoi",
  "TCACA_code_027_0FCGVA6vSa",
  "TCACA_code_043_6oIkxT7Z0S",
  "TCACA_code_009_0XmEQc2xOf",
  "TCACA_code_038_OhvqZtiPKr",
  "TCACA_code_036_lupO5WgNdG"
]);
var FREE_PACKAGE_CODES = /* @__PURE__ */ new Set([
  "TCACA_code_001_PqouKr6QWV",
  "TCACA_code_008_cfWoLwvjU4",
  "TCACA_code_035_ArVxJcGDsm",
  "TCACA_code_006_DbXS0lrypC",
  "TCACA_code_039_KRcQj7wUat",
  "TCACA_code_040_mi9rCYg46x",
  "TCACA_code_007_nzdH5h4Nl0",
  "TCACA_code_028_NtpWi0jzXs",
  "TCACA_code_037_WxOD3MpI2o",
  "TCACA_code_029_6wCGEWquYy",
  "TCACA_code_030_BjSt89qTvr"
]);
var RESOURCE_PAGE_SIZE = 200;
var RESOURCE_MAX_PAGES = 10;
function categorySummary(packages, codes) {
  const selected = packages.filter((pkg) => codes.has(pkg.PackageCode));
  if (!selected.length) return null;
  const sum = (field) => {
    let result = 0;
    for (const pkg of selected) {
      const value = resourceCapacity(pkg[field]);
      if (value === null || !Number.isFinite(result + value)) return null;
      result += value;
      if (!Number.isFinite(result)) return null;
    }
    return normalizedCapacity(result);
  };
  return {
    remaining: sum("CycleRemainCapacity"),
    total: sum("CycleTotalCapacity"),
    used: sum("CycleUsedCapacity"),
    nextRefresh: null,
    earliestExpiry: null
  };
}
function billingDate(value) {
  if (typeof value !== "string" && typeof value !== "number") return null;
  if (typeof value === "string" && !value.trim()) return null;
  const dateValue = typeof value === "string" && /^\d+$/.test(value.trim()) ? Number(value.trim()) : value;
  if (typeof dateValue === "number" && (!Number.isFinite(dateValue) || dateValue <= 0)) return null;
  const date = new Date(dateValue);
  return Number.isFinite(date.getTime()) && date.getTime() > 0 ? date.toISOString() : null;
}
function earliestDate(values) {
  const dates = values.map(billingDate).filter((value) => value !== null);
  if (!dates.length) return null;
  return dates.sort((a, b) => Date.parse(a) - Date.parse(b))[0];
}
function billingDateTime(value) {
  const pad = (part) => String(part).padStart(2, "0");
  return `${value.getFullYear()}-${pad(value.getMonth() + 1)}-${pad(value.getDate())} ${pad(value.getHours())}:${pad(value.getMinutes())}:${pad(value.getSeconds())}`;
}
function slicePeriodRange(now = /* @__PURE__ */ new Date()) {
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  const end = new Date(now);
  end.setHours(23, 59, 59, 0);
  return { SlicePeriodStartTime: billingDateTime(start), SlicePeriodEndTime: billingDateTime(end) };
}
function datesForCategory(summary, packages, codes, paidPackages, freePackages, showRefresh) {
  if (!summary) return null;
  const selectedCodes = new Set(packages.filter((pkg) => codes.has(pkg.PackageCode)).map((pkg) => pkg.PackageCode));
  const needsPaid = [...selectedCodes].some((code) => PAID_PACKAGE_CODES.has(code));
  const needsFree = [...selectedCodes].some((code) => FREE_PACKAGE_CODES.has(code));
  if ([...selectedCodes].some((code) => !PAID_PACKAGE_CODES.has(code) && !FREE_PACKAGE_CODES.has(code))) {
    return summary;
  }
  if (needsPaid && paidPackages === null || needsFree && freePackages === null) return summary;
  const datePackages = [
    ...needsPaid ? paidPackages ?? [] : [],
    ...needsFree ? freePackages ?? [] : []
  ].filter((pkg) => pkg && selectedCodes.has(pkg.PackageCode));
  const remainingByCode = /* @__PURE__ */ new Map();
  for (const pkg of packages) {
    const code = typeof pkg?.PackageCode === "string" ? pkg.PackageCode : null;
    const remaining = pkg ? resourceCapacity(pkg.CycleRemainCapacity) : null;
    if (!code || remaining === null) continue;
    remainingByCode.set(code, (remainingByCode.get(code) ?? 0) + remaining);
  }
  const liveDatePackages = datePackages.filter((pkg) => {
    const own = resourceCapacity(pkg?.CycleRemainCapacity);
    if (own !== null) return own > 0;
    const code = typeof pkg?.PackageCode === "string" ? pkg.PackageCode : null;
    const remaining = code !== null ? remainingByCode.get(code) : void 0;
    return remaining === void 0 || remaining > 0;
  });
  const expiryValues = liveDatePackages.map((pkg) => pkg.DeductionEndTime || pkg.ExpiredTime || pkg.CycleEndTime);
  const refreshValues = showRefresh ? datePackages.map((pkg) => {
    const cycleEnd = billingDate(pkg.CycleEndTime);
    return cycleEnd ? Date.parse(cycleEnd) + 1e3 : null;
  }) : [];
  return {
    ...summary,
    nextRefresh: earliestDate(refreshValues),
    earliestExpiry: earliestDate(expiryValues)
  };
}
function rewardSource(pkg) {
  const raw = nonEmptyString(pkg?.PackageName);
  if (!raw) return "WorkBuddy reward";
  if (/成长计划/.test(raw)) return "Growth plan reward";
  if (/注册积分|注册奖励/.test(raw)) return "Registration reward";
  if (/加油站签到/.test(raw)) return "Buddy Gas Station check-in";
  if (/官方活动/.test(raw)) return "Official event reward";
  if (/[\u3400-\u9fff]/.test(raw)) return "WorkBuddy reward";
  return raw;
}
function rewardCreditPackage(pkg) {
  const primaryTotal = resourceCapacity(pkg.CapacitySizePrecise);
  const primary = primaryTotal !== null && primaryTotal > 0;
  const total = primary ? primaryTotal : resourceCapacity(pkg.CycleCapacitySizePrecise);
  const suppliedUsed = resourceCapacity(primary ? pkg.CapacityUsedPrecise : pkg.CycleCapacityUsedPrecise);
  const suppliedRemaining = resourceCapacity(primary ? pkg.CapacityRemainPrecise : pkg.CycleCapacityRemainPrecise);
  const used = suppliedUsed ?? (total !== null && suppliedRemaining !== null ? Math.max(0, total - suppliedRemaining) : null);
  return {
    remaining: total !== null && used !== null ? Math.max(0, total - used) : null,
    used,
    expiresAt: billingDate(pkg.DeductionEndTime) ?? billingDate(pkg.ExpiredTime) ?? billingDate(pkg.CycleEndTime),
    source: rewardSource(pkg)
  };
}
function nonEmptyString(value) {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}
function phoneFromLabel(label) {
  if (!label) return null;
  if (/^\d{6,}$/.test(label)) return label;
  return label.match(/\((\d{6,})\)/)?.[1] ?? null;
}
function accountClaim(payload, keys) {
  for (const key of keys) {
    const value = nonEmptyString(payload?.[key]);
    if (value) return value;
  }
  return null;
}
function decodeJwt(token) {
  try {
    const parts = token.split(".");
    if (parts.length !== 3 || !parts[1]) return null;
    const payload = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    const pad = "=".repeat((4 - payload.length % 4) % 4);
    const decoded = JSON.parse(Buffer.from(payload + pad, "base64").toString("utf8"));
    return decoded && typeof decoded === "object" && !Array.isArray(decoded) ? decoded : null;
  } catch {
    return null;
  }
}
var WorkBuddyService = class _WorkBuddyService {
  static REQUEST_TIMEOUT_MS = 8e3;
  integration;
  storage;
  fetcher;
  environment;
  cachedSummary = null;
  cachedAt = 0;
  inFlightGet = null;
  inFlightGeneration = 0;
  cacheGeneration = 0;
  inFlightCheckin = null;
  constructor(ctx, fetcher = fetch, environment = DEFAULT_ENV) {
    this.integration = ctx.integration;
    this.storage = ctx.storage;
    this.fetcher = fetcher;
    this.environment = environment;
  }
  async listConnections() {
    const connections = [];
    const seen = /* @__PURE__ */ new Set();
    for (const integrationID of ["codebuddy", "workbuddy"]) {
      if (typeof this.integration.get !== "function") continue;
      try {
        const response = await this.integration.get({ integrationID });
        const list = response?.data?.connections;
        if (!Array.isArray(list)) continue;
        for (const connection of list) {
          if (!connection || typeof connection !== "object") continue;
          const identityConnection = {
            type: typeof connection.type === "string" ? connection.type : void 0,
            id: typeof connection.id === "string" ? connection.id : void 0,
            name: typeof connection.name === "string" ? connection.name : void 0
          };
          const connectionId = workBuddyConnectionKey(integrationID, identityConnection);
          if (!connectionId || seen.has(connectionId)) continue;
          seen.add(connectionId);
          connections.push({
            integrationID,
            connection,
            connectionId,
            identity: { integrationID, connection: identityConnection }
          });
        }
      } catch {
      }
    }
    return connections;
  }
  async assignedConnections() {
    try {
      const connections = await this.listConnections();
      const providerIds = await readWorkBuddyProviderIds(this.storage, connections.map((item) => item.identity));
      return connections.flatMap((connection, index) => {
        const providerId = providerIds[index];
        return providerId ? [{ ...connection, providerId }] : [];
      }).sort((a, b) => Number(a.providerId.slice(10)) - Number(b.providerId.slice(10)));
    } catch {
      return [];
    }
  }
  async getAccountCredentials(connection) {
    try {
      const credential = await this.integration.connection.resolve(connection);
      const token = credential?.type === "oauth" ? nonEmptyString(credential.access) : credential?.type === "key" ? nonEmptyString(credential.key) : null;
      if (!token) return null;
      const payload = decodeJwt(token);
      const uid = accountClaim(payload, ["uid", "user_id", "userId", "sub"]);
      return { token, uid, payload };
    } catch {
      return null;
    }
  }
  buildHeaders(token, uid) {
    const headers = {
      Accept: "application/json",
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
      "X-Domain": this.environment.domain,
      // The billing endpoint rejects generic runtime user agents. Match the
      // existing WorkBuddy provider's client identification.
      "User-Agent": "VSCode/1.119.0 CodeBuddy/4.9.29177644"
    };
    if (uid) headers["X-User-Id"] = uid;
    return headers;
  }
  request(input, init) {
    return this.fetcher(input, {
      ...init,
      signal: AbortSignal.timeout(_WorkBuddyService.REQUEST_TIMEOUT_MS)
    });
  }
  async fetchResourcePackages(token, uid, packageCodes, free) {
    const accounts = [];
    let totalCount = 0;
    for (let pageNumber = 1; pageNumber <= RESOURCE_MAX_PAGES; pageNumber++) {
      const body = {
        PageNumber: pageNumber,
        PageSize: RESOURCE_PAGE_SIZE,
        Status: [0, 3],
        PackageCodes: packageCodes,
        ...free ? slicePeriodRange() : { NeedRenewInfo: true }
      };
      try {
        const response = await this.request(
          `${this.environment.serverUrl}/billing/meter/get-user-resource-${free ? "free" : "paid"}-packages`,
          {
            method: "POST",
            headers: this.buildHeaders(token, uid),
            body: JSON.stringify(body)
          }
        );
        if (!response.ok) return null;
        const json = await response.json();
        const data = json?.data;
        if (json?.code !== 0 || !Array.isArray(data?.Accounts)) return null;
        accounts.push(...data.Accounts);
        const pageTotal = finiteNonNegative(data.TotalCount);
        if (pageTotal !== null) totalCount = pageTotal;
        if (data.Accounts.length < RESOURCE_PAGE_SIZE || totalCount > 0 && accounts.length >= totalCount) return accounts;
      } catch {
        return null;
      }
    }
    return totalCount > accounts.length || accounts.length >= RESOURCE_PAGE_SIZE * RESOURCE_MAX_PAGES ? null : accounts;
  }
  async fetchRewardDetails(token, uid, expired) {
    const now = /* @__PURE__ */ new Date();
    const start = new Date(now);
    start.setFullYear(start.getFullYear() - 101);
    const records = [];
    const seen = /* @__PURE__ */ new Set();
    let fetched = 0;
    for (let pageNumber = 1; pageNumber <= RESOURCE_MAX_PAGES; pageNumber++) {
      const body = {
        PageNumber: pageNumber,
        PageSize: RESOURCE_PAGE_SIZE,
        PackageCodes: [...REWARD_CODES],
        IsDisplayTotalInfo: true,
        ...expired ? { Status: [2, 3], PackageEndTimeRangeBegin: billingDateTime(start), PackageEndTimeRangeEnd: billingDateTime(now), OrderBy: "endTime", SortBy: "desc" } : { Status: [0, 3], OnlyValidPeriod: true }
      };
      try {
        const response = await this.request(`${this.environment.serverUrl}/billing/meter/get-user-resource-free-packages`, {
          method: "POST",
          headers: this.buildHeaders(token, uid),
          body: JSON.stringify(body)
        });
        if (!response.ok) return null;
        const json = await response.json();
        const data = json?.data;
        if (json?.code !== 0 || !Array.isArray(data?.Accounts)) return null;
        fetched += data.Accounts.length;
        for (const pkg of data.Accounts) {
          if (!pkg || typeof pkg !== "object") return null;
          if (pkg.CapacityType === 4) continue;
          const id = nonEmptyString(pkg.ResourceId);
          if (!id) return null;
          if (seen.has(id)) continue;
          seen.add(id);
          records.push(rewardCreditPackage(pkg));
        }
        const total = finiteNonNegative(data.TotalCount);
        if (total !== null && fetched >= total) return records;
        if (data.Accounts.length < RESOURCE_PAGE_SIZE) return total !== null && fetched < total ? null : records;
      } catch {
        return null;
      }
    }
    return null;
  }
  async fetchCheckinStatus(token, uid) {
    try {
      const response = await this.request(`${this.environment.serverUrl}/v2/billing/meter/checkin-activity-status`, {
        method: "POST",
        headers: this.buildHeaders(token, uid),
        body: "{}"
      });
      if (!response.ok) return null;
      const json = await response.json();
      const data = json?.data;
      if (json?.code !== 0 || !data || typeof data !== "object" || data.active !== true || typeof data.today_checked_in !== "boolean") return null;
      const streakDays = finiteNonNegative(data.streak_days);
      return {
        active: true,
        todayCheckedIn: data.today_checked_in,
        streakDays: streakDays !== null && Number.isInteger(streakDays) ? streakDays : null
      };
    } catch {
      return null;
    }
  }
  async claimDailyCheckin(token, uid) {
    try {
      const response = await this.request(`${this.environment.serverUrl}/v2/billing/meter/daily-checkin`, {
        method: "POST",
        headers: this.buildHeaders(token, uid),
        body: "{}"
      });
      const json = await response.json();
      const claimData = json?.credit !== void 0 || json?.streak_days !== void 0 ? json : json?.data;
      const credit = finiteNonNegative(claimData?.credit);
      const streakDays = finiteNonNegative(claimData?.streak_days);
      if (response.ok && json?.code === 0 && credit !== null && streakDays !== null && Number.isInteger(streakDays)) {
        return { success: true, credit, streakDays };
      }
      return { success: false, credit: null, streakDays: null, msg: "Check-in failed" };
    } catch {
      return { success: false, credit: null, streakDays: null, msg: "Check-in request failed or timed out" };
    }
  }
  async fetchResourceSummary(token, uid) {
    const urls = [
      `${this.environment.serverUrl}/billing/meter/get-user-resource-summary`,
      `${this.environment.serverUrl}/v2/billing/meter/get-user-resource-summary`
    ];
    for (const url of urls) {
      try {
        const response = await this.request(url, {
          method: "POST",
          headers: this.buildHeaders(token, uid),
          body: "{}"
        });
        if (!response.ok) continue;
        const json = await response.json();
        const packages = json?.data?.Packages;
        if (json?.code !== 0 || !Array.isArray(packages)) continue;
        let totalCredits = 0;
        let recentUsed = 0;
        let cycleTotal = 0;
        let valid = true;
        for (const pkg of packages) {
          if (!pkg || typeof pkg !== "object") {
            valid = false;
            break;
          }
          const remaining = resourceCapacity(pkg.CycleRemainCapacity);
          const used = resourceCapacity(pkg.CycleUsedCapacity);
          const total = resourceCapacity(pkg.CycleTotalCapacity);
          if (remaining === null || used === null) {
            valid = false;
            break;
          }
          totalCredits += remaining;
          recentUsed += used;
          if (total === null || cycleTotal === null || !Number.isFinite(cycleTotal + total)) cycleTotal = null;
          else cycleTotal += total;
        }
        if (!valid || !Number.isFinite(totalCredits) || !Number.isFinite(recentUsed)) continue;
        const categoriesComplete = packages.every((pkg) => typeof pkg.PackageCode === "string" && (BASE_CODES.has(pkg.PackageCode) || REWARD_CODES.has(pkg.PackageCode) || OTHER_CODES.has(pkg.PackageCode)));
        let baseCredits = categoriesComplete ? categorySummary(packages, BASE_CODES) : null;
        let rewardCredits = categoriesComplete ? categorySummary(packages, REWARD_CODES) : null;
        let rewardPackages = null;
        if (baseCredits || rewardCredits) {
          const selectedCodes = new Set(packages.filter((pkg) => BASE_CODES.has(pkg.PackageCode) || REWARD_CODES.has(pkg.PackageCode)).map((pkg) => pkg.PackageCode));
          const paidCodes = [...selectedCodes].filter((code) => PAID_PACKAGE_CODES.has(code));
          const freeCodes = [...selectedCodes].filter((code) => FREE_PACKAGE_CODES.has(code));
          const [paidPackages, freePackages] = await Promise.all([
            paidCodes.length ? this.fetchResourcePackages(token, uid, paidCodes, false) : Promise.resolve([]),
            freeCodes.length ? this.fetchResourcePackages(token, uid, freeCodes, true) : Promise.resolve([])
          ]);
          baseCredits = datesForCategory(baseCredits, packages, BASE_CODES, paidPackages, freePackages, true);
          rewardCredits = datesForCategory(rewardCredits, packages, REWARD_CODES, paidPackages, freePackages, false);
        }
        if (categoriesComplete) {
          const [valid2, expired] = await Promise.all([
            this.fetchRewardDetails(token, uid, false),
            this.fetchRewardDetails(token, uid, true)
          ]);
          rewardPackages = { valid: valid2, expired };
          if (rewardCredits) {
            const complete = valid2 !== null && valid2.every((pkg) => pkg.remaining !== null && (pkg.remaining === 0 || pkg.expiresAt !== null));
            rewardCredits = {
              ...rewardCredits,
              earliestExpiry: complete ? earliestDate(valid2.filter((pkg) => pkg.remaining > 0).map((pkg) => pkg.expiresAt)) : null
            };
          }
        }
        const normalizedTotal = normalizedCapacity(totalCredits);
        const normalizedUsed = normalizedCapacity(recentUsed);
        if (normalizedTotal === null || normalizedUsed === null) continue;
        return {
          totalCredits: normalizedTotal,
          overviewCredits: {
            remaining: normalizedTotal,
            total: cycleTotal,
            used: normalizedUsed,
            nextRefresh: null,
            earliestExpiry: null
          },
          baseCredits,
          rewardCredits,
          rewardCreditPackages: rewardPackages,
          monthlyGrant: null,
          bonusRewards: null,
          recentUsed: normalizedUsed,
          // CycleEndTime is not a verified account-level expiry contract.
          earliestExpiry: null
        };
      } catch {
      }
    }
    return null;
  }
  async buildSummary() {
    const connections = await this.assignedConnections();
    const accounts = await Promise.all(connections.map(async (connection) => {
      const providerId = connection.providerId;
      const credentials = await this.getAccountCredentials(connection.connection);
      const payload = credentials?.payload ?? null;
      const label = nonEmptyString(connection.connection.label);
      const phone = accountClaim(payload, ["phone_number", "phone", "mobile"]) ?? phoneFromLabel(label);
      const nick = accountClaim(payload, ["nickname", "name", "preferred_username"]) ?? phone ?? label;
      const checkin = credentials ? await this.fetchCheckinStatus(credentials.token, credentials.uid) : null;
      const resource = credentials ? await this.fetchResourceSummary(credentials.token, credentials.uid) : null;
      return {
        providerId,
        connectionId: connection.connectionId,
        nick,
        phone,
        uid: credentials?.uid ?? null,
        domain: this.environment.domain,
        modelsCount: null,
        sampleModel: null,
        totalCredits: resource?.totalCredits ?? null,
        overviewCredits: resource?.overviewCredits ?? null,
        baseCredits: resource?.baseCredits ?? null,
        rewardCredits: resource?.rewardCredits ?? null,
        rewardCreditPackages: resource?.rewardCreditPackages ?? null,
        monthlyGrant: resource?.monthlyGrant ?? null,
        bonusRewards: resource?.bonusRewards ?? null,
        recentUsed: resource?.recentUsed ?? null,
        earliestExpiry: resource?.earliestExpiry ?? null,
        streakDays: checkin?.streakDays ?? null,
        checkedInToday: checkin?.todayCheckedIn ?? null
      };
    }));
    return {
      accounts,
      combinedBalanceText: formatCombinedBalance(accounts),
      lastUpdated: Date.now(),
      stale: false
    };
  }
  async get(options) {
    if (this.inFlightCheckin) {
      await this.inFlightCheckin;
      await this.inFlightGet?.catch(() => {
      });
      return this.get({ refresh: true });
    }
    const now = Date.now();
    if (!options?.refresh && this.cachedSummary && now - this.cachedAt < 3e4) return this.cachedSummary;
    if (this.inFlightGet) {
      if (this.inFlightGeneration === this.cacheGeneration) return this.inFlightGet;
      await this.inFlightGet.catch(() => {
      });
      return this.get({ refresh: true });
    }
    const generation = this.cacheGeneration;
    this.inFlightGeneration = generation;
    this.inFlightGet = this.buildSummary().then((summary) => {
      if (generation === this.cacheGeneration) {
        this.cachedSummary = summary;
        this.cachedAt = Date.now();
      }
      return summary;
    }).finally(() => {
      this.inFlightGet = null;
    });
    return this.inFlightGet;
  }
  async checkinAll() {
    if (this.inFlightCheckin) return this.inFlightCheckin;
    this.cacheGeneration++;
    this.inFlightCheckin = this.performCheckinAll().finally(() => {
      this.cacheGeneration++;
      this.inFlightCheckin = null;
    });
    return this.inFlightCheckin;
  }
  async performCheckinAll() {
    const current = await this.buildSummary();
    const connections = await this.assignedConnections();
    const connectionMap = new Map(connections.map((connection) => [connection.connectionId, connection]));
    const results = [];
    let claimedCount = 0;
    let totalAdded = 0;
    for (const account of current.accounts) {
      const connection = connectionMap.get(account.connectionId);
      if (!connection || connection.providerId !== account.providerId) {
        results.push({ providerId: account.providerId, success: false, creditAdded: 0, streakDays: account.streakDays ?? 0, message: "Connection changed; refresh and try again" });
        continue;
      }
      const credentials = await this.getAccountCredentials(connection.connection);
      if (!credentials || account.uid === null || credentials.uid !== account.uid) {
        results.push({ providerId: account.providerId, success: false, creditAdded: 0, streakDays: account.streakDays ?? 0, message: "Account identity could not be verified" });
        continue;
      }
      const status = await this.fetchCheckinStatus(credentials.token, credentials.uid);
      if (!status) {
        results.push({ providerId: account.providerId, success: false, creditAdded: 0, streakDays: account.streakDays ?? 0, message: "Check-in status unavailable; no claim was attempted" });
        continue;
      }
      if (status.todayCheckedIn) {
        account.checkedInToday = true;
        if (status.streakDays !== null) account.streakDays = status.streakDays;
        results.push({ providerId: account.providerId, success: true, creditAdded: 0, streakDays: account.streakDays ?? 0, message: "Already checked in today" });
        continue;
      }
      const claim = await this.claimDailyCheckin(credentials.token, credentials.uid);
      if (!claim.success || claim.credit === null || claim.streakDays === null) {
        results.push({ providerId: account.providerId, success: false, creditAdded: 0, streakDays: account.streakDays ?? 0, message: claim.msg ?? "Check-in response was not validated" });
        continue;
      }
      account.checkedInToday = true;
      account.streakDays = claim.streakDays;
      claimedCount++;
      totalAdded += claim.credit;
      results.push({ providerId: account.providerId, success: true, creditAdded: claim.credit, streakDays: claim.streakDays });
    }
    current.combinedBalanceText = formatCombinedBalance(current.accounts);
    current.stale = claimedCount > 0;
    this.cachedSummary = null;
    this.cachedAt = 0;
    return {
      results,
      claimedCount,
      totalAdded,
      accounts: current.accounts,
      combinedBalanceText: current.combinedBalanceText
    };
  }
};
function formatCombinedBalance(accounts) {
  if (!accounts.some((account) => account.totalCredits !== null)) return "";
  const credits = new Intl.NumberFormat(void 0, { maximumFractionDigits: 0 });
  return accounts.map(({ totalCredits: value }) => typeof value === "number" && Number.isFinite(value) ? credits.format(value) : "\u2014").join(" / ");
}

// src/workbuddy/server/index.ts
async function setupWorkBuddyServer(ctx) {
  const teardownAuth = await setupWorkBuddyAuth(ctx);
  const teardownProviders = await setupWorkBuddyProviders(ctx);
  const workbuddy = new WorkBuddyService(ctx);
  await ctx.rpc.register(WorkBuddyRpc, {
    get: async (input) => workbuddy.get(input),
    checkinAll: async () => workbuddy.checkinAll()
  });
  return async () => {
    await teardownProviders?.();
    await teardownAuth?.();
  };
}

// src/plugin/server/index.ts
var index_default = Plugin2.define({
  id: "opencode-desktop-manager",
  async setup(ctx) {
    await setupCopilotUsageServer(ctx);
    const teardownIcaUsage = await setupIcaUsageServer(ctx);
    const teardownDiagnostics = await setupRequestDiagnosticsServer(ctx);
    const teardownWorkBuddy = await setupWorkBuddyServer(ctx);
    const proxy = await setupProviderProxyServer(ctx);
    const requiresSession = (providerID) => proxy.gate.requiresSession(providerID);
    const teardownRightPhrase = await setupRightPhraseServer(ctx, requiresSession);
    const teardownModelTester = await setupModelTesterServer(ctx, requiresSession);
    const teardownFusion = await setupCopilotFusionServer(ctx, () => proxy.gate.blocksFusionDirect());
    return async () => {
      teardownRightPhrase();
      teardownModelTester();
      await teardownDiagnostics?.();
      await teardownIcaUsage();
      await proxy.teardown();
      await teardownWorkBuddy();
      await teardownFusion();
    };
  }
});
export {
  index_default as default
};

// AgentCite store — API keys + daily quota, backed by Upstash Redis (REDIS_URL).
// Keys are namespaced `agentcite:` so reuse of a shared Redis instance is safe.
// Quota counters expire at end of UTC day. Connection is a warm-instance
// singleton (Vercel reuses the function instance across invocations).

const { createClient } = require('redis');

const TIERS = {
  free: { dailyLimit: 25, label: 'free' },
  pro: { dailyLimit: 5000, label: 'pro' },
};

let _client = null;
let _connecting = null;

async function client() {
  if (_client && _client.isOpen) return _client;
  if (_connecting) return _connecting;
  const url = process.env.REDIS_URL;
  if (!url) throw new Error('REDIS_URL not configured');
  const c = createClient({ url, socket: { connectTimeout: 5000, reconnectStrategy: (r) => (r > 3 ? false : 200) } });
  c.on('error', () => {}); // swallow; callers handle failures
  _connecting = c.connect().then(() => { _client = c; _connecting = null; return c; });
  return _connecting;
}

function todayUTC() {
  return new Date().toISOString().slice(0, 10); // YYYY-MM-DD
}
function secondsUntilEODUTC() {
  const now = new Date();
  const eod = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1, 0, 0, 0));
  return Math.max(60, Math.ceil((eod - now) / 1000));
}

// Resolve the caller's identity + tier. API key (pro) takes precedence; else
// anonymous free tier keyed by IP.
async function resolveIdentity({ apiKey, ip }) {
  if (apiKey) {
    try {
      const c = await client();
      const rec = await c.hGetAll(`agentcite:key:${apiKey}`);
      if (rec && rec.tier && rec.status !== 'revoked') {
        return { id: `key:${apiKey}`, tier: rec.tier in TIERS ? rec.tier : 'pro', authed: true };
      }
    } catch (_) { /* fall through to free on store error */ }
    return { id: `badkey`, tier: 'free', authed: false, invalidKey: true };
  }
  return { id: `ip:${ip || 'unknown'}`, tier: 'free', authed: false };
}

// Atomically increment + check the daily quota. Returns {allowed, limit, used, remaining, resetInSeconds}.
async function checkAndConsume(identity) {
  const tier = TIERS[identity.tier] || TIERS.free;
  const k = `agentcite:quota:${identity.id}:${todayUTC()}`;
  let used = 1;
  try {
    const c = await client();
    used = await c.incr(k);
    if (used === 1) await c.expire(k, secondsUntilEODUTC());
  } catch (_) {
    // Store unavailable → fail OPEN for the free read API (don't break the product
    // on a transient Redis blip), but never grant pro limits.
    return { allowed: true, limit: tier.dailyLimit, used: 0, remaining: tier.dailyLimit, resetInSeconds: secondsUntilEODUTC(), degraded: true };
  }
  const allowed = used <= tier.dailyLimit;
  return {
    allowed,
    limit: tier.dailyLimit,
    used,
    remaining: Math.max(0, tier.dailyLimit - used),
    resetInSeconds: secondsUntilEODUTC(),
  };
}

// Provision a new API key (called by the Stripe webhook on successful payment).
async function createApiKey({ tier = 'pro', email = null, stripeCustomer = null }) {
  const key = 'ak_' + require('crypto').randomBytes(24).toString('hex');
  const c = await client();
  await c.hSet(`agentcite:key:${key}`, {
    tier, status: 'active', email: email || '', stripe_customer: stripeCustomer || '',
    created: new Date().toISOString(),
  });
  if (email) await c.set(`agentcite:email:${email}`, key);
  return key;
}

module.exports = { TIERS, resolveIdentity, checkAndConsume, createApiKey, client };

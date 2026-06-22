// GET /api/cite?topic=...&n=5&since=YYYY
// Fabrication-free, DOI-backed citations (openAlex, CC0). Free tier is rate-
// limited by IP; pass an API key (X-API-Key header or ?key=) for the Pro tier.

const { getCitations, CiteError } = require('../lib/citations');
const { resolveIdentity, checkAndConsume } = require('../lib/store');

function clientIp(req) {
  const xff = req.headers['x-forwarded-for'];
  if (xff) return xff.split(',')[0].trim();
  return req.headers['x-real-ip'] || (req.socket && req.socket.remoteAddress) || 'unknown';
}

module.exports = async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-API-Key');
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'GET') return res.status(405).json({ error: 'method_not_allowed' });

  const q = req.query || {};
  const topic = (q.topic || q.q || '').toString();
  const n = Math.min(Math.max(parseInt(q.n, 10) || 5, 1), 50);
  const since = q.since ? parseInt(q.since, 10) : null;
  if (!topic.trim()) return res.status(400).json({ error: 'missing_topic', detail: 'pass ?topic=' });

  // identity + quota
  const apiKey = (req.headers['x-api-key'] || (req.headers.authorization || '').replace(/^Bearer\s+/i, '') || q.key || '').toString().trim() || null;
  const identity = await resolveIdentity({ apiKey, ip: clientIp(req) });
  const quota = await checkAndConsume(identity);
  res.setHeader('X-RateLimit-Limit', String(quota.limit));
  res.setHeader('X-RateLimit-Remaining', String(quota.remaining));
  res.setHeader('X-RateLimit-Reset', String(quota.resetInSeconds));
  res.setHeader('X-AgentCite-Tier', identity.tier);
  if (!quota.allowed) {
    res.setHeader('Retry-After', String(quota.resetInSeconds));
    return res.status(429).json({
      error: 'quota_exceeded',
      tier: identity.tier,
      limit: quota.limit,
      detail: identity.tier === 'free'
        ? `Free tier is ${quota.limit} calls/day. Upgrade to Pro for higher limits.`
        : `Daily limit of ${quota.limit} reached. Resets in ${Math.ceil(quota.resetInSeconds / 3600)}h.`,
      upgrade_url: '/pricing',
    });
  }

  try {
    const result = await getCitations(topic, { n, since: since && since > 1900 ? since : null });
    res.setHeader('Cache-Control', 's-maxage=3600, stale-while-revalidate=86400');
    return res.status(200).json({ ...result, tier: identity.tier });
  } catch (e) {
    if (e instanceof CiteError) {
      const status = e.status === 429 ? 429 : e.status === 400 ? 400 : 502;
      return res.status(status).json({ error: 'citation_error', detail: e.message });
    }
    return res.status(500).json({ error: 'internal_error', detail: e.message });
  }
};

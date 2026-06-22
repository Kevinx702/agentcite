// GET /api/health — liveness + upstream check.
module.exports = async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  const out = { status: 'ok', service: 'agentcite', ts: new Date().toISOString() };
  try {
    const r = await fetch('https://api.openalex.org/works?per_page=1&select=id', {
      headers: { 'User-Agent': 'AgentCite/0.1' },
      signal: AbortSignal.timeout(8000),
    });
    out.openalex = r.ok ? 'reachable' : `http_${r.status}`;
  } catch (e) {
    out.openalex = 'unreachable';
    out.status = 'degraded';
  }
  res.status(out.status === 'ok' ? 200 : 503).json(out);
};

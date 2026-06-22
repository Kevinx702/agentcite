// AgentCite core — fabrication-free citation sourcing via the openAlex REST API.
//
// Pure HTTP (no Go binary, no key) so it runs in any serverless runtime. Mirrors
// the proven logic of GiftedPicks' scripts/citation_magnet.py: most-cited
// peer-reviewed works for a topic, every record carrying a resolvable DOI.
// openAlex data is CC0; we add a polite mailto when OPENALEX_MAILTO is set.

const OPENALEX = 'https://api.openalex.org/works';

class CiteError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status; // upstream/openAlex HTTP status, for the API layer to map
  }
}

function buildUrl(topic, n, since) {
  const filters = ['type:article'];
  if (since) filters.push(`from_publication_date:${since}-01-01`);
  // Keep openAlex's RELEVANCE ranking (its default with `search`) — empirically
  // its top results are on-topic and well-cited. Do NOT re-sort by raw
  // cited_by_count: that floats globally-high-citation papers that merely
  // contain the query words (e.g. a genomics-methods paper for a "red light
  // therapy hair growth" query). cited_by_count is returned as a signal, not a
  // sort key. type:article keeps it peer-reviewed.
  const want = Math.min(Math.max(n, 1), 50);
  const params = new URLSearchParams({
    search: topic,
    filter: filters.join(','),
    per_page: String(want),
    select: 'id,display_name,publication_year,doi,cited_by_count,authorships,primary_location',
  });
  const mailto = process.env.OPENALEX_MAILTO;
  if (mailto) params.set('mailto', mailto);
  return `${OPENALEX}?${params.toString()}`;
}

function shapeWork(w) {
  const authorships = Array.isArray(w.authorships) ? w.authorships : [];
  const authors = authorships
    .map((a) => a && a.author && a.author.display_name)
    .filter(Boolean);
  const doiUrl = w.doi || null;
  return {
    title: w.display_name || null,
    authors,
    first_author: authors[0] || null,
    year: w.publication_year || null,
    doi: doiUrl ? doiUrl.replace('https://doi.org/', '') : null,
    doi_url: doiUrl,
    cited_by_count: typeof w.cited_by_count === 'number' ? w.cited_by_count : null,
    venue: (w.primary_location && w.primary_location.source && w.primary_location.source.display_name) || null,
    openalex_id: w.id || null,
  };
}

function toMarkdown(topic, works) {
  const lines = [`### Sources — ${topic}`, ''];
  if (!works.length) {
    lines.push('_No peer-reviewed works found for this query._');
  }
  for (const w of works) {
    let who = w.first_author || 'Unknown';
    if (w.authors.length > 1) who += ' et al.';
    const yr = w.year ? ` (${w.year})` : '';
    const venue = w.venue ? ` — *${w.venue}*` : '';
    const cited = w.cited_by_count != null ? ` · cited ${w.cited_by_count}×` : '';
    if (w.doi_url) {
      lines.push(`- ${who}${yr}. ${w.title}${venue}. [${w.doi}](${w.doi_url})${cited}`);
    } else {
      lines.push(`- ${who}${yr}. ${w.title}${venue}${cited}`);
    }
  }
  lines.push('', '_Citations sourced live from openAlex (CC0). Verify each DOI resolves before publishing._');
  return lines.join('\n');
}

/**
 * getCitations — the one function the API + MCP both call.
 * @returns {Promise<{topic, count, works, markdown, source}>}
 * @throws {CiteError}
 */
async function getCitations(topic, { n = 5, since = null } = {}) {
  if (!topic || !String(topic).trim()) {
    throw new CiteError('topic is required', 400);
  }
  const url = buildUrl(String(topic).trim(), n, since);
  let res;
  try {
    res = await fetch(url, {
      headers: { 'User-Agent': 'AgentCite/0.1 (+https://agentcite.vercel.app)' },
      signal: AbortSignal.timeout(15000),
    });
  } catch (e) {
    throw new CiteError(`openAlex request failed: ${e.message}`, 502);
  }
  if (!res.ok) {
    throw new CiteError(`openAlex returned HTTP ${res.status}`, res.status === 429 ? 429 : 502);
  }
  const body = await res.json();
  const works = Array.isArray(body.results) ? body.results.map(shapeWork) : [];
  return {
    topic,
    count: works.length,
    works,
    markdown: toMarkdown(topic, works),
    source: 'openalex',
  };
}

module.exports = { getCitations, CiteError };

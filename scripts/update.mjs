// Torn's Most Wanted — daily updater.
// Pulls the top POOL_SIZE players by criminal offences from Torn's Hall of
// Fame, then each player's Jail + Criminal Offenses personal-stat categories,
// ranks by offences minus times jailed, and writes data/leaderboard.json.
// The Torn API key comes from the TORN_API_KEY environment variable
// (a GitHub Actions secret) and is never logged or written to disk.
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const API = 'https://api.torn.com/v2';
const KEY = process.env.TORN_API_KEY || '';
const POOL_SIZE = Number(process.env.POOL_SIZE || 800);
const SHOW = Number(process.env.SHOW || 500);
const RATE_PER_MIN = Number(process.env.RATE_PER_MIN || 75);
const LIMIT = Number(process.env.LIMIT || 0); // test runs: cap pool size

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Global pacing: Torn allows 100 calls/min per user across all keys.
// We stay at RATE_PER_MIN by spacing request starts.
let nextSlot = 0;
async function pace() {
  const interval = 60000 / RATE_PER_MIN;
  const now = Date.now();
  const start = Math.max(now, nextSlot);
  nextSlot = start + interval;
  if (start > now) await sleep(start - now);
}

function redact(text) {
  return KEY ? String(text).split(KEY).join('[key]') : String(text);
}

async function torn(pathname, params = {}) {
  const url = new URL(API + pathname);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, String(v));
  url.searchParams.set('comment', 'TornMostWanted');
  let lastErr;
  for (let attempt = 0; attempt < 4; attempt++) {
    await pace();
    try {
      const res = await fetch(url, { headers: { accept: 'application/json', authorization: `ApiKey ${KEY}` } });
      const body = await res.json().catch(() => null);
      if (body && body.error) {
        const code = body.error.code;
        const msg = body.error.error || 'Torn API error';
        // 5 = too many requests, 8 = IP block, 17 = backend error: back off and retry.
        if ((code === 5 || code === 8 || code === 17) && attempt < 3) {
          await sleep(15000 * (attempt + 1));
          continue;
        }
        throw new Error(`Torn API error ${code}: ${msg} (${pathname})`);
      }
      if (!res.ok) throw new Error(`HTTP ${res.status} (${pathname})`);
      return body;
    } catch (err) {
      lastErr = err;
      if (/Torn API error (1|2|3|4|6|7|9|10|11|12|13|14|15|16|18|19|20|21|22)\b/.test(err.message)) throw err;
      if (attempt < 3) await sleep(3000 * (attempt + 1));
    }
  }
  throw new Error(redact(lastErr?.message || 'request failed'));
}

export function parseHofRows(body) {
  const rows = body?.hof || body?.halloffame || body?.data || [];
  if (!Array.isArray(rows)) return [];
  return rows
    .map((r) => ({
      id: Number(r.id ?? r.user_id ?? r.userid),
      name: String(r.username ?? r.name ?? ''),
      level: Number(r.level ?? 0),
      offences: Number(r.criminal_offenses ?? r.criminaloffenses ?? r.offenses ?? r.offences ?? r.value ?? 0),
      hofPosition: Number(r.position ?? 0),
    }))
    .filter((r) => r.id > 0 && r.name && r.offences > 0);
}

async function fetchPool(size) {
  const cats = ['offences', 'offenses', 'crimes'];
  let lastErr;
  for (const cat of cats) {
    try {
      const pool = [];
      for (let offset = 0; offset < size; offset += 100) {
        const body = await torn('/torn/hof', { cat, limit: 100, offset });
        const rows = parseHofRows(body);
        if (!rows.length) throw new Error(`empty Hall of Fame page (cat=${cat}, offset=${offset})`);
        pool.push(...rows);
        if (rows.length < 100) break;
      }
      const seen = new Map();
      for (const r of pool) if (!seen.has(r.id)) seen.set(r.id, r);
      return { cat, pool: [...seen.values()].slice(0, size) };
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr || new Error('Hall of Fame pull failed');
}

export function extractStats(body) {
  // personalstats may be flat, or nested by category.
  const ps = body?.personalstats || body || {};
  const flat = {};
  const walk = (obj) => {
    if (!obj || typeof obj !== 'object') return;
    for (const [k, v] of Object.entries(obj)) {
      if (typeof v === 'number') flat[k] = v;
      else if (v && typeof v === 'object') walk(v);
    }
  };
  walk(ps);
  // Normalize Torn API v2 nested names to the flat names scorePlayer uses.
  const alias = {
    times_jailed: 'jailed',
    illicit_services: 'illicitservices',
    illegal_production: 'illegalproduction',
    organized_crimes: 'organisedcrimes',
  };
  for (const [from, to] of Object.entries(alias)) {
    if (typeof flat[from] === 'number' && !(to in flat)) flat[to] = flat[from];
  }
  const jail = ps?.jail;
  if (jail && typeof jail === 'object') {
    if (typeof jail.busts?.success === 'number') flat.peoplebusted = jail.busts.success;
    if (typeof jail.busts?.fails === 'number') flat.failedbusts = jail.busts.fails;
    if (typeof jail.bails?.amount === 'number') flat.peoplebought = jail.bails.amount;
    if (typeof jail.bails?.fees === 'number') flat.peopleboughtspent = jail.bails.fees;
  }
  const crimes = ps?.crimes;
  if (crimes && typeof crimes === 'object') {
    const total = crimes.offenses?.total ?? crimes.total;
    if (typeof total === 'number') flat.criminaloffenses = total;
  }
  return flat;
}

async function fetchCategory(id, cats, requiredField) {
  let lastErr;
  for (const cat of cats) {
    try {
      const body = await torn(`/user/${id}/personalstats`, { cat });
      const stats = extractStats(body);
      if (requiredField in stats) return stats;
      lastErr = new Error(`cat=${cat} missing ${requiredField} for ${id}`);
    } catch (err) {
      lastErr = err;
    }
  }
  // Last resort: single-stat request.
  try {
    const body = await torn(`/user/${id}/personalstats`, { stat: requiredField });
    const stats = extractStats(body);
    if (requiredField in stats) return stats;
  } catch (err) {
    lastErr = err;
  }
  throw lastErr || new Error(`stats failed for ${id}`);
}

export function scorePlayer(base, jail, crimes) {
  const offences = Number(crimes.criminaloffenses ?? crimes.total ?? base.offences);
  const jailed = Number(jail.jailed ?? 0);
  const failedBusts = Number(jail.failedbusts ?? 0);
  const raw = offences - jailed;
  // Adjusted: failed-bust jail trips came from busting others out,
  // not from the player's own crimes, so add them back.
  const adjusted = offences - Math.max(0, jailed - failedBusts);
  const breakdown = {};
  for (const k of ['vandalism', 'theft', 'counterfeiting', 'fraud', 'illicitservices',
    'cybercrime', 'extortion', 'illegalproduction', 'organisedcrimes']) {
    if (typeof crimes[k] === 'number') breakdown[k] = crimes[k];
  }
  return {
    id: base.id,
    name: base.name,
    level: base.level,
    profile: `https://www.torn.com/profiles.php?XID=${base.id}`,
    offences,
    jailed,
    failedBusts,
    peopleBusted: Number(jail.peoplebusted ?? 0),
    peopleBailed: Number(jail.peoplebought ?? 0),
    bailFees: Number(jail.peopleboughtspent ?? 0),
    crimesWithoutJail: raw,
    adjusted,
    cleanRate: offences > 0 ? 1 - jailed / offences : 0,
    crimesPerJail: jailed > 0 ? offences / jailed : null,
    breakdown,
  };
}

// Arrest (wanted) reward estimate: about 20% of crime profit since the
// player was last jailed; any jail trip resets it. Profit per crime is
// hidden, so use a wide $1,500-$12,000 range and label it an estimate.
// Tracking starts the first day we see a player and resets on a jailed day,
// so early figures are a floor, not the full bounty.
export function bountyEstimate(offencesSinceJail) {
  return {
    low: Math.round(offencesSinceJail * 1500 * 0.2),
    high: Math.round(offencesSinceJail * 12000 * 0.2),
  };
}

export function rankPlayers(players, previous = {}, today = new Date().toISOString().slice(0, 10)) {
  const sorted = [...players].sort((a, b) =>
    b.crimesWithoutJail - a.crimesWithoutJail || b.offences - a.offences || a.jailed - b.jailed);
  return sorted.map((p, i) => {
    const prev = previous[p.id];
    const offencesDelta = prev ? p.offences - prev.offences : null;
    const jailedDelta = prev ? p.jailed - prev.jailed : null;
    let offencesSinceJail, trackingSince, lastJailedDay;
    if (jailedDelta > 0) {
      offencesSinceJail = 0;
      trackingSince = today;
      lastJailedDay = today;
    } else {
      offencesSinceJail = (prev?.offencesSinceJail ?? 0) + Math.max(0, offencesDelta ?? 0);
      trackingSince = prev?.trackingSince ?? today;
      lastJailedDay = prev?.lastJailedDay ?? null;
    }
    return {
      rank: i + 1,
      ...p,
      rankDelta: prev?.rank ? prev.rank - (i + 1) : null,
      offencesDelta,
      jailedDelta,
      offencesSinceJail,
      trackingSince,
      lastJailedDay,
      bounty: bountyEstimate(offencesSinceJail),
    };
  });
}

async function readJson(file, fallback) {
  try {
    return JSON.parse(await readFile(file, 'utf8'));
  } catch {
    return fallback;
  }
}

async function main() {
  if (!KEY) throw new Error('TORN_API_KEY is not set. Add it as a repository secret named TORN_API_KEY.');
  const poolSize = LIMIT > 0 ? Math.min(LIMIT, POOL_SIZE) : POOL_SIZE;
  console.log(`Fetching top ${poolSize} by criminal offences...`);
  const { cat, pool } = await fetchPool(poolSize);
  console.log(`Hall of Fame ok (cat=${cat}): ${pool.length} players. Checking jail + crime stats...`);

  const players = [];
  const failures = [];
  let done = 0;
  const queue = [...pool];
  async function worker() {
    while (queue.length) {
      const base = queue.shift();
      try {
        const jail = await fetchCategory(base.id, ['jail'], 'jailed');
        const crimes = await fetchCategory(base.id, ['crimes'], 'criminaloffenses')
          .catch(async () => {
            // Some accounts return total offences only via the crimes category
            // under a different field; fall back to the Hall of Fame total.
            return { criminaloffenses: base.offences };
          });
        players.push(scorePlayer(base, jail, crimes));
      } catch (err) {
        failures.push({ id: base.id, error: redact(err.message) });
      }
      done++;
      if (done % 50 === 0) console.log(`  ${done}/${pool.length} checked (${failures.length} failed)`);
    }
  }
  await Promise.all(Array.from({ length: 8 }, worker));

  const successRate = players.length / pool.length;
  console.log(`Checked ${players.length}/${pool.length} (${(successRate * 100).toFixed(1)}%).`);
  if (successRate < 0.9) {
    throw new Error(`Only ${(successRate * 100).toFixed(1)}% of players checked; keeping last good list. First failure: ${failures[0]?.error || 'unknown'}`);
  }

  const stateFile = path.join(ROOT, 'data', 'state.json');
  const previous = await readJson(stateFile, {});
  const ranked = rankPlayers(players, previous);
  const top = ranked.slice(0, SHOW);
  const now = new Date();
  const leaderboard = {
    title: "Torn's Most Wanted — Top 500 Crimes Without Jail",
    updatedAt: now.toISOString(),
    updateNote: 'Updates daily after Torn’s new-day personal-stats snapshot (03:50 TCT). Other players’ stats are daily snapshots, so changes show day over day.',
    poolSize: pool.length,
    checked: players.length,
    method: 'Top pool by criminal offences; ranked by offences minus times jailed. Adjusted score adds back failed busts.',
    players: top,
  };

  const newState = {};
  for (const p of ranked) {
    newState[p.id] = {
      rank: p.rank <= SHOW ? p.rank : null,
      offences: p.offences,
      jailed: p.jailed,
      failedBusts: p.failedBusts,
      offencesSinceJail: p.offencesSinceJail,
      trackingSince: p.trackingSince,
      lastJailedDay: p.lastJailedDay,
    };
  }

  await mkdir(path.join(ROOT, 'data', 'history'), { recursive: true });
  await writeFile(path.join(ROOT, 'data', 'leaderboard.json'), JSON.stringify(leaderboard, null, 2) + '\n');
  await writeFile(stateFile, JSON.stringify(newState, null, 2) + '\n');
  const day = now.toISOString().slice(0, 10);
  await writeFile(
    path.join(ROOT, 'data', 'history', `${day}.json`),
    JSON.stringify({ date: day, updatedAt: leaderboard.updatedAt, players: top.map((p) => ({
      rank: p.rank, id: p.id, name: p.name, offences: p.offences, jailed: p.jailed,
      crimesWithoutJail: p.crimesWithoutJail, adjusted: p.adjusted,
    })) }, null, 2) + '\n',
  );
  console.log(`Wrote top ${top.length}. #1: ${top[0]?.name} — ${top[0]?.crimesWithoutJail} crimes without jail.`);
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main().catch((err) => {
    console.error(redact(err.message));
    process.exit(1);
  });
}

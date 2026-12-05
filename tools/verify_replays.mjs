#!/usr/bin/env node
// Apache-2.0 — $0/mo Automated Replay Anti-Cheat Verifier (runs on GitHub Actions cron).
// Polls GET /v1/replays/pending from Cloudflare Worker, replays each recording through our
// C++20 deterministic `opengrid_replay_verifier` (AuthorityServerSim + AntiBotAnalyzer),
// and posts the verdict back to POST /v1/replays/:race/:account.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

// What a replay can be judged on depends on what it carries. A "mismatch" is a strike, and three strikes ban the account
// (cloud/src/util.ts strike()), so only checks that are valid for the replay may produce one.
// The web client (web/src/main.ts, rankedReplayTicks) uploads one input sample per 12 physics ticks, positions in three.js world
// axes (Y up) and no start pose; the verifier re-simulates one 1/400 s tick per sample, from the origin, on a flat plane
// (rs::AuthorityServerSim + PlaneGround). Its position / speed / state-hash checks and the bot analyser's timing therefore
// cannot match an honest web run, so for such replays they give "unverifiable", never a strike. A replay that declares full-rate
// core-frame inputs and its start pose (`format: "core-400hz"`) is judged on everything. Input-range and car-spec checks need no
// re-simulation and always count.
const NEEDS_RESIMULATION = new Set(['teleport_or_position_desync', 'speed_or_power_tamper', 'state_hash_mismatch', 'autosteer_or_macro_bot']);
export function verdictFor(replay, report) {
  if (report.verdict === 'ok') return 'ok';
  const resimulable = replay.format === 'core-400hz' && Number.isFinite(replay.start_x) && Number.isFinite(replay.start_y);
  if (!resimulable && NEEDS_RESIMULATION.has(report.reason)) return 'unverifiable';
  return 'mismatch';
}

const CLOUD_URL = (process.env.OPENGRID_CLOUD_URL || '').replace(/\/$/, '');
const VERIFIER_KEY = process.env.VERIFIER_KEY || '';
const BIN = process.env.VERIFIER_BIN || path.resolve('core/build/opengrid_replay_verifier');

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname);
if (isMain) await main();

async function main() {
  if (!CLOUD_URL || !VERIFIER_KEY) {
    console.log('Skipping remote replay poll: set OPENGRID_CLOUD_URL and VERIFIER_KEY to run against live cloud.');
    return;
  }
  const headers = { authorization: `Bearer ${VERIFIER_KEY}`, 'content-type': 'application/json' };
  const res = await fetch(`${CLOUD_URL}/v1/replays/pending`, { headers });
  if (!res.ok) throw new Error(`HTTP ${res.status} fetching pending replays`);
  const { replays } = await res.json();
  console.log(`Pending replays to verify: ${replays.length}`);

  for (const r of replays) {
    let verdict = 'unverifiable';
    try {
      const parsed = JSON.parse(r.data);
      const carId = String(parsed.car || 'vela_gt').replace(/[^a-z0-9_]/gi, '');
      const carPath = path.resolve(`data/cars/${carId}.json`);
      if (fs.existsSync(carPath) && Array.isArray(parsed.ticks) && parsed.ticks.length > 0) {
        const tmp = path.join(os.tmpdir(), `og_replay_${r.race}_${r.account}.json`);
        fs.writeFileSync(tmp, JSON.stringify(parsed));
        const out = execFileSync(BIN, [carPath, tmp], { encoding: 'utf8', timeout: 30_000 }).trim();
        fs.unlinkSync(tmp);
        const report = JSON.parse(out);
        verdict = verdictFor(parsed, report);
        console.log(`  ${r.race}/${r.account}: ${verdict} (${report.reason})`);
      }
    } catch (e) {
      console.warn(`  ${r.race}/${r.account}: unverifiable (${e.message})`);
    }
    await fetch(`${CLOUD_URL}/v1/replays/${encodeURIComponent(r.race)}/${encodeURIComponent(r.account)}`, {
      method: 'POST', headers, body: JSON.stringify({ verdict }),
    });
  }
}

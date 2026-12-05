// Which verifier findings may strike an account (tools/verify_replays.mjs verdictFor). Three strikes ban, so a check the replay
// cannot pass when honest must never produce one. Run: node tools/test_verify_replays.mjs
import assert from 'node:assert/strict';
import { verdictFor } from './verify_replays.mjs';

// what the web client uploads today (web/src/main.ts): every 12th tick, three.js axes, no start pose
const web = { car: 'vela_gt', dt: 1 / 20, ticks: [{ tick: 0 }] };
// a replay the verifier can re-simulate: full-rate core-frame inputs and the start pose
const full = { car: 'vela_gt', format: 'core-400hz', start_x: 0, start_y: 0, ticks: [{ tick: 0 }] };
const report = (reason) => ({ verdict: reason === 'verified_clean' ? 'ok' : 'mismatch', reason });

const cases = [
  [web, 'verified_clean', 'ok'],
  [web, 'teleport_or_position_desync', 'unverifiable'],   // an honest 20 s web drive misses by ~500 m: no strike
  [web, 'speed_or_power_tamper', 'unverifiable'],
  [web, 'state_hash_mismatch', 'unverifiable'],
  [web, 'autosteer_or_macro_bot', 'unverifiable'],        // the bot analyser's timing assumes 400 Hz samples
  [web, 'invalid_input_range', 'mismatch'],               // no re-simulation needed: inputs outside -1..1 / 0..1
  [web, 'spec_config_mismatch', 'mismatch'],
  [full, 'teleport_or_position_desync', 'mismatch'],
  [full, 'autosteer_or_macro_bot', 'mismatch'],
  [{ ...full, start_y: undefined }, 'teleport_or_position_desync', 'unverifiable'],   // no start pose: cannot re-simulate
];
for (const [replay, reason, want] of cases) assert.equal(verdictFor(replay, report(reason)), want, `${replay.format ?? 'web'} / ${reason}`);
console.log(`verify_replays verdicts: ${cases.length} cases ok`);

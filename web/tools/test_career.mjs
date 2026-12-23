// Single player pay: the same XP with and without rivals, credits only with rivals.
import { createServer } from 'vite';
import assert from 'node:assert/strict';

const mem = new Map();
globalThis.localStorage = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, String(v)), removeItem: (k) => mem.delete(k) };
const vite = await createServer({ server: { middlewareMode: true, hmr: false, watch: null }, appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true } });
try {
  const { SpCareer } = await vite.ssrLoadModule('/src/career.ts');
  const pay = (...args) => { mem.clear(); const c = new SpCareer(), xp = c.data.xp, cr = c.data.credits, e = c.earn(...args); return { xp: c.data.xp - xp, cr: c.data.credits - cr, e }; };
  const rivals = pay(900, 'race', undefined), alone = pay(900, 'race', undefined, false);
  assert.equal(rivals.xp, 900); assert.equal(alone.xp, 900);
  assert.equal(rivals.cr, 900 * 16); assert.equal(alone.cr, 0); assert.equal(alone.e.cr, 0);
  assert.equal(alone.e.levelUp, rivals.e.levelUp); assert.deepEqual(alone.e.unlocked, rivals.e.unlocked);
  console.log('ok: a race alone pays XP only');
} finally { await vite.close(); }
process.exit(0);

#!/usr/bin/env node
/**
 * 脱机统计：念头「掷骰（thoughtChance）」与「抽条（清单 / 不连抽同一条）」公不公平。
 *
 * 走的是真实的 World.pickThought()，不是照着逻辑另抄一份；随机源用真实的 Math.random，
 * 另外给一个固定种子的伪随机数再跑一遍（可复现）。不改语料、不写正式数据。
 *
 * 用法：
 *   powershell -NoProfile -ExecutionPolicy Bypass -File scripts/run.ps1 sim-thoughts.mjs
 */
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const DIR = join(ROOT, '.scratch', 'sim-thoughts');
const DATA = join(DIR, 'deployment', 'data');
const RHYTHM = join(DATA, 'rhythm');

rmSync(DIR, { recursive: true, force: true });
mkdirSync(RHYTHM, { recursive: true });

const ITEMS = ['或许可以去B站逛逛。', '或许可以画幅画。', '或许可以读几页书。', '或许可以听听歌。', '或许可以早点睡。'];
const writeJson = (file, value) => writeFileSync(file, JSON.stringify(value, null, 2), 'utf8');
writeJson(join(RHYTHM, 'settings.json'), {
  version: 1,
  quietMinutes: 10,
  thoughtsEnabled: true,
  thoughtChance: 0.5,
  thoughtsOffPeak: false,
  thoughtsWindow: '',
});
writeJson(join(RHYTHM, 'thoughts.json'), { version: 1, _note: '', items: ITEMS });

const { default: definition } = await import('../src/index.ts');
const { fakeWorldContext } = await import('cortico/extensions/dry-mount.ts');
const { nullLogger } = await import('cortico/core/util.ts');

const ctx = fakeWorldContext(definition, { scratchDir: DIR, packageDir: ROOT, repoRoot: ROOT, botDir: DIR, language: 'zh' });
Object.assign(ctx.cfg, { enabled: true, debug: false });
const world = definition.create(ctx);
const host = {
  store: { get: () => undefined, latestCursor: () => 0, range: () => [], around: () => [], grep: () => [] },
  log: nullLogger(),
  modelFacts: { model: () => 'sim', accepts: () => true, contextWindow: () => undefined },
  pushDeferred: () => {},
  pushEvent: async () => {},
};
await world.start(host);
// 清单在内存里给一份，免得每次掷骰都去读盘；判定逻辑仍是 world.pickThought 本体。
world.readThoughts = () => ({ items: ITEMS, problems: [] });
const now = Date.now();

const fmt = (n, d = 4) => Number(n).toFixed(d);
const pct = (n) => `${fmt(n * 100, 2)}%`;
function binomial(n, k) {
  let c = 1;
  for (let i = 0; i < k; i += 1) c = (c * (n - i)) / (i + 1);
  return c;
}
const probAtLeast = (n, atLeast, p) => {
  let total = 0;
  for (let k = atLeast; k <= n; k += 1) total += binomial(n, k) * p ** k * (1 - p) ** (n - k);
  return total;
};

// 固定种子的 mulberry32：可复现。
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function simulate(label, source, N) {
  world.opts.random = source;
  const counts = new Map(ITEMS.map((s) => [s, 0]));
  let picked = 0;
  let repeats = 0;
  let prevHit = null;
  let prevItem = null;
  let lagHit = 0;
  let lagTotal = 0;
  let prevWasHit = null;
  const hitSeq = [];
  for (let i = 0; i < N; i += 1) {
    const r = world.pickThought(now, true);
    const hit = r.outcome === 'picked';
    hitSeq.push(hit ? 1 : 0);
    if (hit) {
      picked += 1;
      counts.set(r.text, (counts.get(r.text) ?? 0) + 1);
      if (r.text === prevItem) repeats += 1;
      prevItem = r.text;
    }
    if (prevWasHit !== null) { lagTotal += 1; if (prevWasHit === hit) lagHit += 1; }
    prevWasHit = hit;
  }
  const rate = picked / N;
  const se = Math.sqrt(0.25 / N);
  const z = (rate - 0.5) / se;
  console.log(`\n== ${label} ==`);
  console.log(`掷骰：${N} 次，抽中 ${picked} 次 = ${pct(rate)}（理论 50%），z = ${fmt(z, 2)}（|z|<2 属正常波动）`);
  console.log(`独立（上一掷抽中时这一掷也抽中的比例）：${pct(lagHit / lagTotal)}（理论 50%）`);
  const pickedCounts = [...counts.entries()];
  const exp = picked / ITEMS.length;
  const chi2 = pickedCounts.reduce((sum, [, c]) => sum + (c - exp) ** 2 / exp, 0);
  console.log(`抽条：${picked} 次抽中分给 ${ITEMS.length} 条 —— ${pickedCounts.map(([s, c]) => `${s.slice(2, 6)}=${c}`).join('，')}`);
  console.log(`  卡方 = ${fmt(chi2, 2)}（自由度 ${ITEMS.length - 1}，< 18.47 即与均匀无显著差异）`);
  console.log(`  连续两次抽到同一条的次数 = ${repeats}（清单 ≥2 条时应为 0）`);
  // 把这段抛骰按 12 次一组切：12 次里 ≥10 次抽中的比例，对照二项分布。
  const blocks = Math.floor(N / 12);
  let extreme = 0;
  for (let b = 0; b < blocks; b += 1) {
    let hits = 0;
    for (let j = 0; j < 12; j += 1) hits += hitSeq[b * 12 + j];
    if (hits >= 10) extreme += 1;
  }
  console.log(`12 次一组（${blocks} 组）里 ≥10 次抽中的比例 = ${pct(extreme / blocks)}（理论 ${pct(probAtLeast(12, 10, 0.5))}）`);
  return { rate, z, chi2, repeats };
}

console.log('念头掷骰 / 抽条 脱机统计（1.3.1 的 World.pickThought，chance=0.5，清单 5 条）');
simulate('真实 Math.random，200,000 次', Math.random, 200_000);
simulate('固定种子 mulberry32，200,000 次', mulberry32(20261227), 200_000);

console.log('\n== 「12 次唤醒里抽中 10 次」有多常见 ==');
console.log(`P(≥10 / 12) = ${pct(probAtLeast(12, 10, 0.5))}（1/12 次里 10 次以上抽中）；单看「≥10」约 52 天里会撞见 1 天`);
console.log(`P(≥10 或 ≤2) = ${pct(probAtLeast(12, 10, 0.5) + probAtLeast(12, 10, 0.5))}（把另一边同样极端的情况也算上）`);

await world.stop();
rmSync(DIR, { recursive: true, force: true });

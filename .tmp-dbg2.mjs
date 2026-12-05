// 独立跑：只关心「睡着后有人说话」有没有计数
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const ROOT = process.cwd();
const { definition } = await import('../src/index.ts');
const { fakeWorldContext } = await import('cortico/extensions/dry-mount.ts');
const dir = mkdtempSync(join(tmpdir(), 'rh-'));
const ctx = fakeWorldContext(definition, { scratchDir: dir, packageDir: ROOT, repoRoot: ROOT, botDir: dir, language: 'zh' });
const events = [];
const host = ctx.host;
const orig = host.store;
host.store = { ...orig, range: async () => events };
const world = definition.create(ctx);
for (const [k, v] of Object.entries({ sleepWindow: '22:00-08:00', bedtimeGraceMinutes: 0, repeatMinutes: 10, debug: false })) {}
host.pushDeferred = async () => ({ id: 'x' });
host.log = () => {};
await world.start();
const clock = Date.parse('2026-11-02T22:05:00+08:00');
world.now = () => clock;
world.tick();
console.log('after first tick', JSON.stringify(world.state.sleep));
events.push({ cursor: 1, type: 'clawbridge.message', ts: new Date(clock + 10*60000).toISOString(), source: 'clawbridge', origin: 'external', text: 'clawbridge.message' });
world.now = () => clock + 10*60000;
world.tick();
console.log('after message', JSON.stringify(world.state.sleep));
await world.stop();

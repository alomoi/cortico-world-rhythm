process.env.NODE_NO_WARNINGS = '1';
const { harness } = await import('./scripts/smoke.mjs?dbg=1').catch(() => ({}));

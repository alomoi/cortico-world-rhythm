/**
 * 「念头」清单与 DeepSeek 谷时判定。
 *
 * 念头是用户自己写的小主意（「或许可以去B站逛逛。」），由作息在搭话唤醒时按概率抽一条附进正文。
 * 清单独立成一个文件 `<dataDir>/rhythm/thoughts.json`：一行一条，面板里可改，也能手动改文件。
 * 缺失时写一份空的默认；之后永不覆盖用户内容。空清单 = 没有念头。
 *
 * DeepSeek 谷时（2026-12-25 查 https://api-docs.deepseek.com/quick_start/pricing/）：
 *   峰时 = UTC 周一至周五 01:00–04:00 与 06:00–10:00（北京时间 09:00–12:00、14:00–18:00）；
 *   其余时间、周末、中国法定节假日全天为谷时。
 * 官方规则写成常量放一处；若官方改了，改 `isDeepSeekOffPeak` 即可。
 * 不联网：法定节假日由用户在设置里填日期表（`thoughtsHolidays`），按北京日期比。
 */
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { writeJsonAtomic } from './state.ts';

/** 一张清单最多几条、一条最多几个字。 */
export const MAX_THOUGHTS = 50;
export const MAX_THOUGHT_CHARS = 80;

export interface ThoughtList {
  version: 1;
  _note: string;
  items: string[];
}

export const DEFAULT_THOUGHTS: ThoughtList = {
  version: 1,
  _note: '念头清单：一行一条，原文原样附在搭话唤醒里（收尾句前单独一行）。留空 = 不抽；最多 50 条，每条最多 80 字。',
  items: [],
};

/** 念头清单文件路径。 */
export function thoughtsPath(dataDir: string): string {
  return join(dataDir, 'rhythm', 'thoughts.json');
}

/**
 * 把面板交回来的行（或原文本）清成清单：去首尾空白、丢空行、去重。
 * 超长或超量时把问题写出来（调用方拒收，不悄悄截断）。
 */
export function parseThoughts(input: unknown): { items: string[]; problems: string[] } {
  const raw: string[] = [];
  const items: string[] = [];
  const problems: string[] = [];
  if (Array.isArray(input)) {
    for (const line of input) {
      if (typeof line === 'string') raw.push(line);
      else problems.push('念头清单只能是文字');
    }
  } else if (typeof input === 'string') {
    raw.push(...input.split(/\r?\n/));
  } else {
    return { items: [], problems: ['念头清单格式不对'] };
  }
  if (problems.length) return { items: [], problems };
  const seen = new Set<string>();
  let count = 0;
  for (const line of raw) {
    const value = line.trim();
    if (!value) continue;
    count += 1;
    if (value.length > MAX_THOUGHT_CHARS) {
      problems.push(`念头第 ${count} 条太长（${value.length} 字，上限 ${MAX_THOUGHT_CHARS}）`);
      continue;
    }
    if (seen.has(value)) continue;
    if (items.length >= MAX_THOUGHTS) {
      problems.push(`念头最多 ${MAX_THOUGHTS} 条`);
      continue;
    }
    seen.add(value);
    items.push(value);
  }
  return { items: problems.length ? [] : items, problems };
}

/** 读清单；缺失时写一份空表（只写一次，不覆盖）。坏文件按空表并给出问题。 */
export function loadThoughts(file: string): { items: string[]; problems: string[] } {
  if (!existsSync(file)) {
    try {
      mkdirSync(dirname(file), { recursive: true });
      const done = writeJsonAtomic(file, DEFAULT_THOUGHTS);
      if (done.error) return { items: [], problems: [`could not write thoughts.json: ${done.error}`] };
    } catch (error) {
      return { items: [], problems: [`could not write thoughts.json: ${error instanceof Error ? error.message : String(error)}`] };
    }
    return { items: [], problems: [] };
  }
  try {
    const raw: unknown = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
      return { items: [], problems: ['thoughts.json must be an object'] };
    }
    const list = (raw as Record<string, unknown>).items;
    if (list === undefined) return { items: [], problems: [] };
    if (!Array.isArray(list)) return { items: [], problems: ['thoughts.json items must be an array'] };
    const lines = list.filter((line): line is string => typeof line === 'string');
    const parsed = parseThoughts(lines);
    // 手改文件导致的超长/超量：给问题，但已合法的部分仍尽量用（不像面板保存那样整份拒收）
    return { items: parsed.problems.length ? lines.map((line) => line.trim()).filter(Boolean).filter((line) => line.length <= MAX_THOUGHT_CHARS).slice(0, MAX_THOUGHTS) : parsed.items, problems: parsed.problems };
  } catch (error) {
    return { items: [], problems: [`thoughts.json is not valid JSON: ${error instanceof Error ? error.message : String(error)}`] };
  }
}

/** 保存清单（面板保存走这里）：校验不过就不写，返回问题清单。 */
export function saveThoughts(file: string, input: unknown): string[] {
  const { items, problems } = parseThoughts(input);
  if (problems.length) return problems;
  const bag = { version: 1 as const, _note: DEFAULT_THOUGHTS._note, items };
  try {
    mkdirSync(dirname(file), { recursive: true });
    const done = writeJsonAtomic(file, bag);
    if (done.error) return [`could not write thoughts.json: ${done.error}`];
  } catch (error) {
    return [`could not write thoughts.json: ${error instanceof Error ? error.message : String(error)}`];
  }
  return [];
}

/** 节假日日期串（YYYY-MM-DD，逗号/顿号/空白分隔）→ 合法日期集合；不合格式的挑出来。 */
export function parseHolidays(raw: string): { days: Set<string>; invalid: string[] } {
  const days = new Set<string>();
  const invalid: string[] = [];
  for (const part of raw.split(/[,，、\s]+/)) {
    const value = part.trim();
    if (!value) continue;
    const ok = /^\d{4}-\d{2}-\d{2}$/.test(value)
      && (() => {
        const at = Date.parse(`${value}T00:00:00Z`);
        return Number.isFinite(at) && new Date(at).toISOString().slice(0, 10) === value;
      })();
    if (ok) days.add(value);
    else invalid.push(value);
  }
  return { days, invalid };
}

/** UTC 周一至周五 01:00–04:00 与 06:00–10:00 为峰时；其余（含周末与假日表里的北京日期）为谷时。 */
export function isDeepSeekOffPeak(nowMs: number, holidays: ReadonlySet<string>): boolean {
  const date = new Date(nowMs);
  const weekday = date.getUTCDay();
  if (weekday === 0 || weekday === 6) return true;
  const beijingDay = new Date(nowMs + 8 * 3_600_000).toISOString().slice(0, 10);
  if (holidays.has(beijingDay)) return true;
  const hour = date.getUTCHours();
  return !((hour >= 1 && hour < 4) || (hour >= 6 && hour < 10));
}

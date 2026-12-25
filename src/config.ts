/**
 * 「作息」（Rhythm）World 的宿主配置段：控制台「配置」页上那一张卡片。
 *
 * 1.2.0 把用户设置搬到插件自己的 `<dataDir>/rhythm/settings.json`（按模块分页的面板），
 * 宿主配置页只留**高级设置**——偶尔才动、且属于「排障与识别规则」的那几项：
 * 影子模式、回执核对、说话工具名单、旧白名单开关、调试日志。
 * 原因很实在：宿主配置页是框架通用渲染（只支持标量/枚举/二元数组），也进不了我们的分页。
 *
 * 迁移：1.1.x 的用户值写在 `worlds.rhythm.*`，第一次启动时被搬进 settings.json；
 * 那几项里属于「高级」的（debug 等）现在仍然留在宿主段，值一样生效。
 */
import type { ConfigGroup, ConfigProperty } from 'cortico/core/config-schema.ts';
import type { Language } from 'cortico/core/language.ts';
import type { WorldSection } from 'cortico/world.ts';
import { uiText } from './ui-text.ts';

/** World id：别的 World 有 console / desktop-pet / coopanion，扩展 World 用不冲突的名字。 */
export const RHYTHM_ID = 'rhythm';

export interface RhythmConfigSection extends WorldSection {
  /** 影子模式：只算不发，把算出来的正文写进日志与状态文件。 */
  dryRun: boolean;
  /** 叫醒时核对发送回执（渠道桥推送成功才算「说了」）。默认关：要读 Core 的会话记录文件。 */
  verifySpeakReceipts: boolean;
  /** 额外认定成「搭话」的工具名，逗号分隔。留空＝自动识别。 */
  speakTools: string;
  /** 不算「搭话」的工具名，逗号分隔，优先于自动识别。 */
  speakIgnore: string;
  /** 只看工具名里有没有说话动词（补命名完全不按约定的插件）。 */
  speakMatchAnywhere: boolean;
  /** 旧白名单：只把桌宠与控制台的事件当成「有人回来了」。 */
  knownChannelsOnly: boolean;
  /** 不算「有人回来了」的事件类型，支持 `前缀*`。 */
  activityIgnore: string;
  /** 诊断：把判断与正文写进 diagnostics.json 与 debug.log。 */
  debug: boolean;
}

/** 宿主配置段的缺省值：`enabled` 为 false，是否启动由 bot 的部署配置决定。 */
export const RHYTHM_DEFAULTS: RhythmConfigSection = {
  enabled: false,
  dryRun: false,
  verifySpeakReceipts: false,
  speakTools: '',
  speakIgnore: '',
  speakMatchAnywhere: false,
  knownChannelsOnly: false,
  activityIgnore: '',
  debug: false,
};

/** 高级设置的 schema：键是宿主的点分路径。 */
function rhythmProperties(language: Language): Record<string, ConfigProperty> {
  const t = uiText(language);
  return {
    [`worlds.${RHYTHM_ID}.verifySpeakReceipts`]: {
      type: 'boolean',
      title: t.verifyReceiptsTitle,
      description: t.verifyReceiptsDescription,
    },
    [`worlds.${RHYTHM_ID}.speakTools`]: {
      type: 'string',
      title: t.speakToolsTitle,
      description: t.speakToolsDescription,
    },
    [`worlds.${RHYTHM_ID}.speakIgnore`]: {
      type: 'string',
      title: t.speakIgnoreTitle,
      description: t.speakIgnoreDescription,
    },
    [`worlds.${RHYTHM_ID}.speakMatchAnywhere`]: {
      type: 'boolean',
      title: t.speakAnywhereTitle,
      description: t.speakAnywhereDescription,
    },
    [`worlds.${RHYTHM_ID}.knownChannelsOnly`]: {
      type: 'boolean',
      title: t.knownChannelsTitle,
      description: t.knownChannelsDescription,
    },
    [`worlds.${RHYTHM_ID}.activityIgnore`]: {
      type: 'string',
      title: t.activityIgnoreTitle,
      description: t.activityIgnoreDescription,
    },
    [`worlds.${RHYTHM_ID}.dryRun`]: {
      type: 'boolean',
      title: t.dryRunTitle,
      description: t.dryRunDescription,
    },
    [`worlds.${RHYTHM_ID}.debug`]: {
      type: 'boolean',
      title: t.debugTitle,
      description: t.debugDescription,
    },
  };
}

/** 宿主配置页上的这一组（标题就是「高级设置」）。 */
export function rhythmConfigGroups(language: Language): ConfigGroup[] {
  const t = uiText(language);
  const owner = `world:${RHYTHM_ID}` as const;
  return [{
    id: `${owner}:advanced`,
    owner,
    schema: {
      type: 'object',
      title: t.configAdvancedTitle,
      description: t.configAdvancedDescription,
      properties: rhythmProperties(language),
    },
  }];
}

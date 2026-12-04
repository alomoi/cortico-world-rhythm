/**
 * 作息（Rhythm）World 在宿主配置页上露出的那一小段。
 *
 * 1.2.0 起，真正的设置搬到了插件自己的 `<dataDir>/rhythm/settings.json`：
 * 宿主的配置面只支持标量、枚举与二元数组，分页与「一个渠道 + 一串发信人」都表达不了，
 * 而且 World 没有写配置的通道。所以这里只留一个 `debug`（诊断开关，出问题时用得上），
 * 其余全部由「作息」面板管（见 webui/）。
 *
 * 兼容：1.1.x 的用户值仍留在 `worlds.rhythm.*`；第一次运行时插件会把它们搬进设置文件，
 * 搬完就不再读宿主配置。
 */
import type { ConfigGroup, ConfigProperty } from 'cortico/core/config-schema.ts';
import type { Language } from 'cortico/core/language.ts';
import type { WorldSection } from 'cortico/world.ts';
import { uiText } from './ui-text.ts';

/** World id。内置 World 是 console / desktop-pet / coopanion，扩展 World 用不冲突的名字。 */
export const RHYTHM_ID = 'rhythm';

export interface RhythmConfigSection extends WorldSection {
  /** 诊断模式：写可分享的 diagnostics.json 与 debug.log；默认关。 */
  debug: boolean;
}

/** 宿主配置段的缺省值；`enabled` 恒为 false，是否启用由 bot 声明与部署配置决定。 */
export const RHYTHM_DEFAULTS: RhythmConfigSection = {
  enabled: false,
  debug: false,
};

/** 所有配置项的 schema：只剩诊断开关。 */
function rhythmProperties(language: Language): Record<string, ConfigProperty> {
  const t = uiText(language);
  return {
    [`worlds.${RHYTHM_ID}.debug`]: {
      type: 'boolean',
      title: t.debugTitle,
      description: t.debugDescription,
    },
  };
}

/** 宿主配置页上的那一组（其余设置请到「作息」面板改）。 */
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

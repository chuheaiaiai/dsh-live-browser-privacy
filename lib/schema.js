/** Public settings for the privacy build. Disabled capabilities have no toggle. */
import Schema from '@deepseek-ai/schemastery';

export const Config = Schema.object({
  confirmSensitive: Schema.boolean()
    .default(true)
    .description(
      '标记 sensitive 的不可逆操作先向用户确认；不会替模型判断所有按钮是否有风险。截图始终单独确认。',
    ),
  commandTimeoutMs: Schema.natural().default(30000).description('单个侧栏命令超时（毫秒）。'),
  maxSnapshotNodes: Schema.natural().default(400).description('快照默认节点上限。'),
  maxTextChars: Schema.natural().default(12000).description('正文默认字符上限。'),
  waitTimeoutMs: Schema.natural().default(10000).description('页面等待默认超时（毫秒）。'),
  imageDir: Schema.string()
    .default('')
    .description(
      '由当前用户独占的截图绝对目录；空值使用 DSH_HOME/storages/dsh-live-browser-privacy/images。请在本机定期清理。',
    ),
});

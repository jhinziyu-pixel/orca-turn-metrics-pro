# Turn Metrics Pro · 额度与项目看板

面向 Orca 的 **100% 本地只读、零外部依赖、零 CSP 警告** 用量与额度归因看板插件。

A local, read-only, zero-dependency Orca plugin that visualizes per-project net token spend, exposed model chips, 5-hour quota attribution across accounts, zero-flicker net-zoom trend charts, and active session cache health.

## 核心特性

- **极光净消耗 Hero**：首屏突出净消耗（未命中输入 + 模型输出），紧凑锚定 API 实付估值、缓存已省金额与缓存命中率徽章。
- **项目占比 / 模型分布双视图**：支持「今日 / 7天 / 30天」切换，项目行外露 Top 3 精简模型微芯片（如 `Neon`、`Helium`、`Astra`、`Opus`），超过 5 个项目时自动折叠长尾保持首屏清爽。
- **项目详情下钻与一键直达**：点击项目右侧 `›` 查看项目内模型分布与按消耗倒序的对话列表，支持「直达对话 ↗」（自动聚焦运行中终端 / 尝试 `agent.resume` / 降级打开工作区）与「打开工作区 ↗」。
- **多账号 5 小时额度时间窗归因**：自动过滤镜像 `default` 槽位（仅在某供应商只有 `default` 时保留），严格同供应商匹配与能量守恒分摊，诚实标注 `精确` / `估算` / `未归类`，右上角自动给出「推荐切 X 号 · 余 YY%」，行内自带 `快见底` / `推荐切此号` / `半血` 决策胶囊。
- **零闪烁消费趋势图**：支持「全量 / 净消耗放大」一键切换（默认净消耗放大），采用纯 SVG 原生几何属性 + 宽列热区 + 固定高度摘要栏原地更新，彻底杜绝抖动与闪烁。
- **当前会话双口径与自动跟随**：并排展示「本轮缓存命中率」与「整场累计命中率」及 3 列累计 Token 统计；默认跟随当前聚焦的 Orca 窗口/工作区，支持下拉切换与一键「回到当前窗口」。
- **开箱即用**：零外部 npm 运行时依赖，无需 `npm install`；跨平台自动探测 Orca 数据目录（Windows `%APPDATA%/orca`、macOS `~/Library/Application Support/orca`、Linux `$XDG_CONFIG_HOME/orca` 或 `~/.config/orca`，亦支持 `ORCA_DATA_DIR` 环境变量覆盖）。

## 一键安装

### 方式一：通过 GitHub 一键安装（推荐）

```sh
orca plugin install jhinziyu-pixel/orca-turn-metrics-pro
```

> 首次加载时 Orca 会展示插件权限指纹，确认无误后按提示加上 `--approve <fingerprint>` 即可启用。

### 方式二：本地目录开发加载

```sh
git clone https://github.com/jhinziyu-pixel/orca-turn-metrics-pro.git
cd orca-turn-metrics-pro
orca plugin dev load .
```

## 可选配置

在 Orca 插件设置中可按需调整：

| 设置项 | 默认值 | 说明 |
| --- | --- | --- |
| `panelTheme` | `auto` | 面板配色：`auto`（跟随宿主/系统）、`light`、`dark` |
| `pollIntervalSec` | `15` | 后台状态栏只读刷新间隔（秒，最小 5s） |
| `dataRootOverride` | `""` | 自定义 Orca 数据根目录（留空则自动探测） |
| `projectAliases` | `"{}"` | 可选 JSON 路径别名映射，如 `{"/workspace/my-app":"My App"}`（留空则自动使用 Orca 工作区显示名） |

## 隐私与安全声明

- **100% 本地只读**：仅读取本机 Orca 用量与会话缓存文件，绝不写入宿主数据文件。
- **零网络请求与零外链**：Panel 严格执行 `default-src 'self'; style-src 'self'; frame-src 'none'; connect-src 'none'`，无外部 CDN、无远程字体、无遥测上报。
- **零 `innerHTML` / 零内联样式**：全部 DOM 与动态比例条均使用 `document.createElement` / `document.createElementNS` 与纯 SVG 原生几何属性构建，无任何 CSP 控制台报错。
- **全字段脱敏**：所有账号键（无论 UUID 或邮箱）、`Bearer` Token、疑似 API Key 与本地绝对路径均在 worker 层脱敏/哈希处理，绝不透传给前端面板。

## 权限说明（最小权限原则）

本插件仅申请以下 4 项最小权限：

| 权限 | 用途 |
| --- | --- |
| `settings:own` | 读写本插件自身的主题、刷新间隔与可选别名设置 |
| `workspace:read` | 读取工作区列表与当前聚焦上下文，用于中文项目名对齐、自动跟随与工作区匹配 |
| `agent:read` | 查找聚焦会话或匹配运行中的终端，用于一键聚焦直达 |
| `agent:launch` | 在用户主动点击「直达对话 ↗」时尝试 `agent.resume` 恢复历史对话 |

## 本地开发与验证

```sh
# 运行单元测试与安全/隐私硬扫描
node --test tests/*.test.ts

# 使用本机真实 Orca 数据进行只读冒烟验证
node scripts/smoke-real.ts

# 校验插件清单与面板
orca plugin validate .
orca plugin check .
orca plugin inspect .
```

## License

[MIT](./LICENSE)

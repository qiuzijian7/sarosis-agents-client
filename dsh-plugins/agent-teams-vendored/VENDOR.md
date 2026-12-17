# @nanmicoder/dsh-agent-teams —— 随包 vendored 的第三方 AgentTeams 插件

⚠ **这个目录里的运行时代码不是本项目写的**：它按用户指定从 `G:\CustomWorkspaces\AIProjects\dsh-agent-teams`
（上游 `NanmiCoder/dsh-agent-teams` v0.1.34，MIT）复刻，保留上游包名、版本、`lib/` 构建产物、
`cordis.patch.yml`、客户端资产、locale、release notes 与兼容元数据。

| 项 | 值 |
| --- | --- |
| 上游仓库 | https://github.com/NanmiCoder/dsh-agent-teams |
| 本地参考提交 | `1a75e07` (`Merge pull request #392 from NanmiCoder/codex/release-v0.1.34`) |
| npm 包名 | `@nanmicoder/dsh-agent-teams`（**保留上游名**，不改成 `@vssaros/*`） |
| 版本 | `0.1.34-vssaros.5`（上游 `0.1.34` + 本地 AgentTeams/Bot 兼容修订 + 新团队在已展开右栏中自动打开） |
| 许可 | MIT（见本目录 `LICENSE`）—— 随分发必须保留 |
| 内容 | `lib/**`、`assets/**`、`locale/*.json`、`release-notes/**`、`compatibility.json`、`scripts/*.mjs`、说明文档 |
| 规模 | 164 个文件、约 7.32 MB |
| Host 侧入口 | `lib/index.js`；客户端入口 `lib/client.js` |

## 为什么放在这里

2026-12-14 用户要求「参考该插件，复刻进本项目中，随包安装，默认开启；删除本项目中的 dsh-master 插件」。
本仓「随包安装」的真源是 `dsh-plugins/` 下的插件目录 + 四处接线：

1. `common/dshHarness.ts` 的 `DSH_AGENT_TEAMS_PLUGIN_NAME`；
2. `electron-main/dshHarnessChannel.ts` 解析随包目录并把 `agentTeamsPluginDir` 传给 supervisor；
3. `electron-main/dshHostSupervisor.ts` 的伴生安装清单；
4. `build/saros/seed-package.mjs` 的 `UNSCOPED_SEED_PLUGINS`（构建期 profile-seed 白名单）。

此外登记进 `common/dshModuleContainers.ts` 的 `DSH_BUILTIN_MODULES`，启动期
`_ensureProfileBundles` 会把它补进 `dsh.profile.bundles`。它不在
`DEFAULT_OFF_BUNDLED_PLUGINS` 中 ⇒ **默认开启**。守卫
`dshHarness/test/common/dshPluginPackages.test.ts` 的 `VENDORED_THIRD_PARTY` 与
四处接线表逐项核对包名、版本与登记。

## 为什么保留上游包名

装进 profile 后它与 npm 上那个是**同一个包名** ⇒ 用户若另外从 npm 装一份，pnpm 更新的是
同一份，不会形成两个 provider 各注册一套 `agent_teams_*` 工具与系统提示词。
目录名 `agent-teams-vendored` 只是本仓的存放位置，不参与 DSH 包解析。

## 升级怎么做

1. 从上游发布包/仓库整目录替换运行资产，保留本文件并复核本地接线；
2. **重新应用本地兼容适配**：`agent_preset` 参数/Config/类型、`spawnMember` 的
   `agentPreset` 透传与能力校验、persona 不覆盖 bot preset、teamBus `botPresetOf`/
   `botPresets` 只读桥、`vssaros-agents` 动态 `allowedAgentPresets` 全量已注册清单；
3. 同步 `dshPluginPackages.test.ts` 的 `VENDORED_THIRD_PARTY` 版本、本文件版本表，
   以及必要的 `VENDORED_HOST_ENTRIES` / `VENDORED_SLOT_INJECTS` 形态标记；
4. 跑 `dshPluginPackages`、`check-plugin-files`、`check-plugins-tracked`、
    `check:dsh-plugins` 与类型检查，确认四处接线仍对齐。

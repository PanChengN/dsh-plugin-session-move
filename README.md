# dsh-plugin-session-move

给 DeepSeek Harness 的侧栏会话菜单加一项 **「移动到工作区…」**：把对话的工作区归属和目标工作目录一起迁移到另一个工作区。

> 非官方社区插件，与 DeepSeek 官方无关。

## 兼容性

- DSH `0.4.x`（从 `0.4.0-rc.1` 起，声明见 `engines.dsh`）。
- 2.0 适配了 DSH 0.4 的显式工作区会籍与不可变日志接口；旧的 1.0 面向旧版 `Workspace.status()` / 可变日志接口。
- 保留原有的侧栏入口、HTTP 端点和 Agent 工具名。

## 安装

在侧栏 **Plugins → Add plugin** 里填：

```text
github:PanChengN/dsh-plugin-session-move
```

点 **Enable now**。主机半立即生效；如果侧栏菜单里没有出现这一项，刷新一次页面（客户端半需要重新加载）。

- 升级：按新版本重装，如 `github:PanChengN/dsh-plugin-session-move#v2.0.0`。
- 本地路径安装（`/绝对路径/dsh-plugin-session-move`）只建议开发时用：profile 会依赖该目录，卸载前要先在 GUI 里移除。
- 卸载：Plugins 页面 **Disable / Remove**。

## 用法

1. 侧栏对话右侧 **⋯** → **移动到工作区…** → 选目标工作区 → **移动**。
2. 对话会归到目标工作区，并在目标工作区默认环境的主目录继续。
3. 对话正在运行（或等待审批 / 回答）时不能移动，等这一轮结束再试。

也可以让 Agent 调用工具：

```text
move_session_to_workspace({ sessionId, workspace })   // workspace 可填 id / 工作区标题 / 绝对路径
```

## 一次移动改了什么

DSH 0.4 中，工作区会籍是显式记录，不再由会话日志 header 的 `cwd` 自动推导；Workspace 也不再暴露旧版的 `status()` / `path`。因此本版本：

- 从目标 Workspace 的 `defaultEnvironmentId` 经 `environments.mainDirectory()` 取得主目录；
- 用官方 `workingDirectory.set` 把当前打开的对话切到目标目录；
- 对于未打开的对话，在会话日志末尾追加一条 `workspace-root/change`，下次打开即从目标目录继续；
- 用当前的 Workspace `detachSession` / `attachSession` 转移工作区归属，侧栏即时更新；
- 不改写会话日志 header、不搬动磁盘上的日志目录，也不修改历史对话事件；失败时尽量回滚目录和会籍。

## 边界

- 目标工作区的主目录必须存在；已属于目标工作区且目录一致时是幂等空操作。
- 没有「撤销」按钮，移回原工作区即可。
- 依赖宿主内部结构（Workspace 的 `defaultEnvironmentId` / `environments`、会话日志事件约定）。宿主升级后若结构变化，插件会以 `runtime/incompatible` / `session/writer-unavailable` 明确失败，而不是写坏数据。

## 主机端点

```http
POST /api/dsh-session-move
content-type: application/json

{ "sessionId": "session-…", "workspaceId": "…", "dryRun": false }
```

`dryRun: true` 只校验并返回当前目录、目标目录、是否在线等信息，不写任何状态。

## 开发

仓库根目录就是插件目录，纯 JS、无构建依赖。改完后重装插件；客户端半改动需刷新页面。

```bash
npm test
```

## 许可

MIT © 2026 NIUpc

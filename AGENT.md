# dsh-multi-workspace 操作契约

本文件面向执行智能体，说明 0.4 版插件能做什么、不能做什么。用户文档见 [README.md](README.md)，实现说明见 [docs/DEVELOPER.md](docs/DEVELOPER.md)。

## 事实来源

- 工作区文件夹保存在官方 `workspaceRegistry.environments` 的 resources 中。第一个 resource 是主文件夹。
- 额外文件夹能否写入由 DSH 的会话环境和沙盒决定，本插件不签发 ACL、不改写 `sandboxPolicy`、`fs` 或 `sandbox`，也不向模型提示词注入目录清单。
- 本插件配置文件只保存迁移后的旧字段、置顶 workspace id 和兼容数据。文件夹成员不写入该文件。
- 工作区由 registry 的 `id` 和默认环境的 `defaultEnvironmentId` 标识。0.4 的 Workspace 实体没有 `path` 字段。

## 允许的入口

界面操作优先使用工作区行菜单或三点菜单：

1. 「重命名」「编辑项目 / 工作区设置」「删除工作区」使用官方工作区服务或官方对话框。
2. 「打开全部文件夹」读取工作区环境的全部 resources，并用 DSH 的 open-in-app 应用打开。首选应用取自 `dsh.open-in-app.choice`；没有可用应用时调用 `/dsh-multi-workspace/menu/open-all`。
3. 置顶动作由插件宿主路由保存 workspace id 并通过 registry 重排：收藏区（即置顶区域）外可选「移入收藏区」或「普通区置顶」，收藏区内可选「移出收藏区」或「收藏区置顶」。第一行图标随状态切换为向上箭头加顶部横线（移入）或向下箭头加底部横线（移出），第二行固定为图钉。收藏区内的拖拽顺序会被插件采纳并保存；跨出收藏边界的拖拽会被收回。
4. 「归档工作区」由插件宿主路由调用 `registry.archiveSession`；忙碌会话以 `{ stopActivity: true }` 重试，结果中的 `skipped` 必须逐条报告。

宿主路由只接受回环请求：

| 路由 | 方法 | 参数 |
| --- | --- | --- |
| `/dsh-multi-workspace/menu/open-all` | POST | `{ workspaceId }` 或 `{ workspace }`（主目录路径） |
| `/dsh-multi-workspace/menu/pin` | POST | 同上；`action` 为 `enter`、`leave`、`pinned-first`、`unpinned-first`，省略时为切换置顶 |
| `/dsh-multi-workspace/menu/pinned` | GET | 无；采纳收藏区内拖拽顺序并保持置顶块在列表前部 |
| `/dsh-multi-workspace/menu/archive` | POST | 同上 |
| `/dsh-multi-workspace/health` | GET | 无 |

任务开始时先读取 `/dsh-multi-workspace/health`，确认 `ok` 为 true，并记录 `version`（2）和 `migrated`。健康响应中的 `platform` 表示宿主平台。

## 硬规则

1. 不得把配置文件里的 `workspaces` 当作当前文件夹清单；它是 0.3 迁移遗留字段。当前成员以官方环境 resources 为准。
2. 不得手工编辑 `multi-workspace/config.json` 来宣称成员变更成功。添加或移除文件夹必须通过官方工作区服务、官方「编辑项目」对话框或注册表的 `environments.setResources`。
3. 主文件夹是 resources 的第一项。不得把主文件夹移除，也不得通过手工调整数组把主文件夹挪到中间。
4. 目录增删前必须确认目标存在且是目录；不可用目录不应强行写入。客户端会把 `unavailableDirectories` 报告给用户。
5. 不得把旧的 `/state`、`/add`、`/remove`、`/remount`、`/menu/rename`、`/menu/delete` 或 `/menu/folders` 当作 0.4 路由；这些路由已移除。
6. 不得把 `mounted`、`aclAvailable`、`patches`、`cleanupFailures` 等 0.3 字段当作 0.4 的成功判据。
7. 归档请求返回后，`skipped` 非空时必须报告未归档的 session id 和消息；不得声称全部归档完成。
8. 置顶偏好按 workspace id 保存，`pinnedWorkspaceIds` 的顺序即收藏区内的顺序。收藏区内的拖拽只改顺序；移出收藏区只移出置顶区域，不保证工作区回到历史位置；二次置顶（收藏区置顶）不新增置顶层。
9. 不得在普通 shell 中直接运行本插件的宿主模块来替代官方工作区服务；迁移与置顶由宿主插件启动时处理。
10. 打开全部文件夹不得假设只有一个主目录；路径集合来自环境 resources，并且只对当前存在的目录执行打开动作。

## 失败判定与动作

- `workspace-unknown`（HTTP 400）：工作区已不在注册表中。重新从 `workspaceRegistry.list()` 或客户端工作区列表确认，不要用旧路径猜测。
- `no-folders`（HTTP 400）：环境中没有存在的目录。报告事实，不重复调用打开动作。
- `registry-unavailable`（HTTP 409）：宿主没有可用的 workspace registry。停止操作并报告宿主未就绪。
- `forbidden`（HTTP 403）：请求不是回环来源。不要重试，改用本机请求。
- 其它 500：读取响应中的 `message`，保留原始错误文本后报告；不要直接修改配置文件规避。

## 迁移契约

1. 插件启动时读取 `<DSH_HOME>/multi-workspace/config.json`。每个旧 `workspaces` 键是旧主目录路径。
2. 对每个工作区，按其默认环境主目录匹配旧键；把旧 `folders[].path` 中仍存在、尚未出现且不是主目录的目录追加到 resources 末尾。
3. 旧的 `pinned` 路径匹配工作区主目录后转换为 `pinnedWorkspaceIds`。无法匹配的路径保留在 `legacyPinnedPaths`。
4. 迁移成功后清空旧 `workspaces` 与 `legacyPinnedPaths`；失败时保留旧数据，下一次启动重试。
5. 迁移结果以官方环境实际 resources、`/dsh-multi-workspace/health` 的 `migrated` 为判据，不以配置文件是否写入为唯一判据。

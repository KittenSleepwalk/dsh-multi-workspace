# dsh-multi-workspace 实现说明

本文说明 0.4 版插件的模块划分、官方接口与测试范围。用户文档见 [../README.md](../README.md)，执行契约见 [../AGENT.md](../AGENT.md)。

## 模块

| 文件 | 职责 |
| --- | --- |
| `lib/index.js` | Cordis 插件主体：读取旧配置、迁移到官方环境、保存置顶顺序、提供打开全部文件夹的宿主兜底、归档会话、健康路由。不导入任何 `@deepseek-ai/*` 包。 |
| `lib/client.js` | Web 客户端模块。通过 `window.__ModuleLoader__` 注册；把工作区菜单改写为固定六项、按官方环境显示和编辑文件夹、置顶与归档、打开全部文件夹、重命名、toast 和对话框。 |
| `tools/acl-cleanup.mjs` | 0.3 版本遗留的 Windows ACL 清理工具。独立脚本，不由插件加载。 |
| `test/host-0.4.test.mjs` | 用替身 registry、environment store、web server 和 profile context 验证宿主迁移与路由。 |
| `cordis.patch.yml` | bundle patch，在 profile 中插入工作区插件条目。 |
| `package.json` | 包、客户端、bundle 与 DSH 版本声明。 |

## 公开接口

### 宿主插件

入口导出：

- `name`、`apply(ctx, entryConfig)`。宿主设置项来自 `config.json` 与迁移结果，不导出 `Config`，也没有配置表单。

宿主通过 `ctx.inject(['webServer'], ...)` 注册五条 exact 路由。每条路由只接受回环地址。路由失败时返回 `{ ok: false, error, message }`，HTTP 状态取错误的 `status`，默认 500。路由路径都带 `/dsh-multi-workspace` 前缀。

数据流：

1. `apply` 读取 `<home>/multi-workspace/config.json`，归一化 `pinnedWorkspaceIds`、`legacyPinnedPaths`、`workspaces` 与 `version`。
2. 当 `workspaceRegistry` 可用时，启动迁移按默认环境主目录匹配旧路径，调用 `environments.setResources` 写回官方环境。
3. 旧 `pinned` 路径转换为 workspace id；`pinnedWorkspaceIds` 中的元素通过 `registry.insertBefore(id, firstOther)` 排到列表前部。
4. 客户端 `workspaces` 服务是文件夹增删的主路径；插件不在浏览器与配置文件之间维护第二套文件夹状态。

### 客户端

入口是 `dsh.client` 声明的 `./client`。`dsh.client.inject` 包含工作区、上下文菜单、工作区控制器、remotes 和渲染器包。客户端只导出 `inject = ['slots']`，`apply(ctx)` 使用：

- `ctx.slots`：注册 `conversation.session.header.actions` 的「工作区文件夹」按钮，`order: 45`；
- `ctx.get('workspaces')`：工作区与环境列表、`updateEnvironment`、`rename`、`delete`；
- `ctx.get('uiWorkspace')`：`pickDirectory()`，用于插件自建对话框添加文件夹；
- `ctx.get('contextMenus')`：只读取 `active` 当前 target，不调用 `register`；
- 中英文文案由浏览器 `navigator.language` 选择，不注入 `locale` 服务。

工作区环境视图：`workspaces.list` 快照的 `items` 中每个项目包含 `workspaceId`、`title`、`defaultEnvironmentId` 和 `path`（主目录）；`workspaces.environments` 与 `workspaces.unavailableDirectories` 是独立可订阅源。环境由 `workspaceId` 的默认环境 `defaultEnvironmentId` 找到。

工作区菜单：客户端按官方菜单的行模板生成六行。重命名、编辑项目和删除的官方行通过可见文本与菜单项标识识别后复用或隐藏；插件自己的行动作调用上述服务与路由。能识别时「工作区设置」复用官方编辑项目行并打开官方对话框，缺行时改为插件自建对话框。布局校验要求恰好六行可见菜单项和两个分隔符；布局重写连续失败三次后进入降级模式，只追加「打开文件夹」「设置工作区」并保留其它菜单项。

## 迁移

旧配置形状：

```json
{
  "workspaces": {
    "D:/old/main": { "folders": [{ "path": "D:/old/extra" }] }
  },
  "pinned": ["D:/old/extra"]
}
```

迁移以官方工作区列表为基准，不扫描磁盘寻找消失的路径。旧 `workspaces` 的键只能与默认环境 resources[0] 比较。已存在的路径按规范化路径去重；不可用路径跳过。写入采用临时文件 + 同目录 rename。

迁移是幂等的：成功清空旧字段；失败保留旧字段，但已经写入官方环境的文件夹不会重复，因为下一次会看到它已存在。

## 置顶

置顶只处理列表顺序。取消置顶移除 `pinnedWorkspaceIds` 中的 id，不把工作区移动回原位置。置顶状态应用在 `insertBefore` 上，目标是列表第一个不置顶工作区；所有置顶项保持 `pinnedWorkspaceIds` 给定的相对顺序。外部重排后会按当前注册表列表重新对齐，插件不缓存工作区顺序。

## 打开全部文件夹

客户端先读取环境中的全部 resources，过滤掉不存在和重复目录。它通过 `/open-in-app/apps` 获取官方目录，优先使用 `dsh.open-in-app.choice` 保存的应用；没有目录应用时调用 `/dsh-multi-workspace/menu/open-all`。宿主兜底在 Windows 用 `explorer.exe`，macOS 用 `open`，其它平台用 `xdg-open`。浏览器端不启动进程，也不直接调用系统 API。

## 归档

归档遍历工作区当前 `sessionIds`，跳过 `archivedSessionIds` 中已有的 id。`archiveSession` 抛 `WorkspaceActiveSessionError` 或 `WorkspaceActiveSessionsError` 时，以 `{ stopActivity: true }` 重试一次。其它失败和重试失败进入 `skipped`。响应包含 `archived`、`stopped`、`skipped` 和 `total`。

## 兼容边界

- 依赖 DSH 0.4.0-rc.1 及以上的官方 workspace registry、`dsh-session-environment`、open-in-app 和 contextMenus 服务。
- 0.4 的 workspace 实体没有 `path`，所有宿主查找都先按 `workspaceId`，只有兼容请求才按主目录路径匹配。
- 插件核心不依赖平台特定的 ACL 代码；旧 ACL 只由人工运行的 `tools/acl-cleanup.mjs` 处理。
- 官方菜单的可见文本会随 locale 变化。客户端同时按 locale 文案表和菜单项角色识别行，识别失败时保留宿主原菜单，不进行破坏性重写。

## 测试范围

`test/host-0.4.test.mjs` 用 Node 内置测试运行器覆盖：

1. 旧 folders 与 pinned 迁移到 environment resources、workspace id，并写回 version 2 配置；
2. `/menu/pin` 切换、`/menu/archive` 遇忙碌会话重试、`/health` 返回计数与版本。

`node --check` 用于检查宿主与客户端语法。客户端 DOM 改写、官方 Edit project 对话框和 open-in-app 打开动作依赖运行中的 DSH GUI，自动测试不覆盖。

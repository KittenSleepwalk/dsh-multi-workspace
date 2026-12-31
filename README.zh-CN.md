# dsh-multi-workspace

> 版本： `0.2.1`


DeepSeek Harness 0.4 的多文件夹工作区插件。一个工作区保留主文件夹，并可在官方工作区环境中携带多个额外文件夹。宿主的会话环境会把这些文件夹登记为可写根，文件工具与 shell 因此可以访问工作区内的每个文件夹。

要求 DSH `>= 0.4.0-rc.1`、Node.js `>= 20`。插件主体不依赖特定平台；旧版 ACL 清理脚本仅支持 Windows。

## 安装

```bash
# 从工作副本或本地目录安装
pnpm add D:/path/to/dsh-multi-workspace

# 或先打包再安装
pnpm pack
pnpm add ./kittensleepwalk-dsh-multi-workspace-0.2.1.tgz
```

包内自带 `cordis.patch.yml` bundle。把 `@kittensleepwalk/dsh-multi-workspace` 加入配置档的 `dsh.profile.bundles`，重启 DSH 后生效。配置档的 dependencies 项应指向本包（支持 `link:`）。

## DSH 0.4 的变化

DSH 0.4 将工作区文件夹保存在 `workspaceRegistry.environments.resources` 中，第一项是主文件夹。`dsh-session-environment` 会在会话中读取该环境，并把文件夹授予沙盒。因此本插件不再修改 Windows ACL、沙盒策略、文件系统方法或模型提示词。

宿主侧只保留官方层没有的职责：

- 将 0.3 的 `multi-workspace/config.json` 文件夹清单与置顶路径迁移到官方环境和 workspace id；
- 跨重启保存工作区置顶顺序，并通过 `workspaceRegistry.insertBefore` 应用；收藏区（即置顶区域）内可直接拖动排序，拖拽结果写回保存顺序；
- 官方 open-in-app 启动器不可用时，提供打开全部文件夹的兜底路由；
- 归档工作区内的全部会话；遇到忙碌会话时请求注册表停止活动后重试。

## 工作区菜单

工作区行的右键菜单固定显示七项，行右侧的三点按钮打开同一个菜单。两个置顶菜单项随工作区当前是否在收藏区而切换文案与图标：第一行在收藏区外是「移入收藏区」配向上箭头加顶部横线，在收藏区内是「移出收藏区」配向下箭头加底部横线；第二行固定为图钉图标。

| 菜单项 | 行为 |
| --- | --- |
| 重命名 | 通过官方工作区服务重命名工作区。 |
| 打开全部文件夹 | 用 DSH 的 open-in-app 偏好中选择的文件夹管理器打开主文件夹和每个额外文件夹。 |
| 收藏区动作（收藏区外） | 「移入收藏区」把工作区加入收藏区并排在收藏区第一个；「普通区置顶」保持未收藏状态，只把工作区放到普通区第一位。 |
| 收藏区动作（收藏区内） | 「移出收藏区」把工作区移出收藏区并落到普通区第一位；「收藏区置顶」只调整收藏区内的顺序，把工作区放到收藏区第一个，不会新增置顶层。 |
| 工作区设置 | 宿主提供该菜单动作时打开官方「编辑项目」对话框；否则打开插件自带的文件夹对话框。 |
| 归档工作区 | 归档该工作区的全部会话。忙碌工作区会停止活动后重试；仍失败的会话列在 `skipped`。 |
| 删除工作区 | 调用官方工作区删除动作。 |

收藏区内的拖动直接调整收藏顺序并保存，不改变置顶成员；跨出收藏边界的拖动会被收回收藏区。收藏区外的拖动同样保留普通区域内的相对顺序。

插件隐藏其他插件添加到工作区菜单的无关项，只保留能够识别的官方重命名、编辑项目和删除动作。连续三次无法把菜单改写为七行时，进入降级模式：只追加「打开文件夹」「工作区设置」，其它菜单项保持可见。

## 数据与迁移

状态保存在 `<DSH_HOME>/multi-workspace/config.json`：

```json
{
  "version": 2,
  "workspaces": {},
  "pinnedWorkspaceIds": ["workspace-id"],
  "legacyPinnedPaths": []
}
```

- 文件夹成员不再保存在该文件中，而是从官方工作区环境读取并写回。插件自己的对话框与官方「编辑项目」对话框编辑同一个环境。
- 启动时，插件按旧 `workspaces` 键（旧主文件夹路径）匹配工作区的默认环境，并复制仍然存在的旧额外文件夹；不存在的文件夹会跳过。
- 旧 `pinned` 路径会转换为 workspace id。迁移成功后清空旧字段；迁移失败时保留旧数据，下次启动继续。
- `pinnedWorkspaceIds` 是收藏区的成员清单，其顺序就是收藏区内的显示顺序；启动后的首次同步以保存顺序为准，之后在收藏区内拖动会把注册表顺序写回该字段。
- 主文件夹始终是环境的第一项资源。已存在的文件夹不会重复添加，主文件夹不能移除。
- 插件不直接改动磁盘上的工作区成员关系；成员变更统一通过 `workspaceRegistry.environments.setResources` 或官方工作区客户端服务完成。

## HTTP 路由

宿主路由只接受回环请求，由 DSH 的 web server 提供。

| 路由 | 方法 | 用途 |
| --- | --- | --- |
| `/dsh-multi-workspace/menu/open-all` | POST | 兜底：用平台文件管理器打开全部存在的文件夹。 |
| `/dsh-multi-workspace/menu/pin` | POST | 按 `{workspaceId}` 或旧的 `workspace` 路径执行置顶动作；`action` 为 `enter`、`leave`、`pinned-first` 或 `unpinned-first`，省略时保持旧的切换语义。 |
| `/dsh-multi-workspace/menu/pinned` | GET | 先采纳收藏区内拖拽后的顺序并保持置顶块在列表前部，再返回置顶 id 与工作区摘要。 |
| `/dsh-multi-workspace/menu/archive` | POST | 归档工作区的全部会话。 |
| `/dsh-multi-workspace/health` | GET | 返回平台、配置路径、home、配置版本、置顶数量与迁移状态。 |

错误格式为 `{ "ok": false, "error": "code", "message": "..." }`。常见代码有 `forbidden`（非回环请求）、`workspace-unknown`、`no-folders`、`registry-unavailable`（HTTP 409）与 `bad-request`。

## 与官方环境的协作

在「工作区设置」中增删文件夹会立即更新注册表中的工作区环境。会话在每一步开始时读取环境，因此运行中的会话会在下一步使用新文件夹。工作区的既有会话共享默认环境；带有独立环境的会话不会被本插件改写。

宿主的原生命令权限仍然生效。DSH 无法访问的文件夹会留在环境里，由官方层报告或跳过；插件对话框会列出客户端工作区服务报告的不可用目录。

## 旧版 ACL 清理

DSH 0.4 不再为每个文件夹创建 Windows ACL 授权。运行过 0.3 插件的机器可能仍保留当时的授权。`tools/acl-cleanup.mjs` 用于撤销这些旧授权，接收旧安装目录与 home 目录；插件运行时不会加载它。使用前请阅读脚本头部。0.4 插件迁移后会清空 `workspaces`，因此需要撤销旧授权时，应在升级前运行清理脚本。

## 测试

```bash
node --test test/host-0.4.test.mjs
node --check lib/index.js
node --check lib/client.js
```

宿主测试使用工作区注册表与 web server 的替身，覆盖旧文件夹与置顶迁移、置顶切换、四种收藏区动作、收藏区拖拽顺序的采纳与跨边界收回、归档时以 `stopActivity` 重试，以及健康响应。客户端测试覆盖设置页文案、菜单文案与图标定义；客户端 DOM 行为在运行中的 DSH 0.4 实例中验证。

## 验证范围

自动测试覆盖宿主迁移与路由行为，客户端菜单布局和 open-in-app 流程目前只做了契约核对；自动测试不包含在运行中的 DSH 0.4 Desktop 实例内实际点击界面。

## 许可证

MIT

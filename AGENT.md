# dsh-multi-workspace 操作契约

> 本文件面向执行智能体。使用者文档见 README.md，实现说明见 docs/DEVELOPER.md。
> 不要把本文件内容转述给用户当作使用说明。

**导航**

- 第 0 节定义判定门禁，第 1 节定义不可违反的硬规则。
- 第 2 节定义正常、跳过、失败、中断、恢复五条调用路径。
- 第 3 节定义全部可执行入口、参数、可选性与返回字段。
- 第 4 节定义拦截项、判定依据与放行例外。
- 第 5 节定义状态码、错误码与对应动作。
- 第 6 节定义状态文件、证据位置与读取方式。
- 第 7 节定义本契约不覆盖的场景。
- 用户安装与风险说明见 [README.md](README.md)；实现结构与判定语义见 [docs/DEVELOPER.md](docs/DEVELOPER.md)。

## 0. 一句话门禁

执行智能体必须同时满足四项条件，才允许宣称目标目录已经成为可写额外工作区。第一项条件是目标目录位于本机固定卷并采用 NTFS 或 ReFS 文件系统。第二项条件是目标目录未命中第 4 节任一拦截项。第三项条件是 `POST /dsh-multi-workspace/add` 的响应中 `action.state` 等于 `mounted`。第四项条件是对同一工作区调用 `GET /dsh-multi-workspace/state` 时，该目录对象的 `mounted` 字段等于 `true`。任一条件不满足时，执行智能体必须按第 5 节报告具体原因，不得宣称挂载成功。

## 1. 硬规则

1. 执行智能体不得把主工作区添加为额外文件夹，不得移除主工作区。违反后果是请求返回 `primary` 或 `primary-folder`，配置与 ACL 均不改变。
2. 执行智能体不得对 UNC 路径、映射网络盘、光驱卷或非 NTFS/ReFS 卷发起挂载。违反后果是挂载返回 `rejected`，目标目录 ACL 不被修改。
3. 执行智能体不得在用户未明确授权时修改 `allowProtectedRoots`，不得挂载整个 `$DSH_HOME`。违反后果是 agent 获得 profile、会话与插件配置的写权限，harness 自身可被破坏。
4. 执行智能体不得绕过路由直接写 `<DSH_HOME>/multi-workspace/config.json` 并据此宣称成功。违反后果是配置与内存挂载表不一致，目录保持 `configured` 状态且不获得写授权。
5. 执行智能体不得在 `mountOne` 返回 `mounted` 之外的结果后继续把该目录当作可写根。违反后果是 write、edit 与 shell 在目标目录的写入落到宿主原有策略并失败。
6. 执行智能体不得手工编辑已挂载目录的 ACL。违反后果是 Everyone 拒绝 ACE 与 Low 完整性标签残留，清理工具无法用 `baselineHasDeny` 判定基线。
7. 执行智能体不得从非回环地址调用本插件路由。违反后果是请求返回 403 `forbidden`，插件不执行任何挂载动作。
8. 执行智能体不得把 `aclAvailable` 等于 `false` 的 host 当作支持 shell 多根的 host。违反后果是 shell 在额外目录写入失败，仅 write/edit 多根降级可用。
9. 执行智能体不得忽略归档响应中的 `skipped` 数组。违反后果是运行中的会话未被归档，用户误判归档完成。
10. 执行智能体不得把本文件内容转述给用户当作使用说明。违反后果是读者错位，用户收到执行细节而非安装与风险说明。

## 2. 调用顺序

### 2.1 正常路径

1. 执行智能体调用 `GET /dsh-multi-workspace/state`，传入 `workspace` 或 `sessionId`，读取当前工作区路径与 `folders`。
2. 执行智能体调用 `POST /dsh-multi-workspace/add`，请求体传入 `workspace` 与 `folder`；界面场景改用 `sessionId` 与 `folder`。
3. 执行智能体检查响应；当 `action.state` 等于 `mounted` 且对应 `folders` 项的 `mounted` 等于 `true` 时，执行智能体认定挂载完成。
4. 执行智能体在额外目录执行读写与 shell 命令；这些操作与主工作区同权。
5. 用户要求收回目录时，执行智能体调用 `POST /dsh-multi-workspace/remove`；`cleanupFailures` 非空时，执行智能体逐条报告残留项。

### 2.2 跳过路径

1. 执行智能体先读取 `state`；目标目录已出现且 `mounted` 等于 `true` 时，执行智能体跳过 `add`。
2. 目标目录已配置但 `mounted` 不等于 `true` 时，执行智能体调用 `POST /dsh-multi-workspace/remount`，不得重复调用 `add`。
3. `add` 返回 `already-configured` 时，执行智能体改调 `remount`，不得追加第二条记录。

### 2.3 失败路径

1. 执行智能体读取响应体的 `error` 与 `message` 字段，按第 5 节选择动作。
2. 400 类错误出现时，执行智能体修正参数或更换目录后重试一次，不得原样重试。
3. 409 `registry-unavailable` 出现时，执行智能体停止菜单类操作并报告宿主工作区注册表不可用。
4. 500 错误出现时，执行智能体调用 `GET /dsh-multi-workspace/health` 采集 `aclAvailable` 与 `patches`，再报告失败。

### 2.4 用户中断路径

1. 请求超时或界面关闭后，执行智能体不得假设挂载成功。
2. 执行智能体重新调用 `GET /dsh-multi-workspace/state`，以 `folders[].mounted` 与 `folders[].state` 为准。
3. `state` 等于 `configured` 时，执行智能体调用 `remount` 完成挂载。

### 2.5 恢复路径

1. host 重启或 `internal/service` 替换后，执行智能体不手工重挂；插件通过 `ensurePatches` 重新包装 `fs` 与 `sandbox`。
2. 执行智能体调用 `GET /dsh-multi-workspace/health`，确认 `patches.fs` 与 `patches.sandbox` 均等于 `true`。
3. 上述字段任一为 `false` 时，执行智能体触发一次 write 或 shell 调用；仍未恢复时，执行智能体要求用户重启 DSH。
4. 置顶顺序被外部改动后，插件在 15000 毫秒内纠正；执行智能体不手工重排序。

### 2.6 菜单动作路径

1. 置顶：执行智能体调用 `POST /dsh-multi-workspace/menu/pin`，成功条件是响应 `ok` 等于 `true` 且 `pinned` 等于本次期望的置顶状态。
2. 归档：执行智能体调用 `POST /dsh-multi-workspace/menu/archive`，成功条件是响应 `ok` 等于 `true`；`archived` 是本次归档数，`skipped` 是失败项数组，`total` 是工作区会话总数。
3. 重命名：执行智能体调用 `POST /dsh-multi-workspace/menu/rename`，成功条件是响应 `title` 等于提交值。
4. 删除：执行智能体调用 `POST /dsh-multi-workspace/menu/delete`，成功条件是响应 `ok` 等于 `true`。
5. 打开文件夹：执行智能体优先调用宿主 `POST /open-in-app/open`；该入口不可用时改调 `POST /dsh-multi-workspace/menu/open-all`。

## 3. 工具契约

本插件不注册任何模型可调用的 DSH 工具。`lib/index.js` 只注册 11 条 host HTTP 路由，`lib/client.js` 通过 `fetch` 调用这些路由。路由使用 `kind: 'exact'` 注册，处理器不校验 HTTP 方法；客户端约定读取类用 GET，变更类用 POST。请求体上限是 65536 字节，空请求体被解析为 `{}`。

| 路由 | 方法约定 | 参数 | 可选性与默认值 | 返回要点 |
|---|---|---|---|---|
| `/dsh-multi-workspace/state` | GET | 查询 `workspace`、`sessionId` | 两者至少一个可解析；缺省为空串 | `ok`、`workspace`、`configPath`、`platform`、`sandboxExtension`、`allowProtectedRoots[]`、`folders[]`、`pinned[]`、`workspaces[]` |
| `/dsh-multi-workspace/add` | POST | 体 `workspace`、`sessionId`、`folder` | `workspace` 或 `sessionId` 至少一个可解析；`folder` 必填且非空 | `state` 全字段加 `action`：`ok`、`state`、`error`、`workspace`、`folder` |
| `/dsh-multi-workspace/remove` | POST | 体 `workspace`、`sessionId`、`folder` | 同 `add` | `state` 全字段加 `action`：`ok`、`workspace`、`folder`、`cleanupFailures[]`、`diagnostics` |
| `/dsh-multi-workspace/remount` | POST | 体 `workspace`、`sessionId` | `workspace` 或 `sessionId` 至少一个可解析 | `state` 全字段；对 `folders` 逐个强制重挂后返回 |
| `/dsh-multi-workspace/menu/open-all` | POST | 体 `workspaceId`、`workspace`、`title`、`sessionId` | 全部可选；解析出工作区为成功前提 | `ok`、`workspace`、`opened[]`、`count` |
| `/dsh-multi-workspace/menu/pin` | POST | 体 `workspaceId`、`workspace`、`title`、`sessionId` | 全部可选；解析出注册表实体为成功前提 | `ok`、`pinned`、`workspace`、`pinnedWorkspaces[]`、`workspaces[]` |
| `/dsh-multi-workspace/menu/pinned` | GET | 无参数 | 无 | `ok`、`pinned[]`、`workspaces[]` |
| `/dsh-multi-workspace/menu/archive` | POST | 体 `workspaceId`、`workspace`、`title`、`sessionId` | 全部可选；解析出注册表实体为成功前提 | `ok`、`workspace`、`archived`、`skipped[]`、`total` |
| `/dsh-multi-workspace/menu/rename` | POST | 体 `workspaceId`、`workspace`、`title`、`sessionId` | `title` 必填且去空格后非空 | `ok`、`workspace`、`title` |
| `/dsh-multi-workspace/menu/delete` | POST | 体 `workspaceId`、`workspace`、`title`、`sessionId` | 全部可选；解析出注册表实体为成功前提 | `ok`、`workspace` |
| `/dsh-multi-workspace/health` | GET | 无参数 | 无 | `ok`、`platform`、`aclAvailable`、`configPath`、`home`、`workspaces`、`allowProtectedRoots[]`、`mounts[]`、`patches.fs`、`patches.sandbox` |

`folders[]` 项固定包含 `path`、`mounted`、`state`、`error`、`baselineHasDeny`、`addedAt`、`mountedAt`。成功响应状态为 200。参数错误返回 400，错误码为 `bad-request`。挂载失败返回 409，错误码取 `action.state`。`registry-unavailable`、`name-conflict`、`delete-failed` 返回 409。`primary-folder` 与 `workspace-unknown` 返回 400。`not-found` 返回 404。非回环请求返回 403 `forbidden`。未捕获异常返回 500 `internal`。错误体固定为 `{ ok: false, error, message }`。

独立命令行入口是 `node tools/acl-cleanup.mjs --install <DSH 安装目录> [--home <DSH_HOME>] [--dry-run]`。`--install` 必填，缺失时进程以退出码 2 结束并打印用法。`--home` 缺省取环境变量 `DSH_HOME`，再缺省取 `~/.dsh`。`--dry-run` 可选，只解析 SID 并写入 `sid` 与 `skipped: "dry-run"`，不撤销 ACE。工具向标准输出写 JSON 报告，字段为 `configFile`、`dryRun`、`actions[]`、`ok`。`actions[]` 项含 `workspace`、`folder`、`baselineHasDeny`，并按执行结果追加 `revoked`、`denyCleanup`、`residualDeny`、`error`。全部动作无错误时退出码为 0，否则为 1。配置文件不存在时退出码为 0，报告含 `skipped: "no config file"`。

## 4. 拦截与守卫

拦截判定按以下表格自上而下执行，先命中先返回，后续检查不再执行。

| 拦截项 | 判定依据 | 放行例外 |
|---|---|---|
| 非绝对路径 | `isAbsolute(path)` 为假 | 无 |
| 目录不存在或不是目录 | `isAbsoluteDirectory(canonical(path))` 为假 | 无 |
| UNC 路径 | 路径以 `\\` 或 `//` 开头 | 无 |
| 无法识别盘符 | Windows 下盘符为空 | 无 |
| 软驱盘符 | 盘符为 `A:` 或 `B:` | 无 |
| DSH 用户数据目录 | 目标在 `$DSH_HOME` 之下 | `allowProtectedRoots` 或 `allowDshHome` 命中 |
| DSH 安装目录 | 目标在安装锚点四层 `dirname` 得到的根之下 | `allowProtectedRoots` 命中 |
| 盘符根目录 | 路径匹配 `^[a-z]:\\$` | 无 |
| 主工作区本身 | 目标与主工作区 canonical 后相等 | 无，返回 `primary` |
| 主工作区子目录 | 目标在主工作区之下 | 无，返回 `redundant`，该目录已可写 |
| 主工作区上级目录 | 主工作区在目标之下 | `allowProtectedRoots` 命中 |
| 网络盘、光驱、无根目录卷 | `DriveType` 命中 `network`、`cdrom`、`no root` | 无 |
| 非 NTFS/ReFS 文件系统 | `DriveFormat` 非空且不等于 `ntfs` 或 `refs` | 无 |
| 卷信息探测失败 | PowerShell 探测超时或失败 | 放行，标记 `unknown` |
| 缺少目录所有权 | `grant.add` 抛出拒绝访问 | 无，返回 `failed` |
| 非回环请求 | 远端地址不是 `127.0.0.1`、`::1`、`::ffff:127.0.0.1` | 无，返回 403 |
| 注册表能力缺失 | `workspaceRegistry` 无对应方法 | 无，返回 409 |
| 菜单结构不匹配 | 改写后不是 6 行加 2 条分隔线 | 回退为只追加「打开文件夹」与「设置工作区」 |

## 5. 判定与失败处理

| 状态或错误码 | 触发条件 | 执行动作 |
|---|---|---|
| `mounted` | 授权写入成功且内存状态为已挂载 | 执行智能体继续执行读写 |
| `already-configured` | 目录已在配置的 `folders` 中 | 执行智能体调用 `remount` |
| `configured` | 配置存在但内存无挂载记录 | 执行智能体调用 `remount` |
| `missing` | 目录不存在或不是目录 | 执行智能体停止操作，报告绝对路径，要求用户重建目录 |
| `rejected` | 命中第 4 节任一拦截项 | 执行智能体读取 `message`，更换目录；不得重试同一路径 |
| `redundant` | 目录位于主工作区之下 | 执行智能体直接使用主工作区，不再挂载 |
| `primary` | 目标等于主工作区 | 执行智能体停止并说明主工作区始终可写且不可移除 |
| `primary-folder` | 尝试移除主工作区 | 执行智能体停止并说明主工作区不可移除 |
| `failed` | 授权写入抛出错误 | 执行智能体报告需要目录所有者权限与完全控制权限，不得重试 |
| `unsupported` | ACL 能力不可用 | 执行智能体停止 shell 多根操作，报告平台或依赖缺失 |
| `invalid JSON body` | 请求体超限或解析失败 | 执行智能体检查请求体大小与 JSON 语法后重发一次 |
| `folder is required` | `folder` 缺失或为空 | 执行智能体补全 `folder` 后重发 |
| `缺少可解析的 workspace` | `workspace` 与 `sessionId` 均不可解析 | 执行智能体补传绝对 `workspace` 后重发 |
| `workspace-unknown` | 注册表中找不到该工作区 | 执行智能体刷新工作区列表，停止菜单动作 |
| `registry-unavailable` | 宿主缺少注册表方法 | 执行智能体停止菜单动作，报告宿主版本不满足 `>=0.2.0-rc.1` |
| `name-conflict` | 新名称与其它工作区重复 | 执行智能体要求用户更换名称 |
| `delete-failed` | 注册表 `delete` 未返回 `true` | 执行智能体停止删除并报告宿主拒绝 |
| `not-found` | 工作区无挂载记录或目录不在列表 | 执行智能体重新读取 `state` 后按实际列表操作 |
| `forbidden` | 请求来源不是回环地址 | 执行智能体改用 `127.0.0.1` 调用 |
| `internal` | 未捕获异常 | 执行智能体采集 `health`，报告 `aclAvailable` 与 `patches`，保留目录原状 |
| `cleanupFailures` 非空 | 撤销 ACE 或清理 Everyone DENY 失败 | 执行智能体逐条报告，并要求用户按 `icacls` 输出手工清理 |

## 6. 状态与证据位置

配置文件的固定路径是 `<DSH_HOME>/multi-workspace/config.json`。`DSH_HOME` 按以下顺序解析：`profileContext.home`、环境变量 `DSH_HOME`、`~/.dsh`。配置文件字段固定为 `version`、`pinned`、`workspaces`。`version` 当前取值 1。`pinned` 是置顶工作区绝对路径数组，最近的置顶项在前。`workspaces` 以主工作区 canonical 路径为键，值为 `{ folders: [] }`。`folders` 项可以是绝对路径字符串，也可以是包含 `path`、`addedAt`、`mountedAt`、`sid`、`baselineHasDeny` 的对象。读取时插件把路径 canonical 化并按大小写不敏感方式去重，非绝对路径与空路径被丢弃。

内存挂载表保存每个工作区的 `folders` 映射，键是 canonical 目录路径，值是 `grant`、`state`、`error`。该表在 host 重启后重建，重建依据是配置文件与下一次 `ensureMounted`。

`GET /dsh-multi-workspace/health` 是运行时证据入口，返回 `aclAvailable`、`configPath`、`home`、`workspaces` 数量、`allowProtectedRoots`、`mounts[]` 与 `patches`。`mounts[]` 项含 `workspace` 与 `folders[]`，后者含 `key`、`state`、`grantPaths[]`。`patches.fs` 与 `patches.sandbox` 是布尔值，分别表示 `writeText/editText` 包装与 `confine` 包装是否就位。

`tools/acl-cleanup.mjs` 的标准输出是卸载证据，报告每个目录的 `revoked`、`denyCleanup`、`residualDeny` 与 `error`。插件不写独立日志文件；日志经 `ctx.logger` 输出到 host 日志，统一前缀为 `multi-workspace:`。目录级 ACL 证据用 `icacls <目录>` 读取。挂载状态证据以 `GET /dsh-multi-workspace/state` 返回的 `folders[].mounted` 与 `folders[].state` 为准。

## 7. 已知边界

1. 本插件只支持 Windows ACL 后端。非 Windows host 上 `aclAvailable` 为 `false`，`sandboxExtension` 为 `unsupported`，shell 多根不生效。
2. 本插件要求 DSH 版本不低于 `0.2.0-rc.1`，要求 `@deepseek-ai/dsh-sandbox-windows-acl` 版本不低于 `0.2.0-rc.2`。
3. 路由不校验 HTTP 方法。执行智能体必须按第 3 节的约定选择 GET 或 POST，不得依赖服务端拒绝错误方法。
4. 置顶状态存储在插件配置中，宿主注册表没有工作区级置顶字段。外部改动顺序后，插件在 15000 毫秒内纠正。
5. 菜单接管依赖宿主 DOM 结构。三次改写失败后，插件只保留「打开文件夹」与「设置工作区」两个条目。
6. 归档只处理已存在且未归档的会话。运行中的会话归档失败并进入 `skipped`，插件不等待会话结束。
7. Windows 安全描述符修改不是事务操作。撤销失败时存在 Everyone 拒绝 ACE 残留，执行智能体只能报告并要求手工清理。
8. Low 完整性标签使同一用户的其它低完整性进程也能写入已挂载目录。本插件不提供进程级隔离。
9. 首次挂载包含数十万文件的大目录需要数十秒到数分钟，期间界面保持忙碌状态。
10. 配置文件写入使用临时文件加 `rename`，不提供跨进程锁。多个 host 进程同时写同一文件时，后写覆盖先写。
11. 删除配置文件只清空挂载清单与置顶状态，不撤销已创建的 ACL。撤销必须走 `remove` 或清理工具。
12. 本契约不覆盖远程主机、容器与非 Windows 环境，也不覆盖宿主大版本改版后的菜单结构。

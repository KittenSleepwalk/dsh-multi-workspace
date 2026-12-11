# dsh-multi-workspace 开发者核对报告

> 本文件面向维护开发者。使用者文档见 ../README.md，执行契约见 ../AGENT.md。
> 三者不要互相复制。

**导航**

- 第 1 节列出实现层硬约束与每条约束的理由。
- 第 2 节给出按文件划分的模块边界。
- 第 3 节按代码顺序描述挂载、卸载、写入、confine、自愈、置顶、菜单接管、归档八条生命周期。
- 第 4 节定义全部判定语义与阈值，本节是数值的唯一权威定义处。
- 第 5 节定义配置文件、状态响应、健康响应与清理报告的字段。
- 第 6 节列出扩展点与每个扩展点的回归验证清单。
- 第 7 节给出可直接执行的调试命令与故障定位顺序。
- 第 8 节列出已知取舍与放弃的后果。
- 使用者文档见 [../README.md](../README.md)，执行契约见 [../AGENT.md](../AGENT.md)。

## 1. 设计约束

1. 授权与撤销必须在 host 进程执行。理由是浏览器半没有 `WRITE_DAC`，`AclWriteGrant.add` 与 `dispose` 都要求写安全描述符的权限，因此 `lib/client.js` 只通过 HTTP 请求 host 执行。
2. 一切路径在进入判定与存储之前必须 canonical 化。理由是写 SID 由 canonical 路径派生，同一目录的不同写法必须落到同一 SID、同一配置键与同一内存映射键。`canonical()` 先调用 `realpathSync.native`，失败时退回 `resolve`；`comparable()` 在 `win32` 上转小写。
3. host 半不得静态导入任何 `@deepseek-ai/dsh-*` 包。理由是插件必须在未安装 ACL 包的 host 上完成加载，静态导入失败会沿 `installFailLoud` 策略阻止 harness 启动。
4. ACL 包解析采用两级回退。第一级使用裸 specifier，依赖 `dsh-app-boot` 注入的运行时解析表；第二级使用 `createRequire(profileContext.installAnchor)` 解析后 `pathToFileURL` 动态导入。理由是不同安装形态的模块解析根不同，单一解析方式在部分 host 上失败。
5. 所有注册动作必须包 `try/catch`。理由是 `ctx.webServer.register`、`ctx.slots.register`、`ctx.on`、`ctx.inject`、`systemPrompt.context` 任一抛错都会中断插件安装，包住之后失败只降低本插件能力。
6. 挂载前置校验必须在 `grant.add` 之前完成。理由是 ACL 写入会向整棵子树传播继承 ACE，执行后不可回滚，先拒绝非法路径可以避免不可逆副作用。
7. 同一工作区的挂载必须串行。理由是并发 `grant.add` 会重复创建 ACE，并发 `persist` 会写重复记录；`mountChain` 以 canonical 工作区为键串行执行 `ensureMounted`。
8. 配置写入必须使用临时文件加 `rename`。理由是进程在写入中途退出会留下半截 JSON，`rename` 在同一卷上是原子替换。该实现不提供跨进程锁，假定同一 `DSH_HOME` 只有单个 host 写者。
9. 配置必须在 `apply` 时同步加载。理由是 `systemPrompt.context` 的 `text` 回调是同步签名，异步读取配置会返回空文本。
10. 卸载必须先用 `dispose` 撤销 Allow ACE，再按 `baselineHasDeny` 决定是否清理 Everyone DENY。理由是 `AclWriteGrant.dispose` 只撤 Allow ACE，Everyone `(CI)(DENY)(DC)` 由 `grantWrite` 另行添加，挂载前的显式 DENY 不属于本插件。
11. 路由必须只接受回环请求。理由是路由能够修改 ACL、工作区名称与工作区注册表，暴露到非回环地址等于把宿主文件权限交给网络。
12. 浏览器半不得直接读写配置文件。理由是配置文件是 host 的唯一状态源，双写会产生两套不一致的挂载表。
13. 菜单改写必须限定固定六项且不得清空菜单。理由是宿主菜单由多个插件共享，清空会删除其它插件条目，固定项集合使改写结果可校验。
14. 浏览器半必须手写 CommonJS 工厂。理由是 DSH Web 客户端通过 `window.__ModuleLoader__.load` 加载插件模块，工厂签名固定为 `{ id, factory }`。

## 2. 模块图

| 文件 | 行数 | 负责 | 不负责 |
|---|---|---|---|
| `lib/index.js` | 1276 | 11 条 host 路由、配置持久化、ACL 授权与撤销、`fs.writeText/editText` 包装、`sandbox.confine` 包装、运行上下文提示词、置顶顺序维护、健康检查、卸载清理 | 菜单渲染、对话框、浏览器路由、ACL 的底层实现 |
| `lib/client.js` | 1914 | 右键菜单接管、设置对话框、会话头部按钮、侧边栏外框与置顶注解、打开文件夹、重命名与删除的输入确认框、toast | 写配置、调用 ACL、决定挂载结果 |
| `tools/acl-cleanup.mjs` | 101 | 读取配置并对每个 `(workspace, folder)` 撤销 Allow ACE、按基线清理 Everyone DENY、回读 `icacls` 报告残留 | 修改配置、恢复 Low 完整性标签之外的系统状态 |
| `cordis.patch.yml` | 4 | bundle patch，向 profile 插件树插入 `id: multi-workspace` 行 | 声明插件入口与客户端资源 |
| `package.json` | 68 | 包名、版本、exports、`dsh.bundle.patch`、`dsh.client`、peerDependencies | 运行逻辑 |

模块之间的调用方向固定为：`lib/client.js` 通过 `fetch` 调用 `lib/index.js` 注册的路由；`lib/index.js` 通过动态导入调用 `@deepseek-ai/dsh-sandbox-windows-acl`；`tools/acl-cleanup.mjs` 独立运行，不导入 `lib/index.js`。

## 3. 关键生命周期

### 3.1 挂载生命周期

1. 路由 `POST /add` 读取请求体。`readBody` 累计字节，超过 65536 字节返回 `null`，路由抛出 400 `invalid JSON body`。
2. 路由调用 `resolveWorkspace` 解析工作区。解析顺序是 `agents.get(sessionId).session.header.cwd`、`sessions.get(sessionId).header.cwd` 或 `sessions.store.get(sessionId).header.cwd`、显式绝对 `workspace`。全部失败时路由抛出 400。
3. 路由校验 `folder` 为非空字符串，否则抛出 400 `folder is required`。
4. `addFolder` 计算 `ws` 与 `root` 的 canonical 路径。两者相等时返回 `primary`，不写配置。
5. `addFolder` 调用 `describeRejection`。返回 `redundant` 时目录位于主工作区之下，函数直接返回且不写配置；返回其它文案时抛出 400。
6. `addFolder` 检查目标是否为主工作区的上级目录。命中且未获 `allowProtectedRoots` 放行时抛出 400，`error` 为 `bad-request`。
7. `addFolder` 读取或创建 `config.workspaces[ws]`，对已存在目录返回 `already-configured`。
8. `addFolder` 追加 `{ path, addedAt }` 并触发 `persist`。
9. `addFolder` 调用 `mountOne`。`mountOne` 依次检查 ACL 能力、目录存在性、拒绝规则、冗余规则、上级目录规则与卷类型。任一检查失败时返回对应状态，不写入内存挂载表。
10. `mountOne` 调用 `snapshotDeny` 记录挂载前显式 Everyone DENY，把结果写入配置项的 `baselineHasDeny`。
11. `mountOne` 调用 `workspaceWriteSid` 取得写 SID，`AclWriteGrant.create` 创建授权对象，`grant.add(root, false)` 写入 ACE。失败时调用 `grant.dispose()` 清理半成品，写入 `state: failed`，返回错误文案。
12. `mountOne` 成功时写入 `{ grant, state: 'mounted' }`，更新配置项的 `mountedAt`、`sid`、`baselineHasDeny`，触发 `persist`，并记录 `multi-workspace: mounted ...` 日志。
13. 路由返回 `stateOf(workspace)` 与 `action`。`action.state` 不等于 `mounted` 且不等于 `already-configured` 时，路由抛出 409。

### 3.2 卸载生命周期

1. `POST /remove` 校验请求体与工作区。
2. `removeFolder` 对主工作区抛出 400 `primary-folder`。
3. 无配置桶时抛出 404 `not-found`，目录不在列表时抛出 404 `not-found`。
4. `unmountOne` 记录 `beforeAcl` 诊断，调用 `existing.grant.dispose()`；失败时把 `撤销 ACE 失败` 压入 `failures`。
5. `unmountOne` 记录 `afterDisposeAcl`。配置项存在且 `baselineHasDeny !== true` 时调用 `removeAmbientDeny`，用 `icacls <root> /remove:d *S-1-1-0` 删除 Everyone DENY；失败时把 `清理 Everyone DENY 失败` 压入 `failures`。
6. `unmountOne` 记录 `afterCleanupAcl`，从内存映射删除该目录，返回 `{ ok, failures, diagnostics }`。
7. `removeFolder` 从配置数组删除该项并触发 `persist`。
8. 路由返回 `stateOf` 与 `action`。`action.ok` 为 `false` 时客户端报告 `cleanupFailures`，目录仍从配置移除。

### 3.3 write/edit 包装生命周期

1. `ensurePatches` 调用 `patchFs(ctx.get('fs'))`。
2. `patchFs` 检查 `PATCH_MARK`，已打标则直接返回，保证幂等。
3. `patchFs` 检查 `writeText` 与 `editText` 均为函数。任一缺失时记录 `ctx.fs has no writeText/editText` 并返回，write/edit 多根能力关闭。
4. `patchFs` 用 `defineProperty` 写入 `PATCH_MARK`，把 `writeText` 替换为 `patchedWriteText`，把 `editText` 替换为 `patchedEditText`。
5. 包装函数调用 `mapPolicyForTarget`。该函数只在 `policy.mode === 'workspace-write'` 时生效，按 `folderEntriesOf` 取得额外根，用 `isUnder(resolvePath(display), root)` 预过滤，再用 `fsService.resolve(display).targetKey` 精确匹配。
6. 命中额外根时，包装函数把 `policy.workspaceRoot` 替换为该根，调用原函数；未命中或映射抛错时使用原 `policy`，保证主工作区行为不变。
7. `ctx.effect` 注册清理函数。清理时只在当前函数名仍为 `patchedWriteText` 或 `patchedEditText` 时恢复原函数，并删除 `PATCH_MARK`。

### 3.4 shell confine 生命周期

1. `ensurePatches` 调用 `patchSandbox(ctx.get('sandbox'))`。
2. `patchSandbox` 检查 `PATCH_MARK_CONFINE` 与 `confine` 是否为函数。缺失时记录 `ctx.sandbox has no confine` 并返回，shell 多根能力关闭。
3. `patchSandbox` 把 `confine` 替换为 `patchedConfine`。该函数在 `policy.mode === 'workspace-write'` 且 `policy.workspaceRoot` 为字符串时先 `await ensureMounted(policy.workspaceRoot)`。
4. `ensureMounted` 读取配置中的 `folders`，按工作区串行调用 `mountOne`。单目录失败只记录 warn，不中断其余目录。
5. `patchedConfine` 在授权失败时记录 `confine pre-grant failed`，然后仍调用原 `confine`，由宿主沙盒按原策略拒绝写入。
6. 清理函数在函数名仍为 `patchedConfine` 时恢复 `confine` 并删除 `PATCH_MARK_CONFINE`。

### 3.5 自愈生命周期

1. `apply` 调用一次 `ensurePatches`。
2. `apply` 订阅 `internal/service` 事件。事件触发时再次调用 `ensurePatches`，用于 `fs` 或 `sandbox` 服务被替换的场景。
3. `apply` 使用 `ctx.inject(['fs'])` 与 `ctx.inject(['sandbox'])` 在服务就绪时补丁。
4. 任一补丁抛错时只记录 warn，不向外抛出，保证 host 启动不受影响。

### 3.6 置顶生命周期

1. `apply` 读取 `config.pinned`。
2. `pinned` 非空时调用 `schedulePinOrder('startup')`。
3. `schedulePinOrder` 用 250 毫秒防抖调用 `enforcePinOrder`。
4. `enforcePinOrder` 读取 `workspaceRegistry.list()`，把置顶项按配置顺序排到最前，其余项保持注册表顺序；顺序一致时直接返回。
5. 顺序不一致时从尾到头调用 `registry.insertBefore(ordered[i], ordered[i+1])`。
6. `POST /menu/pin` 翻转置顶状态，`unshift` 或 `splice` 后写入配置并立即 `enforcePinOrder`。
7. `apply` 监听 `domain/changed`，在 `domain` 为 `workspace` 且 `table` 为 `workspaces` 时重新调度。
8. `apply` 建立 15000 毫秒轮询，在 `pinned` 非空时执行 `enforcePinOrder('interval')`。定时器调用 `unref`，不阻止进程退出。
9. 卸载时清除定时器与待执行的防抖定时器。

### 3.7 菜单接管生命周期

1. 客户端订阅 `contextMenus.active`。找不到服务时挂载 `document` 捕获阶段的 `contextmenu` 监听，并每 500 毫秒探测一次，最多探测 10 次。
2. 命中工作区行时调用 `beginTakeover(value)`，记录工作区 id、路径与标题。
3. 接管状态在 4000 毫秒后超时，超时未成功则执行 `layoutFallback`。
4. `pollForMenu` 每 40 毫秒查找 `[role="menu"]` 且含 `button[role="menuitem"]` 的根，找到后 `attachToMenu`。
5. 附加后等待 130 毫秒的 DOM 静默窗口，再执行 `layoutMenu`。
6. `layoutMenu` 复用官方重命名与删除节点，补齐缺失节点，按 `[rename, open, sepA, pin, folders, sepB, archive, delete]` 排序，隐藏其它条目。
7. 改写后校验可见行数为 6、分隔线为 2、所有节点都在菜单内。校验失败时恢复隐藏节点的 `display`、恢复原顺序、隐藏本次创建的行，返回 `retry`。
8. 每次尝试后 350 毫秒复查布局签名。签名变化时重试；尝试次数达到 3 次时执行 `layoutFallback`。
9. `layoutFallback` 只保留「打开文件夹」与「设置工作区」，隐藏本插件创建的置顶、归档、重命名、删除节点，并把 `data-dmw-menu` 置为 `fallback`。

### 3.8 归档生命周期

1. `POST /menu/archive` 校验注册表具备 `archiveSession`，否则抛出 409。
2. 路由解析工作区实体，失败时抛出 400 `workspace-unknown`。
3. 路由读取 `registry.archivedSessionIds` 构造已归档集合。
4. 路由遍历实体的 `sessionIds`。已归档会话跳过；归档成功时 `archived` 加一；归档抛错时把 `{ sessionId, message }` 压入 `skipped`。
5. 路由返回 `{ ok, workspace, archived, skipped, total }`，其中 `total` 是遍历前的会话总数。

## 4. 判定语义

### 4.1 挂载通过判定

挂载通过的完整条件是 `mountOne` 返回 `ok: true` 且 `state: 'mounted'`。`mountOne` 的返回状态集合是 `mounted`、`missing`、`rejected`、`redundant`、`failed`、`unsupported`。`stateOf` 对没有内存记录的目录返回 `mounted: false` 与 `state: 'configured'`。

### 4.2 拒绝判定顺序

`describeRejection` 按固定顺序执行，命中即返回，后续检查不执行。

| 顺序 | 条件 | 返回文案或结果 |
|---|---|---|
| 1 | `isAbsolute(path)` 为假 | `必须是绝对路径` |
| 2 | `isAbsoluteDirectory(canonical(path))` 为假 | `目录不存在或不是文件夹` |
| 3 | 路径以 `\\` 或 `//` 开头 | `不支持 UNC 网络路径` |
| 4 | `win32` 下 `driveOf` 为空 | `无法识别盘符` |
| 5 | 盘符为 `A:` 或 `B:` | `不支持软驱盘符` |
| 6 | 未放行且位于 `$DSH_HOME` 之下 | `不能选择 DSH 自己的用户数据目录（$DSH_HOME）` 加提示 |
| 7 | 未放行且位于安装根之下 | `不能选择 DSH 安装目录` 加提示 |
| 8 | `win32` 下路径匹配 `^[a-z]:\\$` | `不能选择盘符根目录` |

安装根的计算方式是对 `profileContext.installAnchor` 连续调用四次 `dirname` 后取 canonical 路径。放行判定由 `allowProtectedRoots` 或 `allowDshHome` 展开后的根集合与目标路径做前缀比较，前缀比较区分完整路径段，不做裸字符串前缀匹配。

### 4.3 工作区关系判定

1. `comparable(root) === comparable(ws)` 判定为主工作区本身。
2. `isUnder(root, ws)` 判定为目标在主工作区之下，返回 `redundant`，该目录已随主工作区可写。
3. `isUnder(ws, root)` 判定为目标为主工作区上级，未放行时抛出 400。
4. 放行只跳过受保护根与上级目录两项，不跳过主工作区本身、主工作区子目录、UNC、盘符与卷类型检查。

### 4.4 卷判定

1. 非 `win32` 跳过卷检查，返回 `{ ok: true, format: 'n/a', type: 'n/a' }`。
2. 盘符为空时返回 `无法识别盘符`。
3. PowerShell 命令为 `$d=[System.IO.DriveInfo]::new('<letter>'); Write-Output ($d.DriveType); Write-Output ($d.DriveFormat)`，超时为 8000 毫秒。
4. 探测失败时返回 `ok: true` 与 `unknown: true`，放行挂载。
5. `DriveType` 含 `network` 或 `no root directory` 时拒绝。
6. `DriveType` 含 `cdrom` 或 `no root` 时拒绝。
7. `DriveFormat` 非空且不匹配 `^(ntfs|refs)$` 时拒绝。

### 4.5 授权结果判定

1. `grant.add` 抛出的错误匹配 `access is denied` 或 `win32 5` 时，返回 `failed`，文案为需要 `WRITE_OWNER` 或完全控制。
2. 其它异常同样返回 `failed`，文案保留原始错误。
3. 授权成功时记录 `mountedAt` 当前 ISO 时间、`sid`、`baselineHasDeny`。
4. 重复挂载已有授权且未传 `force: true` 时直接返回 `mounted`，不重复写 ACE。

### 4.6 清理判定

1. 挂载前快照只统计显式 Everyone DENY，含 `(I)` 的继承 ACE 不计入 `baselineHasDeny`。
2. `baselineHasDeny` 为 `true` 时卸载不删除 Everyone DENY。
3. `baselineHasDeny` 为 `false` 或缺失时卸载执行 `icacls <root> /remove:d *S-1-1-0`。
4. 删除后重新读取 `icacls`，仍存在显式 Everyone DENY 时判定清理失败。

### 4.7 阈值与常量

| 常量或参数 | 值 | 位置与作用 |
|---|---|---|
| `MAX_BODY_BYTES` | 65536 字节 | `lib/index.js`，请求体上限 |
| `MAX_VOLUME_PROBE_MS` | 8000 毫秒 | `lib/index.js`，卷探测超时 |
| `execFile` 的 `maxBuffer` | 4194304 字节 | `lib/index.js`，命令输出上限 |
| 配置写临时文件后缀 | `.tmp-<pid>-<date>` | `lib/index.js`，原子替换 |
| 置顶防抖 | 250 毫秒 | `lib/index.js`，`schedulePinOrder` |
| 置顶轮询 | 15000 毫秒 | `lib/index.js`，兜底纠正 |
| `TAKEOVER_LIMIT` | 3 次 | `lib/client.js`，菜单改写上限 |
| `TAKEOVER_DEADLINE_MS` | 4000 毫秒 | `lib/client.js`，接管总超时 |
| `QUIET_MS` | 130 毫秒 | `lib/client.js`，DOM 静默窗口 |
| 菜单轮询 | 40 毫秒 | `lib/client.js`，`pollForMenu` |
| 布局复查 | 350 毫秒 | `lib/client.js`，`scheduleVerify` |
| 置顶缓存 | 1500 毫秒 | `lib/client.js`，`PIN_CACHE` |
| 外框注解防抖 | 140 毫秒 | `lib/client.js`，`scheduleAnnotate` |
| 对话框刷新 | 3000 毫秒 | `lib/client.js`，`setInterval` |
| 头部按钮轮询 | 8000 毫秒 | `lib/client.js`，`HeaderButton` |
| toast 显示 | 2400 毫秒 | `lib/client.js`，`showToast` |
| 菜单服务探测 | 500 毫秒乘 10 次 | `lib/client.js`，DOM 回退探测 |
| 菜单布局校验 | 6 行加 2 条分隔线 | `lib/client.js`，`layoutMenu` 与 `visibleRowStats` |
| 健康检查补丁判定 | `patches.fs` 与 `patches.sandbox` 均为 `true` | `lib/index.js` |

### 4.8 状态枚举

1. `mounted`：ACE 写入成功且内存记录为已挂载。
2. `configured`：配置存在但内存无记录，只在 `stateOf` 中出现。
3. `missing`：目录不存在或不是目录。
4. `rejected`：命中拒绝规则或卷检查失败。
5. `redundant`：目录位于主工作区之下。
6. `failed`：授权写入抛错。
7. `unsupported`：ACL 能力不可用。
8. `primary`：目标等于主工作区。
9. `already-configured`：目录已在配置中。

### 4.9 噪声排除

1. 继承 ACE 通过 `(I)` 标记排除，不参与 `baselineHasDeny` 与残留判定。
2. 路径比较在 `win32` 上忽略大小写，统一转换反斜杠。
3. 配置读取按 canonical 路径去重，后出现的重复项被丢弃。
4. 目录枚举对不存在的目录返回空数组，不抛错。
5. 客户端注解只处理 `[data-row-key^="workspace:"]` 行，其它 DOM 变化不触发重绘。

## 5. 数据格式

### 5.1 配置文件

路径固定为 `<DSH_HOME>/multi-workspace/config.json`，缩进为两个空格。

```json
{
  "version": 1,
  "pinned": ["D:\\projects\\alpha"],
  "workspaces": {
    "D:\\projects\\alpha": {
      "folders": [
        {
          "path": "D:\\shared\\assets",
          "addedAt": "2026-01-01T00:00:00.000Z",
          "mountedAt": "2026-01-01T00:00:01.000Z",
          "sid": "<写 SID 字符串>",
          "baselineHasDeny": false
        }
      ]
    }
  }
}
```

| 字段 | 类型 | 含义与约束 |
|---|---|---|
| `version` | 数字 | 当前固定为 1 |
| `pinned` | 字符串数组 | 置顶工作区绝对路径，最近置顶在前，读取时 canonical 化并去重 |
| `workspaces` | 对象 | 键为主工作区 canonical 路径 |
| `workspaces.*.title` | 字符串或缺失 | 工作区标题副本，非字符串时在读取时丢弃 |
| `workspaces.*.folders` | 数组 | 额外目录列表，元素为字符串或对象 |
| `folders[].path` | 字符串 | 目录绝对路径，非绝对路径在读取时丢弃 |
| `folders[].addedAt` | ISO 字符串 | 添加时间，缺失时补当前时间 |
| `folders[].mountedAt` | ISO 字符串 | 最近成功挂载时间，仅在成功时写入 |
| `folders[].sid` | 字符串 | 写 SID，仅在成功时写入 |
| `folders[].baselineHasDeny` | 布尔 | 挂载前是否存在显式 Everyone DENY，仅在快照成功时写入 |

读取规则：`loadConfigSync` 在文件不存在时返回 `{ version: 1, workspaces: {}, pinned: [] }`；解析失败时记录 warn 并返回空配置。写入规则：先 `JSON.stringify(config, null, 2)` 生成快照，再写入同目录临时文件并 `rename` 覆盖目标文件。

### 5.2 状态响应

`GET /dsh-multi-workspace/state` 返回以下结构。

```json
{
  "ok": true,
  "workspace": "D:\\projects\\alpha",
  "configPath": "<USERPROFILE>\\.dsh\\multi-workspace\\config.json",
  "platform": "win32",
  "sandboxExtension": "windows-acl",
  "allowProtectedRoots": [],
  "folders": [
    {
      "path": "D:\\shared\\assets",
      "mounted": true,
      "state": "mounted",
      "baselineHasDeny": false,
      "addedAt": "2026-01-01T00:00:00.000Z",
      "mountedAt": "2026-01-01T00:00:01.000Z"
    }
  ],
  "pinned": [],
  "workspaces": [{ "id": "1", "path": "D:\\projects\\alpha", "title": "alpha", "pinned": false }]
}
```

`sandboxExtension` 在 `win32` 上为 `windows-acl`，在其它平台为 `unsupported`。`folders[].error` 在没有错误时不出现在序列化结果中，读取方必须按缺失处理。

### 5.3 健康响应

`GET /dsh-multi-workspace/health` 返回以下结构。

```json
{
  "ok": true,
  "platform": "win32",
  "aclAvailable": true,
  "configPath": "<USERPROFILE>\\.dsh\\multi-workspace\\config.json",
  "home": "<USERPROFILE>\\.dsh",
  "workspaces": 2,
  "allowProtectedRoots": [],
  "mounts": [
    {
      "workspace": "D:\\projects\\alpha",
      "folders": [
        { "key": "d:\\shared\\assets", "state": "mounted", "grantPaths": ["D:\\shared\\assets"] }
      ]
    }
  ],
  "patches": { "fs": true, "sandbox": true }
}
```

`mounts` 只包含本进程内已建立的内存记录，不包含配置中尚未挂载的目录。`grantPaths` 取自 `grant.paths`，缺失时返回空数组。

### 5.4 清理报告

`tools/acl-cleanup.mjs` 输出以下结构。

```json
{
  "configFile": "<USERPROFILE>\\.dsh\\multi-workspace\\config.json",
  "dryRun": false,
  "actions": [
    {
      "workspace": "D:\\projects\\alpha",
      "folder": "D:\\shared\\assets",
      "baselineHasDeny": false,
      "revoked": true,
      "denyCleanup": { "exit": 0, "stderr": "" },
      "residualDeny": false
    }
  ],
  "ok": true
}
```

`dryRun` 为 `true` 时动作对象改为包含 `sid` 与 `skipped: "dry-run"`。动作抛错时写入 `error` 字符串，`ok` 为 `false`。

### 5.5 路由错误响应

所有路由错误使用固定结构 `{ ok: false, error, message }`。`error` 是机器可读码，`message` 是中文或英文可读文案。`readBody` 的上限是 65536 字节，超过上限与 JSON 解析失败都映射为 `invalid JSON body`。

### 5.6 其它文件

本插件不写日志文件、不写数据库、不写 ACL 基线快照文件。唯一持久化文件是配置文件，唯一的临时文件是配置写入过程中的 `.tmp-<pid>-<date>` 文件，该文件在 `rename` 成功后消失。

## 6. 扩展点

### 6.1 新增拒绝规则

修改位置：`lib/index.js` 的 `describeRejection`。规则必须插入到顺序敏感的位置，并保持“先命中先返回”。

回归验证清单：

1. 执行 `node --check lib/index.js`。
2. 调用 `POST /add` 覆盖新规则命中与未命中两种输入。
3. 确认 `stateOf` 返回的 `error` 文案与新规则一致。
4. 同步更新 `AGENT.md` 第 4 节拦截表与第 5 节错误动作。
5. 同步更新 `README.md` 与 `README.zh-CN.md` 的边界说明。

### 6.2 新增路由

修改位置：`lib/index.js` 的 `ctx.inject(['webServer'])` 块。新路由必须使用 `route(inner, path, handler)` 注册，以继承回环校验、补丁调用与错误包装。

回归验证清单：

1. 执行 `node --check lib/index.js`。
2. 用 `GET http://127.0.0.1:<端口>/dsh-multi-workspace/<新路径>` 验证回环可达。
3. 用非回环来源验证返回 403 `forbidden`。
4. 验证错误响应为 `{ ok: false, error, message }`。
5. 同步更新 `AGENT.md` 第 3 节工具契约表。

### 6.3 新增配置字段

修改位置：`emptyConfig`、`normalizeConfig`、`persist` 的调用点、`stateOf`。新字段必须有默认值，读取必须容忍缺失。

回归验证清单：

1. 执行 `node --check lib/index.js`。
2. 删除配置文件后调用 `GET /state`，验证默认值生效。
3. 写入含缺失字段的配置文件，验证插件按默认值继续启动。
4. 写入无法解析的 JSON，验证插件记录 `config read failed` 并返回空配置。
4. 验证 `persist` 写出的 JSON 含新字段。
5. 同步更新 `DEVELOPER.md` 第 5 节与 `AGENT.md` 第 6 节。

### 6.4 更换 ACL 后端

修改位置：`createAclLoader`、`mountOne`、`unmountOne`、`tools/acl-cleanup.mjs`。新后端必须提供 `workspaceWriteSid`、`AclWriteGrant.create`、`grant.add`、`grant.dispose`、`grant.paths`。

回归验证清单：

1. 执行 `node --check lib/index.js` 与 `node --check tools/acl-cleanup.mjs`。
2. 在未安装 ACL 包的 host 上启动，验证 harness 正常启动且 `aclAvailable` 为 `false`。
3. 执行一次 `add`、一次 `remove`，验证 `state` 从 `mounted` 回到 `configured`。
4. 执行 `node tools/acl-cleanup.mjs --install <目录> --dry-run`，验证输出含 `sid` 与 `skipped`。
5. 同步更新 `README.md` 的 peerDependencies 说明。

### 6.5 新增菜单项

修改位置：`lib/client.js` 的 `MENU_LABEL`、`classifyLabel`、`ICON_BODY`、`layoutMenu`、`layoutFallback`、`runMenuAction`。固定六项的校验必须同步修改 `visibleRowStats` 的期望值，并同步修改 `expectedLayoutSignatures`。

回归验证清单：

1. 执行 `node --check lib/client.js`。
2. 打开工作区右键菜单，确认可见行数等于新的期望值且分隔线为 2。
3. 触发宿主重渲染，确认 350 毫秒复查后布局稳定。
4. 连续触发三次改写失败，确认回退布局只保留允许的条目。
5. 同步更新 `README.md` 的菜单说明与 `AGENT.md` 第 2.6 节。

### 6.6 调整置顶策略

修改位置：`lib/index.js` 的 `desiredWorkspaceOrder`、`enforcePinOrder`、`schedulePinOrder` 与轮询间隔。新策略必须保持“置顶块在前、其余保持注册表顺序”。

回归验证清单：

1. 执行 `node --check lib/index.js`。
2. 置顶两个工作区，验证顺序为最近置顶在前。
3. 新建工作区，验证新工作区出现在置顶块之后。
4. 手工调用 `registry.insertBefore` 打乱顺序，验证 15000 毫秒内恢复。
5. 同步更新 `README.md` 的置顶限制说明。

### 6.7 新增客户端 UI

修改位置：`lib/client.js` 的 `apply` 与 `exports`。新 UI 必须通过 `clientCtx.get` 读取宿主服务，不得直接访问配置文件。

回归验证清单：

1. 执行 `node --check lib/client.js`。
2. 刷新 Web GUI，验证样式节点只注入一次。
3. 卸载插件，验证 `ctx.effect` 清理函数移除样式与监听器。
4. 在宿主重渲染后重复触发，验证没有重复节点。

## 7. 调试

以下命令可直接复制执行。端口取 Web GUI 的实际端口，示例使用 8089。

```powershell
$base = 'http://127.0.0.1:8089/dsh-multi-workspace'
Invoke-RestMethod "$base/health" | ConvertTo-Json -Depth 8
```

```powershell
$base = 'http://127.0.0.1:8089/dsh-multi-workspace'
Invoke-RestMethod "$base/state?workspace=D%3A%5Cprojects%5Calpha" | ConvertTo-Json -Depth 8
```

```powershell
$base = 'http://127.0.0.1:8089/dsh-multi-workspace'
$body = @{ workspace = 'D:\projects\alpha'; folder = 'D:\shared\assets' } | ConvertTo-Json
Invoke-RestMethod "$base/add" -Method Post -ContentType 'application/json' -Body $body | ConvertTo-Json -Depth 8
```

```powershell
$base = 'http://127.0.0.1:8089/dsh-multi-workspace'
$body = @{ workspace = 'D:\projects\alpha'; folder = 'D:\shared\assets' } | ConvertTo-Json
Invoke-RestMethod "$base/remove" -Method Post -ContentType 'application/json' -Body $body | ConvertTo-Json -Depth 8
```

```powershell
icacls 'D:\shared\assets'
```

```powershell
node tools/acl-cleanup.mjs --install '<USERPROFILE>\AppData\Roaming\dsh-tauri\dependencies\dsh' --dry-run
```

```powershell
node --check lib/index.js
node --check lib/client.js
node --check tools/acl-cleanup.mjs
```

```powershell
Select-String -Path lib/index.js -Pattern 'MAX_BODY_BYTES|MAX_VOLUME_PROBE_MS|15000|250'
Select-String -Path lib/client.js -Pattern 'TAKEOVER_LIMIT|TAKEOVER_DEADLINE_MS|QUIET_MS|setInterval'
```

故障定位顺序：

1. 先读 `health`。`aclAvailable` 为 `false` 时检查 ACL 包安装与平台，`patches.fs` 或 `patches.sandbox` 为 `false` 时触发一次 write 或 shell 调用后复读。
2. 再读 `state`。`folders[].state` 为 `configured` 时调用 `remount`；为 `failed` 时读 `error` 与 `icacls` 输出。
3. 检查 `icacls` 输出中的 `Everyone` 与 `(DENY)` 行，区分显式 ACE 与含 `(I)` 的继承 ACE。
4. 在 host 日志中搜索前缀 `multi-workspace:`，按 `mounted`、`mount failed`、`config write failed`、`pinned order failed` 分类。
5. ACL 残留无法通过 `remove` 清理时，执行清理工具的 `--dry-run` 确认 SID，再去掉 `--dry-run` 执行。

## 8. 已知取舍

| 取舍点 | 当前选择 | 放弃的后果 |
|---|---|---|
| 权限实现层 | 使用 Windows ACL 后端在操作系统层授权 | 修改目录安全描述符，向整棵子树传播 Low 完整性标签，授权常驻 |
| 授权持久性 | Allow ACE 与 Low 标签在会话与重启后保留 | 删除配置文件不会撤销权限，必须走 `remove` 或清理工具 |
| 置顶状态存储 | 写入插件配置 `pinned` | 宿主注册表没有工作区级置顶字段，需要 15000 毫秒轮询纠正外部改动 |
| 菜单实现 | 订阅 `contextMenus.active` 并改写 DOM | 依赖宿主菜单结构，宿主改版后只能回退为两个条目 |
| 改写次数 | 最多 3 次后回退 | 与其它插件争夺菜单时放弃置顶、归档、重命名、删除四个条目 |
| 挂载并发 | 每工作区串行 | 多目录首次挂载总耗时等于各目录耗时之和 |
| ACL 依赖 | 动态导入并降级 | 缺少 ACL 包时 shell 多根静默失效，仅 write/edit 多根可用 |
| 路由方法 | 不校验 HTTP 方法 | 任意方法都能到达处理器，契约依赖客户端自觉 |
| confine 前置 | 每次 `workspace-write` 调用前执行 `ensureMounted` | 已挂载场景重复进入 `mountOne`，以幂等跳过换取授权确定性 |
| 路径映射 | 先按显示路径预过滤再调用 `fsService.resolve` | 预过滤失败时依赖 `resolve`，符号链接场景以解析结果为准 |
| 配置并发 | 临时文件加 `rename`，无跨进程锁 | 两个 host 同时写同一 `DSH_HOME` 时后写覆盖先写 |
| ACL 基线 | 只保存 `baselineHasDeny` 布尔值 | 无法还原挂载前的完整安全描述符，残留 DENY 需要手工删除 |
| 归档语义 | 只归档未运行且未归档的会话 | 运行中的会话留在 `skipped`，归档不是全量保证 |
| 平台范围 | 只实现 Windows ACL | 非 Windows host 上 shell 多根不可用，仅保留 write/edit 多根 |

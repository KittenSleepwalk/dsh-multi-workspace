# Changelog

Version history of `@kittensleepwalk/dsh-multi-workspace`.

## v0.2.0 — DSH 0.4 适配

- 多文件夹工作区改用 0.4 官方 workspace environment（`EnvironmentStore.setResources`）；主文件夹保持环境资源第一项。移除运行时的 ACL/沙箱策略补丁与额外提示词注入，会话环境由宿主负责登记可写根。
- 旧版以文件夹路径保存的工作区配置在首次读取时迁移到对应 workspace id；pin 顺序保留并接入 0.4 工作区列表。仍保留 `tools/acl-cleanup.mjs` 供清理 0.3 时代遗留的 ACL。
- 客户端改用 0.4 的 `workspaces` / `uiWorkspace` 服务；工作区右键菜单保留六项布局与置顶、打开全部文件夹、归档、重命名、删除；打开全部文件夹按 open-in-app 偏好依次打开主文件夹与额外文件夹。
- 插件详情「设置」页改为紧凑页头、个人徽记与三步引导卡片；插件图标替换为带金色羽毛与黑猫边框的专属图标。
- 新增 0.4 宿主与客户端测试，文档按 0.4 行为重写。

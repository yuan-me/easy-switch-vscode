# Easy Switch 0.3.3

修复在 Linux x64 版 Codex `26.51209.41427` 启用或恢复 Fast 时找不到 `use-service-tier-availability-*.js` 的错误。新版 Codex 将这些脚本移到了 `webview/assets/async/`，无需手动新建或改名。

- 适配新版速度菜单、请求和排队消息，保留旧版补丁的恢复能力。
- 脚本缺失或尚未适配时，可以取消，或确认本次以普通模式切换。插件会保留 Fast 偏好，不会修改未识别的脚本。

在 VS Code 的 Remote-SSH 窗口运行“Extensions: Install from VSIX...”，选择 `easy-switch-remote-0.3.3.vsix`，确认安装在 SSH 服务器端并重载。手动停止使用目标目录的所有 Codex 后端后，对原服务商重新执行“切换并重载”。

已在官方 Linux x64 扩展文件副本及隔离后端验证，尚未完成真实 Remote-SSH 窗口验收。

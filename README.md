# Easy Switch

在 VS Code 的 Linux Remote-SSH 窗口中切换 Codex 的 ChatGPT 和 API 服务商，保留原聊天。

![Easy Switch](extensions/vscode/resources/icon.png)

## 安装

1. 从 [GitHub Releases](https://github.com/yuan-me/easy-switch-vscode/releases/latest) 下载 `.vsix`。
2. 用 Remote-SSH 连接 Linux 服务器，在该窗口运行“Extensions: Install from VSIX...”。确认 Easy Switch 和官方 Codex 都安装在 SSH 服务器端。
3. 重载窗口，在 Easy Switch 侧边栏添加服务商。填好 API 地址和密钥后，点击“获取模型列表”，勾选要在 Codex 中显示的模型，选一个作为默认模型。模型需支持 Responses API。保存后点击“切换并重载”生效。

安装包同时包含 Linux x64 和 ARM64 工具，服务器无需编译 Rust。0.3.1 起，未验证的 Codex 版本仅显示警告，继续切换；旧聊天初始化也不再因版本号被阻断。Fast 保留界面文件内容校验。已完成的测试见 [兼容性说明](extensions/vscode/COMPATIBILITY.md)。完整的配置、手动停止提醒和恢复步骤见 [使用说明](extensions/vscode/README.md)。

0.2.0 将服务商配置合并为单页表单，生效的 Fast 状态显示为绿色，并更新了扩展与侧栏图标。服务商设置中保留 Fast 开关。启用并切换后，可在 Codex 中选择 Standard / Fast；启用时会对三个界面模块应用可恢复补丁。实际速度和费用取决于服务商，详见 [Fast 说明](extensions/vscode/README.md)。

## 0.4.0 更新

- 获取模型时保留服务商声明的输入类型、推理档位和默认值。普通模式与 Fast 使用同一套解析规则。当前档位不再受支持时，切换会改用有效的默认档位。
- 侧边栏会核对当前 Codex 的实际模块和配置。升级 Codex 后补丁失效时，不再仅凭配置显示 Fast 已启用。
- 先备份全部待修改文件，再应用 Fast。写入出错或切换失败时，会撤销本次已完成的修改。遇到尚未适配的版本仍可选择普通模式。

升级后，在 Easy Switch 中编辑服务商，重新获取并保存模型列表。手动停止使用该数据目录的 Codex 后端，再执行“切换并重载”。如果服务商和本机同名模板都未提供输入类型，图片会随请求发送给所选服务商。

0.3.3 修复了 Codex `26.51209.41427` 启用 Fast 时找不到旧脚本的错误。遇到尚未适配的界面文件，确认页会提供普通模式选项，本次切换无需更改已保存的 Fast 设置。

## 新模型的图片输入和推理档位

0.3.2 起，模型没有声明输入类型时，Codex 可以将图片发给所选服务商。明确标为纯文本的模型保持原样。切换时会修正当前模型不支持的旧档位 `none`，优先采用模型自己的默认值。升级后请先手动停止使用目标目录的 Codex 后端，再对原服务商执行一次“切换并重载”。

## 无需 sudo

0.1.8 已移除全部进程检查和自动停止逻辑。切换、修复和恢复前会显示红色提醒，由用户手动停止当前及其他窗口、CLI 的 Codex 后端，再确认继续。插件不验证停写状态；仍有进程写入可能损坏聊天。文件校验、加密备份和回滚保留。

## 修复损坏聊天

0.1.7 提供“Easy Switch: 修复聊天记录”。先查看侧边栏的逐项说明，确认后加密备份并修复，重载后再切换服务商。已取消跳过损坏聊天的方案。只能处理有明确证据的截断模式；缺失图片和未知尾部无法还原，操作前会说明。详细范围见[使用说明](extensions/vscode/README.md)。

## 更新

启动后自动检查 GitHub 正式版，最多每天一次；窗口持续打开时也会检查。同一个新版本只自动提醒一次。点击“查看更新”打开发布页，下载安装包后，在 SSH 窗口中通过 VSIX 更新并重载。不会自动安装或中断聊天。

侧边栏右上角和命令面板都有“Easy Switch: 检查更新”。在设置中关闭 `easySwitch.autoCheckUpdates` 可停用自动检查，手动检查仍可用。检查从远端发起，需要服务器能访问 `api.github.com`；失败时请检查远端网络或代理。

更新检查不发送服务商配置、密钥或聊天。只有带正确名称 VSIX 附件的正式 Release 才会提示更新，草稿和预发布版不参与检查。未发布新版本或自动检查失败时，不弹出打扰提示。

## 开发与发布

这是从 [Easy Switch](https://github.com/yuan-me/easy-switch) 拆出的 VS Code 扩展仓库。`extensions/vscode` 是界面与安装包，`crates/vscode-helper` 是远端切换工具，`crates/core` 是共享 Rust 核心。

构建步骤见使用说明。GitHub Actions 会在 Linux x64 和 ARM64 上运行测试、编译工具，再运行扩展测试与包审计。推送与 `extensions/vscode/package.json` 版本一致的 `v版本号` 标签后，测试通过才会创建 Release，并附上 VSIX 和 SHA-256 审计报告。发布步骤见 [发布说明](RELEASING.md)。

当前启用的 API 密钥仍明文保存在服务器配置中，文件限制为当前用户访问。管理员可能读取它；请勿上传 Codex 配置、聊天目录或账号文件。部分跨服务商加密历史可能无法继续使用，遇到这种情况可保留聊天并切回原服务商。

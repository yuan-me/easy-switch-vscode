import * as vscode from 'vscode';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as os from 'node:os';
import { randomUUID } from 'node:crypto';
import { absolutePath, discoverTarget, type Target } from './environment';
import { supportedCodexVersions } from './compatibility';
import { confirmManualStop } from './manualStop';
import { runHelper, progressMessage, type HelperRequest, type HelperResult, type Operation } from './helper';
import { ProviderStore, official, providerUrl, validateKey, validateOfficialModel, type Provider } from './storage';
import { fetchProviderModels } from './providerModels';
import { registerUpdates } from './updates';
import { prepareFast } from './fast';
import { editProviderForm } from './providerForm';
import { providersHtml } from './providersView';

class Row extends vscode.TreeItem {
  constructor(label: string, readonly provider?: Provider, readonly children?: Row[]) {
    super(label, children?.length ? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.None);
    if (provider) {
      this.id = provider.id;
      this.contextValue = provider.id === 'official' ? 'official-provider' : 'api-provider';
      this.iconPath = new vscode.ThemeIcon(provider.id === 'official' ? 'account' : 'server');
      this.command = { command: 'easySwitch.switchProvider', title: '切换并重载', arguments: [this] };
      this.tooltip = provider.id === 'official' ? '使用服务器上保留的 ChatGPT 登录。' : `${provider.name}\n${provider.baseUrl}\n模型：${provider.model}\n点击“切换并重载”后使用此服务商。`;
    }
  }
}
interface Ready { sourceTarget: Target; target: Target; store: ProviderStore; storeRoot: string; binary: string; codex: vscode.Extension<unknown> }
const unfinished = (operation: Operation) => !['Complete', 'Restored', 'RolledBack'].includes(operation.state);

async function confirmHttp(url: URL, action: string): Promise<void> {
  if (url.protocol !== 'http:' || ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) return;
  const choice = await vscode.window.showWarningMessage(`连接 ${url.host} 使用未加密的 HTTP，发送的密钥和内容可能被网络中的其他人读取。`, { modal: true }, action);
  if (choice !== action) throw new Error('已取消。可改用 HTTPS 后重试。');
}

class SwitchView implements vscode.TreeDataProvider<Row>, vscode.WebviewViewProvider, vscode.Disposable {
  private readonly changed = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this.changed.event;
  private readonly status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 20);
  private ready?: Ready;
  private result?: HelperResult;
  private error?: string;
  private progress?: string;
  private busy = false;
  private reloadPending = false;
  private operationUncertain = false;
  private promptedRecovery = false;
  private providerView?: vscode.WebviewView;
  private readonly viewNonce = randomUUID();
  constructor(private readonly context: vscode.ExtensionContext) {
    this.status.command = 'easySwitch.switchProvider';
    this.status.text = '$(arrow-swap) Easy Switch';
    this.status.show();
  }
  dispose(): void { this.status.dispose(); this.changed.dispose(); }
  getTreeItem(item: Row): vscode.TreeItem { return item; }
  resolveWebviewView(view: vscode.WebviewView): void {
    this.providerView = view;
    view.webview.options = { enableScripts: true, localResourceRoots: [] };
    this.context.subscriptions.push(view.webview.onDidReceiveMessage(message => {
      if (!['addProvider', 'editProvider', 'switchProvider', 'removeProvider'].includes(message?.action)) return;
      const provider = this.ready && [official, ...this.ready.store.list()].find(p => p.id === message.id);
      if (message.action !== 'addProvider' && !provider) return;
      void vscode.commands.executeCommand(`easySwitch.${message.action}`, provider ? new Row(provider.name, provider) : undefined);
    }), view.onDidDispose(() => { if (this.providerView === view) this.providerView = undefined; }));
    this.update();
  }
  getChildren(element?: Row): Row[] {
    if (element) return element.children ?? [];
    if (!this.ready) return [new Row('服务器就绪后显示服务商')];
    const rows: Row[] = [];
    for (const provider of [official, ...this.ready.store.list()]) {
      const row = new Row(provider.name, provider);
      row.description = provider.id === this.result?.activeProviderId ? '当前配置' : provider.id === 'official' ? '' : provider.model;
      if (provider.id === this.result?.activeProviderId && this.result.nativeFastEnabled) row.description += ' · Fast 已启用';
      else if (provider.nativeFast) row.description += ' · Fast 待启用';
      if (provider.id === this.result?.activeProviderId) row.iconPath = new vscode.ThemeIcon('check', new vscode.ThemeColor('testing.iconPassed'));
      rows.push(row);
    }
    const add = new Row('添加 API 服务商');
    add.command = { command: 'easySwitch.addProvider', title: '添加 API 服务商' };
    add.iconPath = new vscode.ThemeIcon('add');
    rows.push(add);
    return rows;
  }
  getInformation(element?: Row): Row[] {
    if (element) return element.children ?? [];
    const rows: Row[] = [];
    if (this.ready) {
      const server = new Row(`SSH · ${os.hostname()}`), directory = new Row(this.ready.target.home);
      server.iconPath = new vscode.ThemeIcon('remote'); directory.iconPath = new vscode.ThemeIcon('folder');
      directory.tooltip = `Codex 数据目录：${this.ready.target.home}\n数据库目录：${this.result ? this.ready.target.sqliteHome ?? this.ready.target.home : '尚未确认'}\n使用此目录的其他 Codex 窗口和 CLI 也会使用这份配置。`;
      rows.push(server, directory);
    }
    if (this.error) {
      const row = new Row('检查未通过 · 点击查看完整错误');
      row.iconPath = new vscode.ThemeIcon('warning', new vscode.ThemeColor('list.warningForeground'));
      row.tooltip = this.error; row.command = { command: 'easySwitch.showError', title: '查看错误详情' }; rows.push(row);
    }
    if (!this.ready) { if (!this.error) rows.push(new Row('正在识别服务器…')); return rows; }
    if (this.result?.repairPlan) {
      const children = this.result.repairPlan.items.map(item => {
        const row = new Row(`${path.basename(item.path)} · 第 ${item.line} 行`);
        row.description = item.missingImage ? '图片无法恢复' : '有可核实的修复方案';
        row.tooltip = `${item.path}\n${item.detail}`;
        return row;
      });
      const plan = new Row(`待修复：${this.result.repairPlan.fileCount} 个聊天文件，${children.length} 处异常`, undefined, children);
      plan.iconPath = new vscode.ThemeIcon('warning');
      plan.command = { command: 'easySwitch.repairHistories', title: '查看并确认修复' };
      rows.push(plan);
    }
    if (this.progress) { const p = new Row(this.progress); p.iconPath = new vscode.ThemeIcon('loading~spin'); rows.push(p); }
    if (this.result && this.reloadPending && !this.operationUncertain && !this.result.operations?.some(unfinished)) {
      const reload = new Row('操作已完成，点击重载窗口');
      reload.iconPath = new vscode.ThemeIcon('refresh');
      reload.command = { command: 'easySwitch.reload', title: '重载窗口' };
      rows.push(reload);
    }
    for (const operation of this.result?.operations?.filter(unfinished) ?? []) {
      const row = new Row(`待恢复：${operation.description}`);
      row.iconPath = new vscode.ThemeIcon('warning');
      row.command = { command: 'easySwitch.recover', title: '恢复中断操作' };
      rows.push(row);
    }
    return rows;
  }
  private update(): void {
    const active = this.result?.activeProviderId;
    const name = active === 'official' ? official.name : this.ready?.store.list().find(p => p.id === active)?.name ?? '外部配置';
    this.status.text = this.busy ? '$(sync~spin) Easy Switch' : `$(arrow-swap) ${this.error ? '检查未通过' : !this.result ? '检查中' : this.reloadPending ? '待重载' : name}`;
    this.status.tooltip = this.error ?? `Easy Switch · ${os.hostname()}\n配置目录：${this.ready?.target.home ?? '尚未识别'}\n显示当前保存的配置；连接是否正常，请发送一条消息确认。`;
    this.changed.fire();
    if (this.providerView) {
      const html = providersHtml(this.ready ? [official, ...this.ready.store.list()] : [], active, this.result?.nativeFastEnabled === true, this.busy, this.viewNonce);
      if (this.providerView.webview.html !== html) this.providerView.webview.html = html;
    }
  }
  async command(task: () => Promise<void>): Promise<void> {
    if (this.busy) { void vscode.window.showInformationMessage('切换操作正在进行，请等待完成。'); return; }
    this.busy = true;
    this.update();
    await vscode.commands.executeCommand('setContext', 'easySwitch.busy', true);
    try { await task(); }
    catch (error) {
      if (this.operationUncertain && this.ready) {
        try {
          this.result = await runHelper(this.ready.binary, this.request(this.ready, 'inspect'));
          this.adoptTarget(this.ready, this.result);
          this.operationUncertain = false;
        } catch { /* Keep reload blocked until the operation state can be inspected. */ }
      }
      const message = error instanceof Error ? error.message : '操作失败，请刷新检查状态。';
      const canReload = this.reloadPending && !this.operationUncertain && !this.result?.operations?.some(unfinished);
      const action = await vscode.window.showErrorMessage(message, ...(canReload ? ['重载 Codex'] : []));
      if (action === '重载 Codex') await this.reload();
    } finally {
      this.busy = false; this.progress = undefined;
      await vscode.commands.executeCommand('setContext', 'easySwitch.busy', false);
      this.update();
    }
  }
  private async resolve(): Promise<Ready> {
    if (process.platform !== 'linux' || vscode.env.remoteName !== 'ssh-remote') throw new Error('请在连接 Linux 服务器的 Remote-SSH 窗口中，将 Easy Switch 安装到 SSH 服务器。');
    if (this.context.extension.extensionKind !== vscode.ExtensionKind.Workspace) throw new Error('Easy Switch 当前没有运行在服务器端，请检查远程扩展安装位置。');
    const codex = vscode.extensions.getExtension('openai.chatgpt');
    if (!codex || codex.extensionKind !== vscode.ExtensionKind.Workspace) throw new Error('请在此 SSH 服务器上安装并启用官方 Codex（openai.chatgpt）。');
    const target = await discoverTarget();
    const store = await ProviderStore.open(this.context.globalState, this.context.secrets, target.home);
    const arch = process.arch === 'x64' ? 'linux-x64' : process.arch === 'arm64' ? 'linux-arm64' : undefined;
    if (!arch) throw new Error('当前服务器架构不受支持。请使用 Linux x64 或 arm64。');
    const binary = path.join(this.context.extensionPath, 'bin', arch, 'easy-switch-helper');
    await fs.access(binary, fs.constants.X_OK).catch(() => { throw new Error('切换工具缺失或无法执行，请重新安装 Easy Switch。'); });
    const storeRoot = path.join(this.context.globalStorageUri.fsPath, store.namespace, store.scope);
    return { sourceTarget: { ...target }, target, store, storeRoot, binary, codex };
  }
  private request(ready: Ready, action: HelperRequest['action']): HelperRequest {
    // Effective paths from config must not become an environment override on the next request.
    const projectDirs = (vscode.workspace.workspaceFolders ?? []).map(folder => folder.uri.fsPath);
    return { protocolVersion: 1, action, ...ready.sourceTarget, storeRoot: ready.storeRoot, projectDirs };
  }
  private adoptTarget(ready: Ready, result: HelperResult): void {
    if (result.home !== ready.target.home) throw new Error('切换工具返回的 Codex Home 与当前目标不一致，已停止操作。');
    if (result.sqliteHome != null) ready.target.sqliteHome = absolutePath(result.sqliteHome, '数据库目录');
    else delete ready.target.sqliteHome;
    this.error = undefined;
  }
  async refresh(): Promise<void> {
    this.ready = undefined; this.result = undefined; this.error = undefined;
    this.update();
    try {
      const ready = await this.resolve();
      this.ready = ready; this.update();
      const result = await runHelper(ready.binary, this.request(ready, 'inspect'));
      this.adoptTarget(ready, result);
      if (result.nativeFastEnabled) {
        // An extension update can replace the UI without changing config.toml.
        const plan = await prepareFast(ready.codex.extensionPath).catch(error => {
          void vscode.window.showWarningMessage(String(error));
          return undefined;
        });
        result.nativeFastEnabled = plan?.installed === true;
      }
      this.ready = ready; this.result = result; this.error = undefined; this.operationUncertain = false;
      this.update();
      if (!this.promptedRecovery && result.operations?.some(unfinished)) {
        this.promptedRecovery = true;
        void vscode.window.showWarningMessage('上次切换未完成。请点击侧边栏的“待恢复”项目，恢复后再切换。');
      }
    } catch (error) {
      this.result = undefined;
      this.error = error instanceof Error ? error.message : '无法检查服务器配置。';
      this.update();
      throw error;
    }
  }
  private requireReady(): Ready { if (!this.ready) throw new Error(this.error ?? '请先刷新并确认服务器配置。'); return this.ready; }
  async showError(): Promise<void> {
    if (!this.error) { void vscode.window.showInformationMessage('当前没有检查错误。'); return; }
    const document = await vscode.workspace.openTextDocument({ language: 'plaintext', content: this.error });
    await vscode.window.showTextDocument(document, { preview: true });
  }
  private async choose(row?: Row, apiOnly = false): Promise<Provider | undefined> {
    const ready = this.requireReady();
    const values = [...(apiOnly ? [] : [official]), ...ready.store.list()];
    if (row?.provider) {
      const found = values.find(p => p.id === row.provider!.id);
      if (!found) throw new Error('该服务商已经被删除，请刷新。');
      return found;
    }
    const item = await vscode.window.showQuickPick(values.map(p => ({ label: p.name, description: p.id === 'official' ? '使用已有 ChatGPT 登录' : p.model, provider: p })), { title: 'Easy Switch · 选择服务商', placeHolder: '选择要操作的服务商' });
    return item?.provider;
  }
  async edit(row?: Row, create = false): Promise<void> {
    const ready = this.requireReady();
    if (!create && row?.provider?.id === 'official') { await this.configureOfficialModel(ready); return; }
    const existing = create ? undefined : await this.choose(row, true);
    if (!create && !existing) return;
    const savedKey = existing ? await ready.store.key(existing.id) : undefined;
    const saved = await editProviderForm(existing, !!savedKey, async input => {
      const { key, ...values } = input;
      const provider: Provider = { id: existing?.id ?? `esv_${randomUUID().replaceAll('-', '')}`, ...values };
      await confirmHttp(providerUrl(provider.baseUrl), '仍然保存');
      await ready.store.save(provider, key || undefined);
    }, async (baseUrl, key) => {
      const url = providerUrl(baseUrl);
      if (!key && existing && providerUrl(existing.baseUrl).href !== url.href) throw new Error('API 地址已更改，请重新输入密钥。');
      const credential = key || savedKey || '';
      validateKey(credential);
      await confirmHttp(url, '仍然获取模型');
      return fetchProviderModels(url, credential, ready.binary);
    });
    if (!saved) return;
    this.update();
    void vscode.window.showInformationMessage('已保存服务商。点击“切换并重载”开始使用。');
  }
  async remove(row?: Row): Promise<void> {
    const ready = this.requireReady();
    if (!this.result) throw new Error('尚未确认当前服务商，请先刷新检查，避免删除正在使用的配置。');
    const provider = await this.choose(row, true);
    if (!provider) return;
    if (provider.id === this.result?.activeProviderId) throw new Error('请先切换到其他服务商，再删除当前服务商。');
    const action = await vscode.window.showWarningMessage(`删除“${provider.name}”及插件保存的密钥？`, { modal: true, detail: '此操作不会删除 Codex 聊天。' }, '删除');
    if (!action) return;
    await ready.store.remove(provider.id); this.update();
  }
  private supported(ready: Ready): void {
    const version: unknown = ready.codex.packageJSON.version;
    if (typeof version !== 'string' || !supportedCodexVersions.has(version)) void vscode.window.showWarningMessage(`当前服务器上的 Codex 版本（${typeof version === 'string' ? version : '未知'}）尚未通过兼容测试，将继续操作。若遇到兼容问题，可恢复备份或使用已验证版本：${[...supportedCodexVersions].join('、')}。`);
    if (vscode.workspace.getConfiguration('chatgpt').get<string>('cliExecutable')) throw new Error('当前 Codex 使用自定义 CLI，无法确认后端归属。请恢复官方内置 CLI 后重试。');
  }
  async switch(row?: Row): Promise<void> {
    if (this.result?.operations?.some(unfinished)) { await this.recover(); return; }
    if (this.result?.repairPlan) { await this.repairHistories(); return; }
    const provider = await this.choose(row);
    if (!provider) return;
    const ready = this.requireReady();
    this.supported(ready);
    const fast = provider.nativeFast ? await prepareFast(ready.codex.extensionPath) : undefined;
    const apiKey = provider.id === 'official' ? undefined : await ready.store.key(provider.id);
    if (provider.id !== 'official' && !apiKey) throw new Error('当前客户端没有该服务商的密钥，请编辑服务商重新输入。');
    let officialModel = this.result?.officialModel ?? ready.store.officialModel();
    if (officialModel == null) {
      officialModel = await this.configureOfficialModel(ready);
      if (officialModel === undefined) return;
    }
    const { catalog, ...route } = provider;
    const standardOnly = provider.nativeFast && !fast;
    if (standardOnly) route.nativeFast = false;
    const excluded = new Set(catalog?.excluded);
    const targetProvider: HelperRequest['provider'] = provider.id === 'official' ? { id: 'official' } : {
      ...route, capabilities: catalog?.capabilities, visibleModels: catalog || standardOnly
        ? [provider.model, ...(catalog?.available ?? []).filter(id => id !== provider.model && !excluded.has(id))]
        : undefined
    };
    const before = await runHelper(ready.binary, { ...this.request(ready, 'inspect'), provider: targetProvider, apiKey, officialModel });
    this.adoptTarget(ready, before);
    if (before.nativeFastEnabled) before.nativeFastEnabled = this.result?.nativeFastEnabled === true;
    this.result = before;
    if (before.operations?.some(unfinished)) { this.update(); await this.recover(); return; }
    if (before.repairPlan) { this.update(); await this.repairHistories(); return; }
    const configFingerprint = before.configFingerprint;
    if (!configFingerprint) throw new Error('切换工具没有返回配置指纹，无法安全提交。');
    officialModel = before.officialModel ?? officialModel;
    this.update();
    const settings = before.settingsPlan;
    if (settings && ready.codex.packageJSON.version !== '26.1021.22027') void vscode.window.showWarningMessage('旧聊天设置初始化目前仅在官方 Codex 26.1021.22027 上完成验证。当前版本将继续进入确认步骤，确认后会备份并初始化旧聊天设置。');
    const settingsDetail = settings ? `\n\n发现 ${settings.fileCount} 个旧聊天缺少自身的设置快照。本次会保存加密恢复信息（大聊天优先使用差量），并为这些聊天建立新设置：只读文件、网络受限、需要时向你申请权限，协作模式为默认。旧审批、协作模式、推理偏好和插件禁用列表无法可靠还原，将使用新设置的默认值；不会复制父聊天的权限。消息正文、线程关系和归档状态保留，已有有效快照的聊天保留原设置。切换后如需写文件，请在官方 Codex 中调整权限。\n\n待初始化的文件：\n${settings.items.slice(0, 10).map(i => i.path).join('\n')}${settings.fileCount > 10 ? `\n另有 ${settings.fileCount - 10} 个文件。` : ''}` : '';
    const fastDetail = standardOnly ? '\n\n当前 Codex 的界面文件缺失或尚未适配。本次不启用 Fast，不修改界面文件，保留已保存的 Fast 设置。'
      : fast ? '\n\nFast 将备份并修改此版本 Codex 的三个界面模块。仅对当前已启用 Fast 的 Easy Switch 服务商开放选项，仍需在 Codex 中手动选择 Fast。实际速度和费用取决于服务商。可运行“恢复 Codex Fast 界面原件”撤销补丁。' : '';
    const action = settings ? '初始化旧聊天设置并切换' : '切换并重载';
    const accepted = await confirmManualStop(`切换到“${provider.name}”并重载 VS Code？`, `服务器：${os.hostname()}\nCodex 数据目录：${ready.target.home}\n已有聊天：${before.sessionCount ?? '未知'} 个${fastDetail}\n\n切换会迁移聊天并更新共享配置；遇到损坏记录先修复，不会跳过。API 密钥会以明文保存在服务器配置中。如果新服务商无法读取加密历史，原记录会保留，可切回原服务商。${settingsDetail}`, standardOnly ? '以普通模式' + action : action);
    if (!accepted) return;
    const journalKey = await ready.store.journalKey();
    await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'Easy Switch', cancellable: false }, async progress => {
      this.progress = '正在备份并切换'; this.update(); progress.report({ message: this.progress });

      const rollbackFast = await fast?.apply();
      let result: HelperResult;
      try {
        this.operationUncertain = true;
        result = await runHelper(ready.binary, { ...this.request(ready, 'switch'), provider: targetProvider, apiKey, journalKey, expectedConfigFingerprint: configFingerprint, officialModel, settingsFingerprint: settings?.fingerprint }, event => {
          this.progress = progressMessage(event); this.update(); progress.report({ message: this.progress });
        });
        if (!result.committed) throw new Error('切换结果尚未确认。请刷新并检查是否有待恢复的操作。');
      } catch (error) {
        await rollbackFast?.();
        throw error;
      }
      this.result = result; this.operationUncertain = false; this.reloadPending = true; this.update();
    });
    await this.reload();
  }
  private async configureOfficialModel(ready: Ready): Promise<string | undefined> {
    const input = await vscode.window.showInputBox({ title: 'Easy Switch · 官方恢复模型', prompt: '切回官方时使用的模型 ID（在 Codex 模型选择器查看）', placeHolder: '填写一次即可保存；官方配置已指定模型时优先使用配置中的值', value: ready.store.officialModel(), ignoreFocusOut: true, validateInput: validateOfficialModel });
    if (input === undefined) return undefined;
    await ready.store.saveOfficialModel(input);
    return input.trim();
  }
  async recover(): Promise<void> {
    const ready = this.requireReady();
    this.supported(ready);
    const snapshot = await runHelper(ready.binary, this.request(ready, 'inspect'));
    this.adoptTarget(ready, snapshot);
    const pending = snapshot.operations?.filter(unfinished) ?? [];
    if (!pending.length) { this.result = snapshot; void vscode.window.showInformationMessage('没有需要恢复的操作。'); return; }
    const choice = pending.length === 1 ? pending[0] : (await vscode.window.showQuickPick(pending.map(operation => ({ label: operation.description, description: operation.state, operation })), { title: '选择要恢复的操作' }))?.operation;
    if (!choice) return;
    const accepted = await confirmManualStop('恢复中断前的配置和会话，然后重载窗口？', `服务器：${os.hostname()}\n目录：${ready.target.home}\n\n恢复会校验备份和现有文件；发生外部修改时将停止，不覆盖新的内容。`, '恢复并重载');
    if (!accepted) return;
    const journalKey = await ready.store.journalKey(false);
    this.operationUncertain = true;
    const result = await runHelper(ready.binary, { ...this.request(ready, 'recover'), operationId: choice.id, journalKey }, event => { this.progress = progressMessage(event); this.update(); });
    if (!result.committed) throw new Error('恢复结果尚未确认。请刷新并检查待恢复的操作。');
    this.result = result; this.operationUncertain = false; this.reloadPending = true; this.update();
    await this.reload();
  }
  async repairHistories(): Promise<void> {
    const ready = this.requireReady();
    this.supported(ready);
    const snapshot = await runHelper(ready.binary, this.request(ready, 'inspect'));
    this.adoptTarget(ready, snapshot); this.result = snapshot; this.update();
    if (snapshot.operations?.some(unfinished)) { await this.recover(); return; }
    const plan = snapshot.repairPlan;
    if (!plan) { void vscode.window.showInformationMessage('没有发现需要修复的记录。'); return; }
    if (!snapshot.configFingerprint) throw new Error('缺少配置指纹，不能修复。');
    const missing = plan.items.filter(i => i.missingImage).length;
    const accepted = await confirmManualStop('修复聊天记录并重载窗口？',
      `服务器：${os.hostname()}\n目录：${ready.target.home}\n涉及 ${plan.fileCount} 个聊天文件、${plan.items.length} 处异常，逐项说明见侧边栏。\n\n完整记录保留原字节。截断残片保存在加密原件备份中；修复副本使用可核实的完整记录，不猜补未知内容。${missing ? `\n有 ${missing} 处图片及尾部内容无法恢复：将保留工具调用 ID 和文字，用明确修复说明替代损坏图片。这不是无损修复。` : ''}\n\n操作会加密保留原件，再用修复副本替换活动聊天文件；校验失败则回滚。修复不更换服务商，重载后再点击目标服务商切换。`, '备份、修复并重载');
    if (!accepted) return;
    const journalKey = await ready.store.journalKey();
    await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'Easy Switch · 修复聊天', cancellable: false }, async progress => {
      this.operationUncertain = true;
      const result = await runHelper(ready.binary, { ...this.request(ready, 'repair'), journalKey,
        expectedConfigFingerprint: snapshot.configFingerprint!, repairFingerprint: plan.fingerprint }, event => {
        this.progress = progressMessage(event); this.update(); progress.report({ message: this.progress });
      });
      if (!result.committed) throw new Error('修复结果尚未确认，请刷新并检查中断操作。');
      this.result = result; this.operationUncertain = false; this.reloadPending = true; this.update();
    });
    await this.reload();
  }
  async cleanupFiles(): Promise<void> {
    const ready = this.requireReady();
    await runHelper(ready.binary, this.request(ready, 'cleanup'));
    void vscode.window.showInformationMessage('已清理未提交或已完成回滚的失败操作文件，以及成功操作的提交副本。聊天、成功操作的恢复备份和未完成回滚所需文件保留。');
    await this.refresh();
  }
  async restoreFast(): Promise<void> {
    const ready = this.requireReady();
    this.ensureStable();
    const restore = await prepareFast(ready.codex.extensionPath, true);
    if (!restore) {
      void vscode.window.showInformationMessage('当前 Codex 没有可恢复的 Fast 补丁，未修改文件。');
      return;
    }
    if (!await confirmManualStop('恢复 Codex Fast 界面原件并重载？', '将恢复 Easy Switch 保存的三个官方界面模块。服务商和聊天不变；API 模式的原生 Fast 选项将不再开放。', '恢复并重载')) return;
    await restore.apply();
    await this.reload();
  }
  private ensureStable(): void {
    this.requireReady();
    if (!this.result) throw new Error('尚未确认操作状态，请先刷新检查，再打开 Codex 或重载窗口。');
    if (this.operationUncertain || this.result?.operations?.some(unfinished)) throw new Error('切换尚未完成。请先刷新并恢复中断操作，再重载 Codex，以免写入尚未迁移完的聊天。');
  }
  async openCodex(): Promise<void> {
    this.ensureStable();
    await vscode.commands.executeCommand('chatgpt.openSidebar');
  }
  async reload(): Promise<void> {
    this.ensureStable();
    try { await vscode.commands.executeCommand('workbench.action.reloadWindow'); }
    catch { throw new Error(this.reloadPending ? '操作已完成，但窗口未能重载。请运行“开发人员: 重新加载窗口”。' : '窗口重载失败，请手动重新加载窗口。'); }
  }
}

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  registerUpdates(context);
  const view = new SwitchView(context);
  context.subscriptions.push(view,
    vscode.window.registerTreeDataProvider<Row>('easySwitch.information', {
      onDidChangeTreeData: view.onDidChangeTreeData,
      getTreeItem: item => view.getTreeItem(item),
      getChildren: item => view.getInformation(item)
    }),
    vscode.window.registerWebviewViewProvider('easySwitch.providers', view));
  const commands: Record<string, (row?: Row) => Promise<void>> = {
    addProvider: () => view.edit(undefined, true), editProvider: row => view.edit(row), removeProvider: row => view.remove(row),
    switchProvider: row => view.switch(row), refresh: () => view.refresh(), recover: () => view.recover(), reload: () => view.reload(),
    openCodex: () => view.openCodex(), repairHistories: () => view.repairHistories(), cleanupFiles: () => view.cleanupFiles(), restoreFast: () => view.restoreFast(), showError: () => view.showError()
  };
  for (const [name, callback] of Object.entries(commands)) context.subscriptions.push(vscode.commands.registerCommand(`easySwitch.${name}`, (row?: Row) => view.command(() => callback(row))));
  await vscode.commands.executeCommand('setContext', 'easySwitch.busy', false);
  // Refresh errors belong in the sidebar; do not interrupt every unrelated VS Code startup.
  try { await view.refresh(); } catch { /* refresh preserves the actionable error in the sidebar */ }
}

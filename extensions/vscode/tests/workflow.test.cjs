const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const fs = require('node:fs/promises');
const helper = require('../out/helper');
const environment = require('../out/environment');
const { ProviderStore } = require('../out/storage');

const provider = { id: 'esv_' + 'a'.repeat(32), name: '服务商 A', baseUrl: 'https://example.com/v1', model: 'model-a' };
const home = '/home/test/.codex';
const pending = [{ id: 'operation-one', description: '中断切换', state: 'Applying', fileCount: 3 }];
const repairPlan = { fingerprint: 'a'.repeat(64), fileCount: 1, items: [{ path: '/synthetic/rollout.jsonl', line: 4, detail: '图片无法恢复，保留原件备份', missingImage: true }] };
const settingsPlan = { fingerprint: 'b'.repeat(64), fileCount: 139, items: Array.from({ length: 139 }, (_, n) => ({ threadId: `thread-${n}`, path: `/synthetic/${n}.jsonl`, sourceHash: 'c'.repeat(64) })) };

test('missing settings are previewed and cancellation cannot initialize or switch', () => host({ settingsPlan, cancelConfirmation: true }, async ({ commands, events }) => {
  await commands.get('easySwitch.switchProvider')({ provider });
  assert.ok(events.some(e => e.detail?.includes('139 个旧聊天') && e.detail.includes('只读文件、网络受限') && e.detail.includes('不会复制父聊天')));
  assert.ok(!events.some(e => e.mutation));
}));

test('confirmed initialization passes the exact inspected fingerprint with the switch', () => host({ settingsPlan }, async ({ commands, events }) => {
  await commands.get('easySwitch.switchProvider')({ provider });
  const writes = events.filter(e => e.mutation);
  assert.equal(writes.length, 1);
  assert.equal(writes[0].mutation.action, 'switch');
  assert.equal(writes[0].mutation.settingsFingerprint, settingsPlan.fingerprint);
  assert.ok(events.indexOf('confirm') < events.indexOf(writes[0]));
}));

test('unvalidated initialization warns and continues through confirmation and reload', () => host({ settingsPlan, version: '26.1007.21434' }, async ({ commands, events, messages }) => {
  await commands.get('easySwitch.switchProvider')({ provider });
  assert.ok(messages.some(m => m.includes('初始化目前仅在')));
  const writes = events.filter(e => e.mutation);
  assert.equal(writes.length, 1);
  assert.equal(writes[0].mutation.settingsFingerprint, settingsPlan.fingerprint);
  assert.ok(events.indexOf('confirm') < events.indexOf(writes[0]));
  assert.ok(events.includes('reload'));
}));

test('native sidebar separates information and providers with only one refresh and add entry', () => host({}, async ({ view }) => {
  const manifest = require('../package.json');
  assert.equal(manifest.contributes.viewsContainers.activitybar[0].title, 'Easy Switch');
  assert.deepEqual(manifest.contributes.views.easySwitch.map(v => [v.id, v.name]), [
    ['easySwitch.information', '服务器信息'], ['easySwitch.providers', '服务商']
  ]);
  const info = view.getInformation();
  assert.equal(info.length, 2);
  assert.match(info[0].label, /^SSH · /);
  assert.equal(info[1].label, home);
  const rows = view.getChildren();
  assert.deepEqual(rows.map(row => row.provider?.id ?? row.command?.command), ['official', provider.id, 'easySwitch.addProvider']);
  assert.ok(![...info, ...rows].some(row => row.command?.command === 'easySwitch.refresh' || /手动停止|检查中断|检查并修复/.test(row.label)));
  const actions = manifest.contributes.menus['view/title'];
  assert.equal(actions.filter(a => a.command === 'easySwitch.refresh').length, 1);
  assert.ok(!actions.some(a => a.command === 'easySwitch.addProvider'));
}));

test('switch discovers a new interruption and offers recovery before any switch write', () => host({ pendingDuringPreflight: true, cancelConfirmation: true }, async ({ commands, events }) => {
  await commands.get('easySwitch.switchProvider')({ provider });
  assert.ok(events.some(e => e.inspect?.provider));
  assert.ok(events.includes('confirm'));
  assert.ok(events.some(e => e.detail?.includes('恢复会校验备份')));
  assert.ok(!events.some(e => e.mutation));
}));

test('switch confirms repair when needed and does not silently switch after repair', () => host({ repairPlan, acceptRepair: true }, async ({ commands, events }) => {
  await commands.get('easySwitch.switchProvider')({ provider });
  assert.deepEqual(events.filter(e => e.mutation).map(e => e.mutation.action), ['repair']);
  assert.ok(events.indexOf('confirm') < events.findIndex(e => e.mutation));
  assert.ok(events.includes('reload'));
}));

async function host(options, check) {
  const values = new Map(), secrets = new Map(), commands = new Map(), events = [], messages = [], inputs = [];
  const state = { get: key => values.get(key), update: async (key, value) => { values.set(key, structuredClone(value)); } };
  const secretStorage = { get: async key => secrets.get(key), store: async (key, value) => { secrets.set(key, value); }, delete: async key => { secrets.delete(key); } };
  const store = await ProviderStore.open(state, secretStorage, home);
  await store.save({ ...provider, ...(options.nativeFast === undefined ? {} : { nativeFast: options.nativeFast }) }, 'test-key');
  await store.journalKey();
  let repaired = false;
  let view, phase = options.pending ? 'pending' : 'ready', activated = 0, inspections = 0;
  const snapshot = () => ({ settingsPlan: options.settingsPlan, type: 'result', protocolVersion: 1, home, sqliteHome: options.removeSqliteConfig && inspections > 1 ? options.envSqlite ?? null : '/data/sqlite', activeProviderId: options.configuredFast ? provider.id : 'official', nativeFastEnabled: options.configuredFast, officialModel: options.officialModel === undefined ? 'official-model' : options.officialModel, configFingerprint: phase === 'pending' ? null : 'fingerprint', sessionCount: phase === 'pending' ? null : 2, operations: phase === 'pending' ? pending : [], repairPlan: repaired ? undefined : options.repairPlan });
  const codex = { extensionKind: 2, extensionPath: '/extensions/openai.chatgpt', packageJSON: { version: Object.hasOwn(options, 'version') ? options.version : '26.1021.22027' }, activate: async () => { activated++; } };
  class Disposable { dispose() {} }
  const vscode = {
    TreeItem: class { constructor(label, collapsibleState) { this.label = label; this.collapsibleState = collapsibleState; } }, TreeItemCollapsibleState: { None: 0, Collapsed: 1 },
    ThemeIcon: class { constructor(id) { this.id = id; } }, ThemeColor: class {},
    EventEmitter: class extends Disposable { event = () => new Disposable(); fire() {} },
    StatusBarAlignment: { Left: 1 }, ProgressLocation: { Notification: 15 }, ExtensionKind: { Workspace: 2 },
    env: { remoteName: 'ssh-remote' },
    extensions: { getExtension: () => codex },
    workspace: { openTextDocument: async value => value, workspaceFolders: [{ uri: { fsPath: '/project' } }], getConfiguration: () => ({ get: () => undefined }) },
    commands: {
      registerCommand: (name, callback) => { commands.set(name, callback); return new Disposable(); },
      executeCommand: async (name, ...args) => { if (name === 'setContext') events.push({ context: args }); if (name === 'chatgpt.openSidebar') events.push('openCodex'); if (name === 'workbench.action.reloadWindow') { events.push('reload'); if (options.reloadFails) throw Error('reload unavailable'); } }
    },
    window: {
      createStatusBarItem: () => ({ show() {}, dispose() {} }),
      showTextDocument: async document => { events.push({ document }); },
      registerTreeDataProvider: (_, provider) => { view = provider; return new Disposable(); },
      registerWebviewViewProvider: (_, provider) => { view = provider; return new Disposable(); },
      showWarningMessage: (message, options) => { messages.push(message); events.push({ warning: message }); if (options?.detail) events.push({ detail: options.detail }); return options?.modal ? Promise.resolve(undefined) : new Promise(() => {}); },
      showErrorMessage: async (message, ...actions) => { messages.push(message); events.push({ errorActions: actions }); },
      showInformationMessage: async message => { messages.push(message); },
      showQuickPick: async items => items.find(item => item.provider?.id === provider.id) ?? items.find(item => typeof item.enabled === 'boolean' && item.enabled === options.fastChoice),
      showInputBox: async input => { inputs.push(input); events.push('modelInput'); return options.editInputs ? options.editInputs.shift() : options.modelInput; },
      withProgress: async (_, callback) => callback({ report(value) { events.push({ progress: value.message }); } })
    }
  };
  const saved = { load: Module._load, access: fs.access, run: helper.runHelper, discover: environment.discoverTarget, platform: Object.getOwnPropertyDescriptor(process, 'platform') };
  Module._load = function(name, ...args) { return name === 'vscode' ? vscode : saved.load.call(this, name, ...args); };
  fs.access = async () => {};
  environment.discoverTarget = async () => ({ home, ...(options.envSqlite ? { sqliteHome: options.envSqlite } : {}) });
  const manual = require('../out/manualStop'), savedConfirm = manual.confirmManualStop;
  const fast = require('../out/fast'), savedFast = fast.prepareFast;
  const form = require('../out/providerForm'), savedForm = form.editProviderForm;
  form.editProviderForm = async (existing, hasKey, save, fetchModels) => {
    events.push({ form: existing, hasKey });
    if (options.editForm) return options.editForm(existing, save, fetchModels);
    if (options.fastChoice === undefined) return false;
    const [name, baseUrl, model, key] = options.editInputs;
    await save({ name, baseUrl, model, key, nativeFast: options.fastChoice });
    return true;
  };
  fast.prepareFast = async () => { events.push('fastPreflight'); if (options.fastUnavailable) return; return { installed: !!options.installedFast, apply: async () => { events.push('fastPatch'); return async () => { events.push('undoPatch'); }; } }; };
  manual.confirmManualStop = async (title, detail, action) => { events.push('confirm'); events.push({ detail, action }); return title.startsWith('修复聊天') ? !!options.acceptRepair : !options.cancelConfirmation; };
  helper.runHelper = async (_, request, onProgress) => {
    if (request.action === 'inspect') { inspections++; if (options.pendingDuringPreflight && inspections > 1) phase = 'pending'; events.push({ inspect: structuredClone(request) }); if (options.inspectFails || (options.failAfterFirstInspection && inspections > 1)) throw Error('会话扫描存在异常：synthetic.jsonl：会话元数据重复且无法确认继承关系'); return snapshot(); }
    events.push({ mutation: structuredClone(request) });
    if (options.progressEvent && onProgress) onProgress(options.progressEvent);
    if (options.mutationFails) { phase = 'pending'; throw Error('模拟部分提交'); }
    phase = 'ready';
    if (request.action === 'repair') repaired = true;
    return { type: 'result', protocolVersion: 1, committed: true, activeProviderId: provider.id, nativeFastEnabled: request.provider?.nativeFast === true, repairPlan: repaired ? undefined : options.repairPlan };
  };
  Object.defineProperty(process, 'platform', { value: 'linux' });
  try {
    delete require.cache[require.resolve('../out/extension')];
    const { activate } = require('../out/extension');
    const context = { extension: { extensionKind: 2 }, extensionPath: '/extension', globalStorageUri: { fsPath: '/plugin-storage' }, globalState: state, secrets: secretStorage, subscriptions: [] };
    await activate(context);
    await check({ options, commands, events, messages, inputs, view, workspace: vscode.workspace, get activated() { return activated; } });
  } finally {
    form.editProviderForm = savedForm; fast.prepareFast = savedFast; manual.confirmManualStop = savedConfirm; Module._load = saved.load; fs.access = saved.access; helper.runHelper = saved.run; environment.discoverTarget = saved.discover;
    Object.defineProperty(process, 'platform', saved.platform);
    delete require.cache[require.resolve('../out/extension')];
  }
}

test('Fast installation follows confirmation and its flag reaches the transactional helper', () => host({ nativeFast: true }, async ({ commands, events, view }) => {
  assert.ok(view.getChildren().find(row => row.provider?.id === provider.id).description.includes('Fast 待启用'));
  await commands.get('easySwitch.switchProvider')({ provider });
  assert.ok(events.indexOf('fastPreflight') < events.indexOf('confirm'));
  assert.ok(events.indexOf('confirm') < events.indexOf('fastPatch'));
  const mutation = events.find(e => e.mutation);
  assert.equal(mutation.mutation.provider.nativeFast, true);
  assert.ok(events.indexOf('fastPatch') < events.indexOf(mutation));
  assert.ok(view.getChildren().find(row => row.provider?.id === provider.id).description.includes('Fast 已启用'));
}));

test('Fast status checks installed UI modules, not just an old catalog pointer', () =>
  host({ nativeFast: true, configuredFast: true }, async ({ commands, view, options }) => {
    const status = () => view.getChildren().find(row => row.provider?.id === provider.id).description;
    assert.match(status(), /Fast 待启用/);
    options.installedFast = true;
    await commands.get('easySwitch.refresh')();
    assert.match(status(), /Fast 已启用/);
  }));

test('an unsuccessful provider switch rolls back new UI changes but a failed reload keeps them', async () => {
  for (const mutationFails of [true, false]) await host({ nativeFast: true, mutationFails, reloadFails: true }, async ({ commands, events }) => {
    await commands.get('easySwitch.switchProvider')({ provider });
    assert.ok(events.includes('fastPatch'));
    assert.equal(events.includes('undoPatch'), mutationFails);
    assert.equal(events.includes('reload'), !mutationFails);
  });
});

test('cancelling Fast confirmation never patches Codex or switches provider', () => host({ nativeFast: true, cancelConfirmation: true }, async ({ commands, events }) => {
  await commands.get('easySwitch.switchProvider')({ provider });
  assert.ok(events.includes('fastPreflight'));
  assert.ok(!events.includes('fastPatch'));
  assert.ok(!events.some(e => e.mutation));
}));

test('unknown Fast layout offers a one-time standard switch without changing the saved preference', () =>
  host({ nativeFast: true, fastUnavailable: true }, async ({ commands, events, view }) => {
    await commands.get('easySwitch.switchProvider')({ provider });
    assert.ok(events.some(e => e.detail?.includes('本次不启用 Fast') && e.action.includes('普通模式')));
    assert.equal(events.find(e => e.inspect?.provider).inspect.provider.nativeFast, false);
    assert.equal(events.find(e => e.mutation).mutation.provider.nativeFast, false);
    assert.deepEqual(events.find(e => e.mutation).mutation.provider.visibleModels, [provider.model]);
    assert.ok(!events.includes('fastPatch'));
    assert.ok(events.includes('reload'));
    const row = view.getChildren().find(r => r.provider?.id === provider.id);
    assert.equal(row.provider.nativeFast, true);
    assert.match(row.description, /Fast 待启用/);
  }));

test('declining the standard switch and restoring an unknown layout leave files alone', () =>
  host({ nativeFast: true, fastUnavailable: true, cancelConfirmation: true }, async ({ commands, events, messages }) => {
    await commands.get('easySwitch.switchProvider')({ provider });
    await commands.get('easySwitch.restoreFast')();
    assert.ok(messages.some(m => m.includes('没有可恢复')));
    assert.equal(events.filter(e => e === 'confirm').length, 1);
    assert.ok(!events.some(e => e.mutation || e === 'reload' || e === 'fastPatch'));
  }));

test('editing a provider saves Fast without applying it until switching', () => host({ editInputs: ['服务商 A', provider.baseUrl, provider.model, ''], fastChoice: true }, async ({ commands, view, events }) => {
  await commands.get('easySwitch.editProvider')({ provider });
  assert.equal(view.getChildren().find(row => row.provider?.id === provider.id).provider.nativeFast, true);
  assert.ok(!events.includes('fastPatch'));
  assert.ok(!events.some(e => e.mutation));
}));

test('model selection uses the right key and reaches preflight and switch only after saving', async () => {
  const models = require('../out/providerModels');
  const fetch = models.fetchProviderModels;
  const calls = [];
  models.fetchProviderModels = async (url, key) => { calls.push([url.href, key]); return { available: ['model-b'], capabilities: { 'model-b': { levels: ['medium'] } } }; };
  try {
    await host({ async editForm(existing, save, lookup) {
      await assert.rejects(lookup('https://elsewhere.test/v1', ''), /重新输入密钥/);
      await assert.rejects(lookup('http://elsewhere.test/v1', 'fresh'), /已取消/);
      await lookup('https://elsewhere.test/v1', 'fresh');
      const { available: [model], capabilities } = await lookup(existing.baseUrl, '');
      await save({ ...existing, model, key: '', nativeFast: false,
        catalog: { available: ['model-a', 'model-b', 'model-c'], capabilities, excluded: ['model-c'], updatedAt: 123 } });
      return true;
    } }, async ({ commands, events, view }) => {
      await commands.get('easySwitch.editProvider')({ provider });
      assert.deepEqual(calls, [['https://elsewhere.test/v1', 'fresh'], [provider.baseUrl, 'test-key']]);
      assert.equal(view.getChildren().find(row => row.provider?.id === provider.id).provider.model, 'model-b');
      assert.ok(!events.some(e => e.mutation));
      await commands.get('easySwitch.switchProvider')({ provider });
      assert.equal(events.find(e => e.inspect?.provider).inspect.provider.model, 'model-b');
      assert.equal(events.find(e => e.mutation).mutation.provider.model, 'model-b');
      for (const request of [events.find(e => e.inspect?.provider).inspect, events.find(e => e.mutation).mutation]) {
        assert.deepEqual(request.provider.visibleModels, ['model-b', 'model-a']);
        assert.deepEqual(request.provider.capabilities, { 'model-b': { levels: ['medium'] } });
        assert.equal(request.provider.catalog, undefined);
      }
    });
  } finally { models.fetchProviderModels = fetch; }
});

test('cancelling the Fast picker retains the existing provider', () => host({ nativeFast: false, editInputs: ['Unsaved change', provider.baseUrl, provider.model, ''] }, async ({ commands, view }) => {
  await commands.get('easySwitch.editProvider')({ provider });
  const saved = view.getChildren().find(row => row.provider?.id === provider.id).provider;
  assert.equal(saved.name, provider.name);
  assert.equal(saved.nativeFast, false);
}));

test('target validation precedes manual confirmation and displays inspected directory without inventing env override', () => host({}, async ({ commands, events, view }) => {
  assert.ok(view.getInformation().some(row => String(row.tooltip).includes('/data/sqlite')));
  await commands.get('easySwitch.switchProvider')({ provider });
  const targetIndex = events.findIndex(e => e.inspect?.provider);
  const stopIndex = events.indexOf('confirm');
  assert.ok(targetIndex >= 0 && targetIndex < stopIndex);
  assert.equal(events[targetIndex].inspect.apiKey, 'test-key');
  const mutation = events.find(e => e.mutation)?.mutation;
  assert.equal(mutation.expectedConfigFingerprint, 'fingerprint');
  assert.equal(mutation.officialModel, 'official-model');
  assert.ok(!events.includes('modelInput'));
  assert.equal(mutation.sqliteHome, undefined);
  assert.deepEqual(mutation.projectDirs, ['/project']);
  assert.equal(events.filter(e => typeof e === 'string').at(-1), 'reload');
}));

test('switch displays measured subtask percentage in the progress notification', () => host({ progressEvent: { stage: '修复会话', detail: '处理文件', completed: 7, total: 10 } }, async ({ commands, events }) => {
  await commands.get('easySwitch.switchProvider')({ provider });
  assert.ok(events.some(e => e.progress?.includes('70%（7/10）')));
}));

test('cleanup command dispatches only cleanup without switching or reloading', () => host({}, async ({ commands, events }) => {
  await commands.get('easySwitch.cleanupFiles')();
  assert.deepEqual(events.filter(e => e.mutation).map(e => e.mutation.action), ['cleanup']);
  assert.ok(!events.includes('reload'));
}));

test('startup scan error keeps providers, target, actions and full diagnostics visible', () => host({ inspectFails: true }, async ({ options, commands, events, view, inputs }) => {
  const rows = [...view.getInformation(), ...view.getChildren()];
  assert.ok(rows.some(row => row.provider?.id === provider.id));
  assert.ok(rows.some(row => row.provider?.id === 'official'));
  assert.ok(rows.some(row => row.label === home));
  for (const command of ['showError', 'addProvider']) {
    assert.ok(rows.some(row => row.command?.command === `easySwitch.${command}`), command);
  }
  assert.ok(!rows.some(row => row.description === '当前配置'));
  assert.ok(events.some(e => e.context?.[0] === 'easySwitch.busy' && e.context[1] === false));
  await commands.get('easySwitch.showError')();
  assert.match(events.find(e => e.document).document.content, /元数据重复/);
  await commands.get('easySwitch.editProvider')({ provider });
  assert.equal(events.find(e => e.form).form.name, provider.name);
  options.modelInput = 'known-official-model';
  await commands.get('easySwitch.switchProvider')({ provider });
  await commands.get('easySwitch.removeProvider')({ provider });
  await commands.get('easySwitch.reload')();
  assert.ok(!events.some(e => e.mutation)); assert.ok(!events.includes('reload'));
  options.inspectFails = false; await commands.get('easySwitch.refresh')();
  assert.ok(!view.getInformation().some(row => row.command?.command === 'easySwitch.showError'));
  assert.ok(view.getChildren().some(row => row.description === '当前配置'));
}));

test('failed refresh clears stale active status but keeps current server providers; unresolved target clears them', () => host({ failAfterFirstInspection: true }, async ({ commands, view }) => {
  await commands.get('easySwitch.refresh')();
  assert.ok(view.getChildren().some(row => row.provider?.id === provider.id));
  assert.ok(!view.getChildren().some(row => row.description === '当前配置'));
  environment.discoverTarget = async () => { throw Error('target unavailable'); };
  await commands.get('easySwitch.refresh')();
  assert.ok(!view.getChildren().some(row => row.provider));
  assert.ok(view.getInformation().some(row => row.command?.command === 'easySwitch.showError'));
  assert.ok(commands.has('easySwitch.refresh'));
}));

test('repair preview can be cancelled without stopping or mutating histories', () => host({ repairPlan }, async ({ commands, events, view }) => {
  assert.ok(view.getInformation().some(row => row.command?.command === 'easySwitch.repairHistories'));
  await commands.get('easySwitch.switchProvider')({ provider });
  assert.ok(events.some(e => e.detail?.includes('这不是无损修复')));
  assert.ok(events.includes('confirm'));
  assert.ok(!events.some(e => e.mutation || e.inspect?.apiKey));
}));

test('recovery requires the manual-stop confirmation and can be cancelled', () => host({ pending: true, cancelConfirmation: true }, async ({ commands, events }) => {
  await commands.get('easySwitch.recover')();
  assert.ok(events.includes('confirm'));
  assert.ok(!events.some(e => e.mutation));
}));

test('confirmed recovery runs without process management and reloads', () => host({ pending: true }, async ({ commands, events }) => {
  await commands.get('easySwitch.recover')();
  const mutation = events.findIndex(e => e.mutation?.action === 'recover');
  assert.ok(mutation > events.indexOf('confirm'));
  assert.equal(events.filter(e => typeof e === 'string').at(-1), 'reload');
}));

test('confirmed repair binds the preview, sends no provider secret and reloads before switching', () => host({ repairPlan, acceptRepair: true }, async ({ commands, events }) => {
  await commands.get('easySwitch.repairHistories')();
  const mutations = events.filter(e => e.mutation).map(e => e.mutation);
  assert.equal(mutations.length, 1);
  assert.equal(mutations[0].action, 'repair');
  assert.equal(mutations[0].repairFingerprint, repairPlan.fingerprint);
  assert.equal(mutations[0].expectedConfigFingerprint, 'fingerprint');
  assert.equal(mutations[0].apiKey, undefined);
  assert.equal(mutations[0].provider, undefined);
  assert.ok(mutations[0].journalKey);
  assert.ok(events.indexOf('confirm') < events.findIndex(e => e.mutation));
  assert.equal(events.filter(e => typeof e === 'string').at(-1), 'reload');
}));

test('repair failure blocks reload until the interrupted operation is recovered', () => host({ repairPlan, acceptRepair: true, mutationFails: true }, async ({ commands, events }) => {
  await commands.get('easySwitch.repairHistories')();
  await commands.get('easySwitch.reload')();
  assert.ok(events.some(e => e.mutation?.action === 'repair'));
  assert.ok(!events.includes('reload'));
}));

test('unknown official model can be cancelled before preflight or manual confirmation', () => host({ officialModel: null }, async ({ commands, events, inputs }) => {
  await commands.get('easySwitch.switchProvider')({ provider });
  assert.equal(inputs.length, 1);
  assert.equal(inputs[0].prompt, '切回官方时使用的模型 ID（在 Codex 模型选择器查看）');
  assert.ok(!events.includes('confirm'));
  assert.ok(!events.some(e => e.inspect?.provider || e.mutation));
}));

test('official model confirmation persists across cancelled confirmation and refresh, without a second prompt', () => host({ officialModel: null, modelInput: 'official-model-id', cancelConfirmation: true }, async ({ commands, events, inputs }) => {
  await commands.get('easySwitch.switchProvider')({ provider });
  await commands.get('easySwitch.refresh')();
  await commands.get('easySwitch.switchProvider')({ provider });
  assert.equal(inputs.length, 1);
  assert.equal(events.filter(e => e === 'confirm').length, 2);
  assert.ok(!events.some(e => e.mutation));
  assert.ok(events.filter(e => e.inspect?.provider).every(e => e.inspect.officialModel === 'official-model-id'));
}));

test('official row edits fallback model without overriding the server configured model', () => host({ modelInput: 'fallback-model' }, async ({ commands, events, inputs }) => {
  await commands.get('easySwitch.editProvider')({ provider: { id: 'official' } });
  await commands.get('easySwitch.switchProvider')({ provider });
  assert.equal(inputs.length, 1);
  assert.equal(events.find(e => e.mutation).mutation.officialModel, 'official-model');
}));
test('official model input is validated before confirmation and included in preflight and mutation', () => host({ officialModel: null, modelInput: '  official-model-id  ' }, async ({ commands, events, inputs }) => {
  await commands.get('easySwitch.switchProvider')({ provider });
  const validation = inputs[0].validateInput;
  assert.ok(validation(''));
  assert.ok(validation('   '));
  assert.ok(validation('a'.repeat(201)));
  assert.ok(validation('model\n'));
  assert.ok(validation('model\u0085'));
  assert.equal(validation('a'.repeat(200)), undefined);
  assert.equal(events.find(e => e.inspect?.provider).inspect.officialModel, 'official-model-id');
  assert.equal(events.find(e => e.mutation).mutation.officialModel, 'official-model-id');
  assert.ok(events.indexOf('modelInput') < events.indexOf('confirm'));
}));
test('invalid official model returned by input cannot reach manual confirmation', () => host({ officialModel: null, modelInput: 'bad\nmodel' }, async ({ commands, events, messages }) => {
  await commands.get('easySwitch.switchProvider')({ provider });
  assert.ok(messages.some(message => message.includes('控制字符')));
  assert.ok(!events.includes('confirm'));
  assert.ok(!events.some(e => e.mutation));
}));
test('removing sqlite_home from config does not leave a stale effective directory in later requests', () => host({ removeSqliteConfig: true }, async ({ commands, events }) => {
  await commands.get('easySwitch.switchProvider')({ provider });
  assert.ok(events.filter(e => e.inspect).every(e => e.inspect.sqliteHome === undefined));
  assert.equal(events.find(e => e.mutation).mutation.sqliteHome, undefined);
}));
test('real environment sqlite directory remains separate from an overriding config directory', () => host({ removeSqliteConfig: true, envSqlite: '/environment-db' }, async ({ commands, events }) => {
  await commands.get('easySwitch.switchProvider')({ provider });
  assert.ok(events.filter(e => e.inspect).every(e => e.inspect.sqliteHome === '/environment-db'));
  assert.equal(events.find(e => e.mutation).mutation.sqliteHome, '/environment-db');
}));
test('workspace folders added after refresh are checked in preflight and mutation requests', () => host({}, async ({ commands, events, workspace }) => {
  workspace.workspaceFolders.push({ uri: { fsPath: '/new-project' } });
  await commands.get('easySwitch.switchProvider')({ provider });
  assert.deepEqual(events.find(e => e.inspect?.provider).inspect.projectDirs, ['/project', '/new-project']);
  assert.deepEqual(events.find(e => e.mutation).mutation.projectDirs, ['/project', '/new-project']);
}));
test('partial commit refreshes recovery state and blocks automatic and manual reload', () => host({ mutationFails: true }, async ({ commands, events, messages, view }) => {
  await commands.get('easySwitch.switchProvider')({ provider });
  assert.equal(events.filter(e => e.inspect).length, 3);
  assert.ok(view.getInformation().some(row => String(row.label).includes('待恢复')));
  assert.ok(!events.includes('reload'));
  assert.deepEqual(events.find(e => e.errorActions)?.errorActions, []);
  await commands.get('easySwitch.reload')();
  await commands.get('easySwitch.openCodex')();
  assert.ok(messages.some(message => message.includes('请先刷新并恢复中断操作')));
  assert.ok(!events.includes('reload'));
  assert.ok(!events.includes('openCodex'));
}));
test('switch with interrupted operation enters recovery without switching or activating Codex', () => host({ pending: true, cancelConfirmation: true }, async ({ commands, events, activated, view }) => {
  assert.equal(activated, 0);
  assert.ok(view.getInformation().some(row => String(row.label).includes('待恢复')));
  await commands.get('easySwitch.switchProvider')({ provider });
  assert.ok(events.includes('confirm'));
  assert.ok(!events.some(e => e.mutation));
}));
for (const version of ['26.1021.22027', '26.1007.21434', '26.1002.51308', '26.51021.22027']) {
  test(`validated Codex ${version} completes preflight, confirmation, mutation and reload`, () => host({ version }, async ({ commands, events, messages }) => {
    await commands.get('easySwitch.switchProvider')({ provider });
    const stop = events.indexOf('confirm'), mutation = events.findIndex(e => e.mutation), reload = events.indexOf('reload');
    assert.ok(stop >= 0 && mutation > stop && reload > mutation, JSON.stringify({ events, messages }));
    assert.equal(events.filter(e => e.mutation).length, 1);
  }));
}
for (const version of ['99.0.0', null, 123]) {
test(`unvalidated official version ${version} warns without waiting for dismissal`, () => host({ version }, async ({ commands, events, messages }) => {
  await commands.get('easySwitch.switchProvider')({ provider });
  assert.ok(messages.some(message => message.includes('尚未通过兼容测试')));
  assert.ok(events.some(e => e.warning?.includes('尚未通过兼容测试')));
  const stop = events.indexOf('confirm'), mutation = events.findIndex(e => e.mutation), reload = events.indexOf('reload');
  assert.ok(stop >= 0 && mutation > stop && reload > mutation);
  assert.equal(events.filter(e => e.mutation).length, 1);
}));
}

test('unknown version still respects cancellation before initializing or switching', () => host({ version: '99.0.0', settingsPlan, cancelConfirmation: true }, async ({ commands, events }) => {
  await commands.get('easySwitch.switchProvider')({ provider });
  assert.ok(events.includes('confirm'));
  assert.ok(!events.some(e => e.mutation));
  assert.ok(!events.includes('reload'));
}));

for (const action of ['recover', 'repairHistories']) {
  test(`unknown version allows ${action} after warning and confirmation`, () => host({ version: '99.0.0', ...(action === 'recover' ? { pending: true } : { repairPlan, acceptRepair: true }) }, async ({ commands, events }) => {
    await commands.get(`easySwitch.${action}`)();
    assert.ok(events.some(e => e.warning?.includes('尚未通过兼容测试')));
    assert.deepEqual(events.filter(e => e.mutation).map(e => e.mutation.action), [action === 'recover' ? 'recover' : 'repair']);
    assert.ok(events.includes('reload'));
  }));
}

test('custom CLI still blocks switching regardless of version warning', () => host({ version: '99.0.0' }, async ({ commands, events, workspace, messages }) => {
  workspace.getConfiguration = () => ({ get: key => key === 'cliExecutable' ? '/custom/codex' : undefined });
  await commands.get('easySwitch.switchProvider')({ provider });
  assert.ok(messages.some(message => message.includes('自定义 CLI')));
  assert.ok(!events.includes('confirm'));
  assert.ok(!events.some(e => e.mutation));
}));
test('reload failure reports committed configuration and does not run another mutation', () => host({ reloadFails: true }, async ({ commands, events, messages }) => {
  await commands.get('easySwitch.switchProvider')({ provider });
  assert.ok(messages.some(message => message.includes('操作已完成，但窗口未能重载')));
  assert.equal(events.filter(e => e.mutation).length, 1);
}));

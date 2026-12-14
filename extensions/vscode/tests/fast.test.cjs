const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { fastAccess, patchFastSource, fastFiles, prepareFast } = require('../out/fast');
const config = { model_provider: 'easy_switch_vscode', model_catalog_json: '/plugin/fast-models.json', model_providers: { easy_switch_vscode: { requires_openai_auth: false } } };

test('Fast is scoped to the opted-in local provider and does not override other authentication', () => {
  for (const auth of [null, undefined, 'apiKey', 'apikey', 'chatgpt']) assert.equal(fastAccess('local', auth, config, false), true);
  for (const auth of ['personalAccessToken', 'amazonBedrock', 'copilot']) assert.equal(fastAccess('local', auth, config, true), false);
  assert.equal(fastAccess('remote', 'apiKey', config, false), false);
  assert.equal(fastAccess('remote', 'chatgpt', config, true), true);
  assert.equal(fastAccess('local', null, { ...config, profile: 'override' }, true), false);
  assert.equal(fastAccess('local', null, { ...config, model_catalog_json: undefined }, true), false);
  assert.equal(fastAccess('local', null, { ...config, model_providers: {} }, true), false);
  assert.equal(fastAccess('local', 'chatgpt', { model_provider: 'openai' }, true), true);
  assert.equal(fastAccess('local', 'apiKey', { model_provider: 'other' }, false), false);
});

test('queued explicit and default service tiers use current provider config, preserving Copilot exclusion', async () => {
  const fixture = 'function queue(e,{runtime:t}){return{async readServiceTier(){return run(async()=>{if(e.getHostId()===`local`&&await t.isUsingCopilotInference())return!1;let n=await e.getAccount();return n.account?.type===`chatgpt`||n.account?.type===`amazonBedrock`})},async writeServiceTier(){}}};async function explicit(e,u){let{account:t}=await e.getAccount();return t?.type===`chatgpt`||t?.type===`amazonBedrock`?u.serviceTier:null}';
  const context = vm.createContext({ run: fn => fn() });
  vm.runInContext(patchFastSource(fastFiles[2], fixture), context);
  let current = config;
  const manager = { getHostId: () => 'local', getAccount: async () => ({ account: { type: 'apiKey' } }), sendRequest: async () => ({ config: current }) };
  assert.equal(await context.explicit(manager, { serviceTier: 'priority' }), 'priority');
  assert.equal(await context.explicit(manager, { serviceTier: 'default' }), 'default');
  assert.equal(await context.queue(manager, { runtime: { isUsingCopilotInference: async () => false } }).readServiceTier(), true);
  assert.equal(await context.queue(manager, { runtime: { isUsingCopilotInference: async () => true } }).readServiceTier(), false);
  current = { ...config, model_catalog_json: undefined };
  assert.equal(await context.explicit(manager, { serviceTier: 'priority' }), null);
});

test('changed gate structures fail before writes', () => {
  assert.throws(() => patchFastSource(fastFiles[0], 'changed'), /不匹配/);
});

test('missing, incomplete and unaudited async bundles never write or leak ENOENT', async t => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'easy-switch-fast-'));
  t.after(() => fs.rm(home, { recursive: true, force: true }));
  const assets = path.join(home, 'webview', 'assets');
  const chunks = path.join(assets, 'async');
  assert.equal(await prepareFast(home), undefined);
  await fs.mkdir(chunks, { recursive: true });
  for (const id of ['271542', '980474', '815307']) {
    await fs.writeFile(path.join(chunks, id + '.0123456789.js'), 'unknown build');
    for (const restore of [false, true]) assert.equal(await prepareFast(home, restore), undefined);
  }
  assert.deepEqual(await fs.readdir(assets), ['async']);
});

test('Rspack menu and direct requests follow local Fast config, retaining service requirements', async () => {
  const menu = 'function menu(p,f,s){let h=f?.authMethod==="chatgpt"||f?.authMethod==="personalAccessToken"||f?.authMethod==="amazonBedrock",m=f?.authMethod??null;return h}';
  const request = 'function load(n){var a=n("mGK9"),i=n("B81s");return async function(e,t){let n=await a.s(e,t);if("chatgpt"!==n&&"personalAccessToken"!==n&&"amazonBedrock"!==n)return null;return i.Wr(e,t)}}';
  const ui = vm.createContext({});
  vm.runInContext(patchFastSource('271542', menu), ui);
  const api = vm.createContext({});
  vm.runInContext(patchFastSource('980474', request), api);
  for (const [host, auth, data, enabled] of [
    ['local', 'apiKey', config, true], ['local', 'apiKey', { ...config, model_catalog_json: null }, false],
    ['local', 'copilot', config, false], ['remote', 'apiKey', config, false], ['remote', 'chatgpt', {}, true],
    ['local', 'chatgpt', { model_provider: 'openai' }, true]
  ]) {
    const modules = {
      mGK9: { s: async () => auth },
      B81s: { PG: () => ({ data: { config: data } }), Wr: async () => 'requirements' },
      Dgwo: { V: () => ({ sendRequest: async method => {
        assert.equal(host, 'local');
        assert.equal(method, 'config/read');
        return { config: data };
      } }) }
    };
    assert.equal(ui.menu(host, { authMethod: auth }, modules.B81s), enabled);
    assert.equal(await api.load(id => modules[id])({}, host), enabled ? 'requirements' : null);
  }
});

test('Rspack queued defaults and explicit tiers preserve Copilot and execution host restrictions', async () => {
  const source = 'async function defaults(e,t){if("local"===e.getHostId()&&await t.isUsingCopilotInference())return!1;let r=await e.getAccount();return r.account?.type==="chatgpt"||r.account?.type==="amazonBedrock"} async function explicit(e,n,p,u){let{account:t}=await e.getAccount();return t?.type==="chatgpt"||t?.type==="amazonBedrock"?u.serviceTier:null}';
  const api = vm.createContext({});
  vm.runInContext(patchFastSource('815307', source), api);
  let fastAllowed = true;
  const manager = {
    getHostId: () => 'local', getAccount: async () => ({ account: { type: 'apiKey' } }),
    sendRequest: async method => method === 'config/read' ? { config } : { requirements: { featureRequirements: { fast_mode: fastAllowed } } }
  };
  for (const copilot of [false, true]) {
    const runtime = { isUsingCopilotInference: async () => copilot };
    assert.equal(await api.defaults(manager, runtime), !copilot);
    assert.equal(await api.explicit(manager, runtime, 'local', { serviceTier: 'priority' }), copilot ? null : 'priority');
    assert.equal(await api.explicit(manager, runtime, 'remote', { serviceTier: 'priority' }), null);
  }
  fastAllowed = false;
  const runtime = { isUsingCopilotInference: async () => false };
  assert.equal(await api.explicit(manager, runtime, 'local', { serviceTier: 'priority' }), null);
  assert.equal(await api.explicit(manager, runtime, 'local', { serviceTier: 'default' }), 'default');
});

test('Fast still rejects changed file contents without writing', async t => {
  t.mock.method(fs, 'lstat', async () => ({ isDirectory: () => true, isFile: () => true, isSymbolicLink: () => false }));
  t.mock.method(fs, 'readdir', async () => ['271542.46c9792ef3.js', '980474.390cdfed4b.js', '815307.db5de8e204.js']);
  t.mock.method(fs, 'readFile', async () => 'changed module contents');
  const write = t.mock.method(fs, 'writeFile', async () => {});
  const rename = t.mock.method(fs, 'rename', async () => {});
  for (const restore of [false, true]) await assert.rejects(prepareFast('/synthetic/codex', restore), /文件已被其他工具修改/);
  assert.equal(write.mock.callCount(), 0);
  assert.equal(rename.mock.callCount(), 0);
});

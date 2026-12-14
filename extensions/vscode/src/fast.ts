import { createHash } from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';

// Legacy modules (26.1021.22027) and Rspack chunk IDs (26.51209.41427).
export const fastFiles = [
  'use-service-tier-availability-e114aaca7bc0.js',
  'read-service-tier-for-request-dbd681591676.js',
  'src-622b307a9baf.js',
] as const;
const chunks = ['271542', '980474', '815307'] as const;

export function fastAccess(host: string, auth: string | null | undefined, config: any, original: boolean): boolean {
  if (host !== 'local') return original;
  if (!config) return false;
  if (config.model_provider !== 'easy_switch_vscode') return original;
  return (auth == null || ['apiKey', 'apikey', 'chatgpt', 'chatgptAuthTokens'].includes(auth))
    && config.profile == null
    && config.model_providers?.easy_switch_vscode?.requires_openai_auth === false
    && typeof config.model_catalog_json === 'string'
    && config.model_catalog_json.endsWith('/fast-models.json');
}

const allow = `async function esvAllow(manager,auth,original){
  if(manager.getHostId()!=="local")return original;
  const {config}=await manager.sendRequest("config/read",{includeLayers:false,cwd:null},{priority:"critical"});
  return fastAccess(manager.getHostId(),auth,config,original);
}`;

const edits: Record<string, [string, string][]> = {
  [fastFiles[0]]: [
    ['import{c as l,i as u}', 'import{b as esvConfigQuery,c as l,i as u}'],
    ['l=c?.authMethod===`chatgpt`||c?.authMethod===`personalAccessToken`||c?.authMethod===`amazonBedrock`,',
      'l=fastAccess(a,c?.authMethod,i(esvConfigQuery,a).data?.config,c?.authMethod===`chatgpt`||c?.authMethod===`personalAccessToken`||c?.authMethod===`amazonBedrock`),'],
  ],
  [fastFiles[1]]: [
    ['if(n!==`chatgpt`&&n!==`personalAccessToken`&&n!==`amazonBedrock`)return null;',
      'if(!await esvAllow(s(e,t),n,n===`chatgpt`||n===`personalAccessToken`||n===`amazonBedrock`))return null;'],
  ],
  [fastFiles[2]]: [
    ['return n.account?.type===`chatgpt`||n.account?.type===`amazonBedrock`})},async writeServiceTier(',
      'return await esvAllow(e,n.account?.type,n.account?.type===`chatgpt`||n.account?.type===`amazonBedrock`)})},async writeServiceTier('],
    ['return t?.type===`chatgpt`||t?.type===`amazonBedrock`?u.serviceTier:null',
      'return await esvAllow(e,t?.type,t?.type===`chatgpt`||t?.type===`amazonBedrock`)?u.serviceTier:null'],
  ],
  [chunks[0]]: [
    // PG is the config query hook in B81s. Call it unconditionally, like the other hooks.
    ['h=f?.authMethod==="chatgpt"||f?.authMethod==="personalAccessToken"||f?.authMethod==="amazonBedrock",',
      'h=fastAccess(p,f?.authMethod,(0,s.PG)(null,{hostId:p,cwdMode:"preserve-null"}).data?.config,f?.authMethod==="chatgpt"||f?.authMethod==="personalAccessToken"||f?.authMethod==="amazonBedrock"),'],
  ],
  [chunks[1]]: [
    ['a=n("mGK9"),i=n("B81s")', 'a=n("mGK9"),i=n("B81s"),esvHost=n("Dgwo")'],
    ['if("chatgpt"!==n&&"personalAccessToken"!==n&&"amazonBedrock"!==n)return null;',
      'if(!fastAccess(t,n,t==="local"?(await (0,esvHost.V)(e,t).sendRequest("config/read",{includeLayers:false,cwd:null},{priority:"critical"})).config:null,n==="chatgpt"||n==="personalAccessToken"||n==="amazonBedrock"))return null;'],
  ],
  [chunks[2]]: [
    ['return r.account?.type==="chatgpt"||r.account?.type==="amazonBedrock"',
      'return await esvAllow(e,r.account?.type,r.account?.type==="chatgpt"||r.account?.type==="amazonBedrock")'],
    ['return t?.type==="chatgpt"||t?.type==="amazonBedrock"?u.serviceTier:null',
      `const original=t?.type==="chatgpt"||t?.type==="amazonBedrock"?u.serviceTier:null;
       if(p!=="local"||e.getHostId()!=="local")return original;
       const {config}=await e.sendRequest("config/read",{includeLayers:false,cwd:null},{priority:"critical"});
       if(config.model_provider!=="easy_switch_vscode")return original;
       if(!fastAccess(p,t?.type,config,false)||await n.isUsingCopilotInference())return null;
       if(u.serviceTier==="priority"){
         const {requirements}=await e.sendRequest("configRequirements/read",void 0,{priority:"critical"});
         if(requirements?.featureRequirements?.fast_mode===false)return null;
       }
       return u.serviceTier`],
  ],
};

export function patchFastSource(name: string, source: string): string {
  const replacements = edits[name];
  if (!replacements) throw new Error('未知 Fast 模块。');
  for (const [before, after] of replacements) {
    if (source.split(before).length !== 2) throw new Error(`Codex Fast 结构不匹配：${name}。未覆盖文件。`);
    source = source.replace(before, after);
  }
  const needsManager = name === fastFiles[1] || name === fastFiles[2] || name === chunks[2];
  return `${source}\n/* Easy Switch: scoped Fast support */\n${fastAccess.toString()}\n${needsManager ? allow : ''}\n`;
}

const hashes: Record<string, string[]> = {
  [fastFiles[0]]: ['9b7a547140be9fe30a7cfdb4ee01cab04ef20a1c242c9725cceff1629f4e0631'],
  [fastFiles[1]]: ['280cec40c1af0fe6123b4034cf2e21a8877d1110a93a43eb74e8e1f8bb428c9e'],
  [fastFiles[2]]: ['e4a82a9ee669473490d25c1f2b6f7b60abc4a1b193acb1f9c0a92e074dc81eb5'],
  [chunks[0]]: ['99f85da8342b00cf34a178de15e2aa060a0b2dda52608ad05ac5177748a41ba2'],
  [chunks[1]]: ['08f40a7a614cc4c81491721c1d15abc8d69f4d2314a56cfc912f87f3ab1209fa',
    '8c36d650283f167706d70ca28ba99cbfa440d5b391843a616b8dce514eee1d9f'],
  [chunks[2]]: ['1ad6893751dd42104b814389088f26e39c16e4bc602e25315b73236de3561122'],
};
const hash = (text: string) => createHash('sha256').update(text).digest('hex');
const stat = (file: string) => fs.lstat(file).catch(error => {
  if (error.code === 'ENOENT') return undefined;
  throw error;
});

// Missing or unrecognized layouts can still use a normal provider switch.
interface FastPlan {
  installed: boolean;
  apply(): Promise<() => Promise<void>>;
}

export async function prepareFast(extensionPath: string, restore = false): Promise<FastPlan | undefined> {
  const directory = path.join(extensionPath, 'webview', 'assets');
  const backup = path.join(directory, '.easy-switch-fast');
  for (const folder of [extensionPath, path.join(extensionPath, 'webview'), directory, backup]) {
    const info = await stat(folder);
    if (!info && folder !== backup) return;
    if (info && !info.isDirectory()) throw new Error('Codex Fast 目录不是普通目录，未修改。');
  }
  const asyncDir = path.join(directory, 'async');
  const asyncInfo = await stat(asyncDir);
  if (asyncInfo && !asyncInfo.isDirectory()) throw new Error('Codex Fast 目录不是普通目录，未修改。');
  const names = asyncInfo ? await fs.readdir(asyncDir) : [];
  const changes: { file: string; original: string; current: string; next: string }[] = [];
  for (const id of asyncInfo ? chunks : fastFiles) {
    const matches = asyncInfo ? names.filter(n => n.startsWith(id + '.') && n.endsWith('.js')) : [id];
    if (matches.length !== 1) return;
    const name = matches[0]!;
    const file = path.join(asyncInfo ? asyncDir : directory, name);
    const info = await stat(file);
    if (!info) return;
    if (!info.isFile()) throw new Error('Codex Fast 模块不是普通文件，未修改。');
    const current = await fs.readFile(file, 'utf8');
    const trusted = hashes[id]!;
    let original = current;
    let next: string;
    if (!trusted.includes(hash(current))) {
      const saved = path.join(backup, name);
      const savedInfo = await stat(saved);
      if (!savedInfo) {
        if (current.includes('/* Easy Switch: scoped Fast support */')) throw new Error('找不到 Fast 原件备份，请重新安装官方 Codex 扩展。');
        return;
      }
      if (!savedInfo.isFile()) throw new Error('Codex Fast 备份不是普通文件，未修改。');
      original = await fs.readFile(saved, 'utf8');
      if (!trusted.includes(hash(original)) || current !== patchFastSource(id, original)) throw new Error('Codex 文件已被其他工具修改，请重新安装官方扩展后再启用 Fast。');
      next = restore ? original : current;
    } else {
      next = restore ? original : patchFastSource(id, original);
    }
    changes.push({ file, original, current, next });
  }
  if (restore && changes.every(c => c.current === c.original)) return;
  const pending = changes.filter(c => c.current !== c.next);
  return {
    installed: changes.every(c => c.current !== c.original),
    async apply() {
      // Verify all recovery copies before replacing the first module.
      await fs.mkdir(backup, { recursive: true });
      for (const change of pending) {
        const saved = path.join(backup, path.basename(change.file));
        await fs.writeFile(saved, change.original, { flag: 'wx' }).catch(async error => {
          if (error.code !== 'EEXIST' || await fs.readFile(saved, 'utf8') !== change.original) throw error;
        });
      }
      const written: typeof pending = [];
      const rollback = async () => {
        for (const change of written.reverse()) await replaceModule(change.file, change.next, change.current);
      };
      try {
        for (const change of pending) {
          await replaceModule(change.file, change.current, change.next);
          written.push(change);
        }
      } catch (error) {
        await rollback();
        throw error;
      }
      return rollback;
    }
  };
}

async function replaceModule(file: string, expected: string, replacement: string): Promise<void> {
  if (await fs.readFile(file, 'utf8') !== expected) throw new Error('检查后 Codex 文件发生变化，已停止 Fast 更新。请重试。');
  const temp = file + '.easy-switch.tmp';
  await fs.writeFile(temp, replacement, { flag: 'wx' });
  await fs.rename(temp, file).catch(async error => {
    await fs.unlink(temp);
    throw error;
  });
}

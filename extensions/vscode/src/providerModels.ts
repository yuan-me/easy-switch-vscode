import * as http from 'node:http';
import * as https from 'node:https';
import { execFile } from 'node:child_process';
import type { ModelDiscovery } from './storage';

export async function fetchModelPayload(baseUrl: URL, key: string): Promise<Buffer> {
  const endpoint = new URL(baseUrl);
  endpoint.pathname = endpoint.pathname.replace(/\/+$/, '') + '/models';
  const signal = AbortSignal.timeout(15_000);
  const get = endpoint.protocol === 'https:' ? https.get : http.get;
  let body: Buffer;
  let status: number | undefined;
  try {
    const response = await new Promise<http.IncomingMessage>((resolve, reject) => {
      get(endpoint, { headers: { Authorization: `Bearer ${key}`, Accept: 'application/json' }, signal }, resolve).once('error', reject);
    });
    status = response.statusCode;
    if (status !== 200) response.destroy();
    const chunks: Buffer[] = [];
    let size = 0;
    if (status === 200) {
      for await (const chunk of response) {
        size += chunk.length;
        if (size > 4 * 1024 * 1024) throw new RangeError();
        chunks.push(chunk);
      }
    }
    body = Buffer.concat(chunks);
  } catch (error) {
    if (signal.aborted) throw new Error('获取模型列表超时，请重试。');
    if (error instanceof RangeError) throw new Error('模型列表过大，请手动填写模型 ID。');
    throw new Error('无法获取模型列表，请检查服务器网络和 API 地址。');
  }
  if (status !== 200) throw new Error(`获取模型列表失败（HTTP ${status}）。请检查 API 地址、密钥和服务商权限。`);
  return body;
}

// Keep the HTTP credentials in the extension. The offline parser only sees the response body.
export async function fetchProviderModels(baseUrl: URL, key: string, binary: string): Promise<ModelDiscovery> {
  const body = await fetchModelPayload(baseUrl, key);
  const output = await new Promise<string>((resolve, reject) => {
    const child = execFile(binary, ['--parse-models'], { maxBuffer: 8 * 1024 * 1024 }, (error, stdout) => {
      if (error && !stdout) reject(new Error('无法运行模型解析工具，请检查插件安装。'));
      else resolve(stdout);
    });
    child.stdin!.on('error', () => reject(new Error('无法将模型列表传给解析工具。')));
    child.stdin!.end(body);
  });
  const result = JSON.parse(output);
  if (result.type === 'error') throw new Error(result.message);
  return result;
}

import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const game = 'https://www.87wly.com';

export class DebugSession {
  constructor(socket) {
    this.socket = socket;
    this.sequence = 0;
    this.pending = new Map();
    this.scripts = new Map();
    socket.addEventListener('message', ({ data }) => {
      const message = JSON.parse(data);
      if (message.method === 'Debugger.scriptParsed') {
        this.scripts.set(message.params.url, message.params.scriptId);
      }
      const reply = this.pending.get(message.id);
      if (!reply) return;
      this.pending.delete(message.id);
      clearTimeout(reply.timer);
      if (message.error) reply.reject(new Error(message.error.message));
      else reply.resolve(message.result);
    });
    socket.addEventListener('close', () => {
      for (const { timer, reject } of this.pending.values()) {
        clearTimeout(timer);
        reject(new Error('浏览器调试连接已关闭'));
      }
      this.pending.clear();
    });
  }

  static async connect(url) {
    if (new URL(url).hostname !== '127.0.0.1') {
      throw new Error('浏览器调试地址必须是本机回环地址');
    }
    const socket = new WebSocket(url);
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        socket.close();
        reject(new Error('连接 浏览器调试端口超时'));
      }, 5000);
      socket.addEventListener('open', () => {
        clearTimeout(timer);
        resolve();
      }, { once: true });
      socket.addEventListener('error', () => {
        clearTimeout(timer);
        reject(new Error('无法连接 浏览器调试端口'));
      }, { once: true });
    });
    return new DebugSession(socket);
  }

  send(method, params = {}, timeout = 5000) {
    const id = ++this.sequence;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`${method} 超时`));
      }, timeout);
      this.pending.set(id, { resolve, reject, timer });
      try {
        this.socket.send(JSON.stringify({ id, method, params }));
      } catch (error) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(error);
      }
    });
  }
}

async function debugPort(profile) {
  try {
    const contents = await readFile(join(profile, 'DevToolsActivePort'), 'utf8');
    const port = Number(contents.split(/\r?\n/)[0]);
    if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
    const response = await fetch(`http://127.0.0.1:${port}/json/version`, {
      signal: AbortSignal.timeout(1000),
    });
    if (!response.ok) return null;
    const version = await response.json();
    const browserPath = new URL(version.webSocketDebuggerUrl).pathname;
    return browserPath === contents.split(/\r?\n/)[1] ? port : null;
  } catch {
    return null;
  }
}

const supportedBrowsers = [
  { name: 'Chrome', path: ['Google', 'Chrome', 'Application', 'chrome.exe'] },
  { name: 'Edge', path: ['Microsoft', 'Edge', 'Application', 'msedge.exe'] },
];

function installedBrowsers() {
  const { LOCALAPPDATA, ProgramFiles, ProgramW6432, 'ProgramFiles(x86)': programFilesX86 } = process.env;
  if (!LOCALAPPDATA) throw new Error('找不到 Windows 的 LOCALAPPDATA 目录');
  const roots = [...new Set([ProgramFiles, programFilesX86, ProgramW6432, LOCALAPPDATA].filter(Boolean))];
  return supportedBrowsers.flatMap(({ name, path }) => {
    const executable = roots.map(root => join(root, ...path)).find(existsSync);
    return executable ? [{ name, executable, profile: join(LOCALAPPDATA, 'WlyDispatch', name) }] : [];
  });
}

export async function findGameTarget() {
  let running = false;
  for (const { profile } of installedBrowsers()) {
    const port = await debugPort(profile);
    if (!port) continue;
    running = true;
    const targets = (await listBrowserTabs(port)).filter(isGamePage);
    if (targets.length > 1) throw new Error('请在专用浏览器中只保留要操作的游戏标签页');
    if (targets.length === 1) return targets[0];
  }
  throw new Error(running ? '请在专用浏览器中登录并进入游戏' : '请先打开专用浏览器并登录游戏');
}

export async function listBrowserTabs(port) {
  const response = await fetch(`http://127.0.0.1:${port}/json/list`, {
    signal: AbortSignal.timeout(3000),
  });
  if (!response.ok) throw new Error('无法读取专用浏览器的标签页');
  return response.json();
}

export async function openGameBrowser(startUrl = game) {
  const [selected] = installedBrowsers();
  if (!selected) throw new Error('找不到 Google Chrome 或 Microsoft Edge，请安装其中一个后重试。');
  const { name, executable, profile } = selected;
  await mkdir(profile, { recursive: true });
  const runningPort = await debugPort(profile);
  if (runningPort) return runningPort;

  const browser = spawn(executable, [
    `--user-data-dir=${profile}`,
    '--remote-debugging-address=127.0.0.1',
    '--remote-debugging-port=0',
    '--no-first-run',
    '--no-default-browser-check',
    '--new-window',
    startUrl,
  ], { detached: true, stdio: 'ignore' });
  await new Promise((resolve, reject) => {
    browser.once('spawn', resolve);
    browser.once('error', reject);
  });
  browser.unref();
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    const port = await debugPort(profile);
    if (port) return port;
    await delay(300);
  }
  throw new Error(`${name} 调试端口未启动。请关闭专用 ${name} 窗口后重试。`);
}

// Keep the original names for existing local diagnostics.
export { openGameBrowser as openChrome, listBrowserTabs as listChromeTabs };

export function isGamePage(target) {
  const url = URL.parse(target.url);
  return target.type === 'page' && url?.origin === game &&
    (/^\/private-h5\/[^/]+\/index\.html$/.test(url.pathname) || /^\/g\/\d+\/?$/.test(url.pathname));
}

function gameScript(urlText) {
  const url = URL.parse(urlText);
  if (url?.origin !== game || url.search || url.hash) return null;
  const match = url.pathname.match(/^\/private-h5\/[^/]+\/(assets\/(?:main|resources)\/index\.[\da-f]+\.js|(?:src\/)?(?:settings|startup-bootstrap|h5sdk|main)\.[\da-f]+\.js)$/i);
  return match?.[1];
}

async function readClient(target) {
  const session = await DebugSession.connect(target.webSocketDebuggerUrl);
  try {
    await session.send('Debugger.enable');
    for (let attempt = 0; attempt < 10; attempt++) {
      const scripts = [...session.scripts].flatMap(([url, id]) => {
        const path = gameScript(url);
        return path ? [{ path, id }] : [];
      });
      if (scripts.some(script => script.path.startsWith('assets/main/'))) {
        const sources = [];
        for (const { path, id } of scripts) {
          const { scriptSource } = await session.send('Debugger.getScriptSource', { scriptId: id });
          if (scriptSource) sources.push({ name: path.replaceAll('/', '-'), scriptSource });
        }
        return sources;
      }
      await delay(400);
    }
    return [];
  } finally {
    session.socket.close();
  }
}

async function capture() {
  const port = await openGameBrowser();
  console.log('请在专用浏览器窗口登录要操作的账号并进入游戏。');
  console.log('窗口保持开启即可。诊断会在游戏加载后自动读取客户端脚本。');
  for (;;) {
    const targets = await listBrowserTabs(port);
    const target = targets.find(isGamePage);
    if (target) {
      const sources = await readClient(target);
      if (sources.some(source => source.name.startsWith('assets-main-'))) {
        const tempRoot = fileURLToPath(new URL('../../../temp/wly-dispatch/', import.meta.url));
        await mkdir(tempRoot, { recursive: true });
        const stamp = new Date().toISOString().replace(/[:.]/g, '-');
        const captureDirectory = await mkdtemp(join(tempRoot, `capture-${stamp}-`));
        for (const { name, scriptSource } of sources) {
          await writeFile(join(captureDirectory, name), scriptSource, 'utf8');
        }
        console.log(`已读取 ${sources.length} 个客户端脚本到 ${captureDirectory}。请保持游戏窗口开启。`);
        return;
      }
    }
    await delay(1000);
  }
}

if (import.meta.main) {
  capture().catch(error => {
    console.error(`诊断中止：${error.message}`);
    process.exitCode = 1;
  });
}

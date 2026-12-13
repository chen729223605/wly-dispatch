import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { DebugSession, isGamePage, listBrowserTabs, openGameBrowser } from './capture-client.mjs';

const origin = 'https://www.87wly.com';
const selectionUrl = `${origin}/#/servers`;

export async function chooseServer() {
  const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
  const prompt = () => process.stdout.write('请输入区号（回车选 111 区，输入 Q 退出）> ');
  try {
    prompt();
    for await (const line of input) {
      const value = line.trim();
      if (value.toLowerCase() === 'q') return null;
      if (!value) return 111;
      const match = value.match(/^([1-9]\d{0,4})\s*区?$/);
      if (match) return Number(match[1]);
      console.log('请输入数字区号，例如 111。');
      prompt();
    }
    return null;
  } finally {
    input.close();
  }
}

export async function inspectPage(serverId, select) {
  if (location.origin !== 'https://www.87wly.com') return null;
  const realm = location.pathname.match(/^\/g\/(\d+)\/?$/);
  const client = location.pathname.match(/^\/private-h5\/(mobile|pc)\/index\.html$/)?.[1];
  if (realm || client) {
    let ready = false;
    try {
      const account = window.__require('Account').default.get();
      const connection = window.__require('Connection').default.get();
      const ui = window.__require('UIManager').UIManager.instance;
      const { MAIN_CITY_VIEW, MENU_VIEW } = window.__require('ViewEnum').ViewModule;
      ready = Number(account.role?.level) > 0 && connection.readyState === WebSocket.OPEN &&
        ui.getView(MAIN_CITY_VIEW)?.node.activeInHierarchy && ui.getView(MENU_VIEW)?.node.activeInHierarchy;
    } catch {
      // The game modules can be unavailable while the client is loading.
    }
    if (realm) return { realm: Number(realm[1]), ready, timeOrigin: performance.timeOrigin };
    if (!ready || select) return null;

    // Use the same public realm lookup as the official short-address script.
    const content = new URLSearchParams(location.search).get('content');
    if (!content) return null;
    const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(content)));
    const hash = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
    const endpoint = `/api/game/h5/resume-context?client=${client}&contentHash=${hash}`;
    try {
      const response = await fetch(endpoint, {
        cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(5000),
      });
      const body = await response.json();
      if (response.ok && body.ok === true && body.data?.client === client && Number.isInteger(body.data.serverId)) {
        return { realm: body.data.serverId, ready, timeOrigin: performance.timeOrigin };
      }
    } catch {
      // The page can still finish switching to its short address.
    }
    return null;
  }
  if (location.pathname !== '/' || location.hash !== '#/servers') return null;

  if (select) {
    if (!window.WlyLoginDialog) return null;
    const links = [...document.querySelectorAll('a[data-formal-h5-attached="1"]')];
    for (const anchor of links) {
      const url = new URL(anchor.href);
      // The HTTPS selection page also renders HTTP links to the same host.
      if (url.origin === 'http://www.87wly.com') url.protocol = 'https:';
      if (url.origin !== location.origin || url.pathname !== '/server/enter' ||
          url.searchParams.get('serverid') !== String(serverId) || !anchor.getClientRects().length) continue;
      if (anchor.href !== url.href) anchor.href = url.href;
      anchor.dataset.wlyDailyEntry = '1';
      anchor.click();
      return { clicked: true };
    }
    return null;
  }

  const link = document.querySelector('a[data-wly-daily-entry="1"]');
  const host = link?.closest('.player-realm-card') ?? link;
  const notice = link?.nextElementSibling;
  const error = host?.querySelector('.wly-entry-error') ??
    (notice?.classList.contains('wly-maintenance-result') ? notice : null);
  return {
    error: error?.textContent.trim(),
    login: Boolean(document.querySelector('.wly-login-dialog[open]')),
    entering: link?.getAttribute('aria-busy') === 'true',
  };
}

async function inspect(session, serverId, select = false) {
  try {
    const response = await session.send('Runtime.evaluate', {
      expression: `(${inspectPage})(${serverId}, ${select})`, awaitPromise: true, returnByValue: true,
    }, 8000);
    if (response.exceptionDetails) throw new Error('无法读取官网选区状态');
    return response.result.value;
  } catch (error) {
    if (/Execution context was destroyed|Cannot find context with specified id|Inspected target navigated/i.test(error.message)) return null;
    throw error;
  }
}

async function getEntryTab() {
  const port = await openGameBrowser(selectionUrl);
  const tabs = await listBrowserTabs(port);
  const games = tabs.filter(isGamePage);
  if (games.length > 1) throw new Error('请在专用浏览器中只保留一个游戏标签页');
  const selection = tabs.find(tab => tab.type === 'page' && tab.url === selectionUrl);
  if (games.length || selection) return games[0] ?? selection;
  const response = await fetch(`http://127.0.0.1:${port}/json/new?${encodeURIComponent(selectionUrl)}`, {
    method: 'PUT', signal: AbortSignal.timeout(3000),
  });
  if (!response.ok) throw new Error('无法打开官网选区页');
  return response.json();
}

export async function activateEntryTarget(session, onPhase = () => {}) {
  try {
    await session.send('Page.bringToFront');
    return true;
  } catch (error) {
    onPhase('connecting', `无法将专用浏览器切到前台：${error.message}。继续连接游戏。`);
    return false;
  }
}

export async function enterServer(serverId, { onPhase = () => {}, signal } = {}) {
  signal?.throwIfAborted();
  if (!Number.isInteger(serverId) || serverId < 1 || serverId > 99999) throw new Error('区号无效');
  const target = await getEntryTab();
  const session = await DebugSession.connect(target.webSocketDebuggerUrl);
  try {
    await session.send('Emulation.setFocusEmulationEnabled', { enabled: true });
    await activateEntryTarget(session, onPhase);
    const current = await inspect(session, serverId);
    if (current?.realm === serverId && current.ready) return { target, timeOrigin: current.timeOrigin };

    const navigation = await session.send('Page.navigate', { url: selectionUrl });
    if (navigation.errorText) throw new Error('无法打开官网选区页');
    const selectionDeadline = Date.now() + 25000;
    for (;;) {
      signal?.throwIfAborted();
      if ((await inspect(session, serverId, true))?.clicked) break;
      if (Date.now() >= selectionDeadline) throw new Error(`官网选区页未找到 ${serverId} 区的 H5 入口`);
      await delay(400);
    }

    let deadline = Date.now() + 90000;
    let awaitingLogin = false;
    while (Date.now() < deadline) {
      signal?.throwIfAborted();
      const state = await inspect(session, serverId);
      if (state?.realm !== undefined && state.realm !== serverId) {
        throw new Error(`实际进入了 ${state.realm} 区，请重新选择 ${serverId} 区`);
      }
      if (state?.ready) return { target, timeOrigin: state.timeOrigin };
      if (state?.error) throw new Error(state.error);
      if (state?.login && !awaitingLogin) {
        awaitingLogin = true;
        deadline = Date.now() + 300000;
        onPhase('login', '请在专用浏览器的官网弹窗完成登录，登录后会自动继续。');
        await session.send('Page.bringToFront');
      } else if (awaitingLogin && state && !state.login) {
        if (state.entering === false) throw new Error('官网登录已取消');
        awaitingLogin = false;
        deadline = Date.now() + 90000;
      }
      await delay(700);
    }
    throw new Error(awaitingLogin ? '等待官网登录超时' : `等待 ${serverId} 区游戏加载超时`);
  } finally {
    session.socket.close();
  }
}

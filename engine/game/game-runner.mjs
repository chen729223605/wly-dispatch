import { enterServer } from './server-entry.mjs';
import { openTaskContext } from '../core/task-kit.mjs';

const cityViewTimeout = 25000;

async function showMainCity(serverId, timeOrigin, viewTimeout) {
  const realm = location.pathname.match(/^\/g\/(\d+)\/?$/)?.[1];
  const h5 = /^\/private-h5\/(mobile|pc)\/index\.html$/.test(location.pathname);
  if (location.origin !== 'https://www.87wly.com' || performance.timeOrigin !== timeOrigin ||
      (realm !== String(serverId) && !h5)) {
    throw new Error(`当前游戏页面已离开 ${serverId} 区`);
  }
  const requireModule = window.__require;
  if (typeof requireModule !== 'function') throw new Error('请先进入游戏主城');
  const account = requireModule('Account').default.get();
  const connection = requireModule('Connection').default.get();
  if (!account.role || !/^\d+$/.test(String(account.serverId)) || Number(account.serverId) <= 0 ||
      connection.readyState !== WebSocket.OPEN) {
    throw new Error('请先登录区服并确认游戏连接在线');
  }

  const ui = requireModule('UIManager').UIManager.instance;
  const { ViewModule: views, ViewShowType } = requireModule('ViewEnum');
  const { MenuStateEnum, StateEnum } = requireModule('GameEnum');
  const visible = kind => {
    const view = ui.getView(kind);
    return view?.node.activeInHierarchy ? view : undefined;
  };
  const idle = () => ui._state === StateEnum.NORMAL && ui._loadingInfoAry.length === 0;
  const onlyViews = (...currentViews) => ui._curUIAry.every(node => currentViews.includes(node));
  const cityReady = () => {
    const city = visible(views.MAIN_CITY_VIEW);
    const menu = visible(views.MENU_VIEW);
    return idle() && city && menu?._state === MenuStateEnum.MAIN_CITY &&
      menu._btnFightNode?.activeInHierarchy && onlyViews(city.node, menu.node);
  };

  async function waitFor(check, label) {
    const deadline = performance.now() + viewTimeout;
    while (performance.now() < deadline) {
      if (connection.readyState !== WebSocket.OPEN) throw new Error('恢复主城时游戏连接已断开');
      if (check()) return;
      await new Promise(resolve => setTimeout(resolve, 80));
    }
    throw new Error(`${label}加载超时`);
  }

  await waitFor(idle, '当前界面');
  if (cityReady()) return;
  ui.show(views.MAIN_CITY_VIEW, ViewShowType.REPLACE_ALL);
  await waitFor(() => {
    const city = visible(views.MAIN_CITY_VIEW);
    return idle() && city && onlyViews(city.node);
  }, '主城');
  ui.show(views.MENU_VIEW, null, null, MenuStateEnum.MAIN_CITY);
  await waitFor(cityReady, '主城菜单');
}

export async function connectGame(serverId, onPhase, signal) {
  const { target, timeOrigin } = await enterServer(serverId, { onPhase, signal });
  const context = await openTaskContext(target, { serverId, timeOrigin });
  return Object.assign(context, {
    prepare: () => context.evaluate(showMainCity, [serverId, timeOrigin, cityViewTimeout], 3 * cityViewTimeout + 10000),
  });
}

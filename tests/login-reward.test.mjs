import assert from 'node:assert/strict';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { task } from '../engine/tasks/login-reward.mjs';

async function simulateLoginReward({ activityDelay = 0, dayValue = 0, tierCost = 1000, preferredRate = 3, gold = 2000 } = {}) {
  let now = 0;
  let claimed = false;
  let opened = false;
  let claims = 0;
  let reply;
  const visible = () => now >= activityDelay && dayValue >= 0 && !claimed;
  const activity = {
    checkShowLoginReward: visible,
    getActivityDayInfo: () => now >= activityDelay ? { value: dayValue } : null,
    getActivityDetailData: () => visible() ? { reward: { 10: [] } } : {},
  };
  const conn = { readyState: 1, on: (_type, listener) => { reply = listener; }, off: () => { reply = undefined; } };
  const button = { get activeInHierarchy() { return visible(); } };
  const menu = { getChildByName: name => name === 'btnLogin' ? button : menu };
  const tier = { rate: 3, vipLv: 0, vipCost: tierCost };
  const view = {
    node: { get activeInHierarchy() { return opened; } },
    _limitDataArr: [tier],
    _rewardNode1: { name: 'reward1', activeInHierarchy: true, getChildByName: () => button },
    getLimitData: () => tier,
    _onClickBtnGet() { claims++; claimed = true; reply({ rate: tier.rate }); },
  };
  const ui = {
    getView: kind => ({ city: { node: { activeInHierarchy: true } }, menu: { node: menu }, login: view })[kind],
    show(kind) { assert.equal(kind, 'login'); opened = true; },
  };
  const modules = {
    Account: { default: { get: () => ({ serverId: 1001, role: { activity, gold, vipLevel: 15 } }) } },
    Connection: { default: { get: () => conn } },
    UIManager: { UIManager: { instance: ui } },
    ViewEnum: { ViewModule: { MAIN_CITY_VIEW: 'city', MENU_VIEW: 'menu', LOGIN_REWARD_VIEW: 'login' } },
    TypeEnum: { ACTIVITY_TYPE: { LOGIN: 42 } },
    ProtocolBase: { Protocol: { S_2_C_ACTIVITY_DAILY_REWARD_DRAW: 1 } },
  };
  const result = await task.run({ evaluate: (fn, args) => runInNewContext(`(${fn})(...args)`, {
    args, window: { __require: key => modules[key] }, performance: { now: () => now },
    setTimeout: (callback, ms) => ms === 80 ? queueMicrotask(() => { now += ms; callback(); }) : setTimeout(callback, ms),
    clearTimeout, crypto, WebSocket: { OPEN: 1 },
    navigator: { locks: { request: (_key, _options, run) => run({}) } },
  }) }, { rate: preferredRate });
  return { result, claims, opened };
}

test('login reward waits briefly for delayed activity details before claiming the configured tier', async () => {
  const { result, claims } = await simulateLoginReward({ activityDelay: 1500 });
  assert.equal(result.status, 'completed');
  assert.equal(claims, 1);
  assert.equal(result.movements[0].amount, 1000);
});

test('login reward reports unavailable server status separately from pending activity data', async () => {
  const unavailable = await simulateLoginReward({ activityDelay: 500, dayValue: -1 });
  assert.equal(unavailable.result.status, 'skipped');
  assert.match(unavailable.result.message, /服务器显示当前登录礼不可领取/);
  assert.equal(unavailable.opened, false);
  const pending = await simulateLoginReward({ activityDelay: Infinity });
  assert.equal(pending.result.status, 'skipped');
  assert.match(pending.result.message, /未收到可领取的登录礼活动数据/);
  assert.equal(pending.opened, false);
});

test('login reward keeps the configured free tier and reports the price of an unaffordable paid tier', async () => {
  const free = await simulateLoginReward({ preferredRate: 'free' });
  assert.match(free.result.message, /没有可用的免费档/);
  assert.equal(free.claims, 0);
  const paid = await simulateLoginReward({ gold: 800 });
  assert.match(paid.result.message, /3 倍登录礼需要 1000 金币/);
  assert.equal(paid.claims, 0);
});

import assert from 'node:assert/strict';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { task } from '../engine/tasks/confidant-talk.mjs';

async function simulateTalk(initialCount, getPrice) {
  let count = initialCount;
  let talks = 0;
  const person = { id: 1, name: '测试知己', dearLv: 100 };
  const protocol = { C_2_S_CONFIDANT_INFO: 1, S_2_C_CONFIDANT_INFO: 2, S_2_C_CONFIDANT_PERSONAL_INFO: 3, S_2_C_CONFIDANT_TALK: 4 };
  const replies = new Map();
  const confidant = {
    get talkNum() { return count; }, confidantsMap: new Map([[1, person]]),
    getTalkPrice() { return getPrice(count); },
    getConfidantData() { return person; },
    getPersonalInfo() { replies.get(3)({ npcId: 1, level: 100 }); },
    sendConfidantTalk() { count++; talks++; replies.get(4)({ npcId: 1, op: 1 }); },
  };
  const view = { node: { activeInHierarchy: true }, _confidantHeadNode: {}, _onChooseConfidant() {},
    _infoPanel: { node: { activeInHierarchy: true }, _curData: person, _btnTalk: { node: { activeInHierarchy: true }, interactable: true } } };
  const role = { confidant, gold: 500 };
  const conn = { readyState: 1, on: (type, reply) => replies.set(type, reply), off: type => replies.delete(type),
    send: () => replies.get(2)({ talkNum: count }) };
  const modules = {
    Account: { default: { get: () => ({ serverId: 86, role }) } },
    Connection: { default: { get: () => conn } },
    UIManager: { UIManager: { instance: { getView: () => view } } },
    ViewEnum: { ViewModule: { CONFIDANT_VIEW: 'confidant' } },
    ProtocolBase: { Protocol: protocol },
    ConfidantEnum: { CONFIDANT_TALK_TYPE: { TALK: 1 }, CONFIDANT_PANEL_KEY: {}, CONFIDANT_SHOW_TYPE: {} },
    CommonConfig: { default: { CONFIDANT_TOTAL_TALKS: 10 } },
    StaticData: { default: { instance: { womanLevelJson: { getWomanMaxLv: () => 200 } } } },
  };
  const result = await task.run({ evaluate: (fn, args) => runInNewContext(`(${fn})(...args)`, {
    args, window: { __require: key => modules[key] }, performance, setTimeout, clearTimeout, crypto,
    WebSocket: { OPEN: 1 }, navigator: { locks: { request: (_key, _options, run) => run({}) } },
  }) }, { rounds: 3 });
  return { result, talks };
}

test('confidant skips at the game free limit even if the discounted price is zero', async () => {
  const { result, talks } = await simulateTalk(10, () => 0);
  assert.equal(talks, 0);
  assert.equal(result.status, 'skipped');
  assert.match(result.message, /免费谈话次数已用完/);
});

test('confidant stops when the remaining free talk is consumed', async () => {
  const { result, talks } = await simulateTalk(9, count => count < 10 ? 0 : 6);
  assert.equal(talks, 1);
  assert.equal(result.completed, 1);
  assert.match(result.details[0], /免费谈话次数已用完/);
  assert.equal(result.movements.length, 0);
});

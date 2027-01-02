import { resourceTotals } from './resource-names.mjs';
import catalog from './catalog.mjs';

const { taskCatalog, resourceNames } = catalog;
const byId = new Map(taskCatalog.map(task => [task.id, task]));
const $ = id => document.getElementById(id);
const localized = new Intl.NumberFormat('zh-CN');
const format = amount => localized.format(amount);
const signed = amount => amount > 0 ? `+${format(amount)}` : format(amount);
const api = window.__TAURI__;
const preview = !api && location.search === '?preview';
const phases = { idle: '尚未连接', connecting: '正在连接', login: '等待官网登录', running: '已连接', completed: '本轮结束', stopped: '已停止', failed: '执行中断' };
const labels = { waiting: '等待', running: '执行中', completed: '完成', skipped: '跳过', partial: '部分完成', failed: '异常', pending: '未运行' };
const storageKey = 'wly-daily-v1';
let config;
try { config = JSON.parse(localStorage.getItem(storageKey)); } catch { /* use defaults */ }
if (!config || config.version !== 1 || !config.realms || Array.isArray(config.realms) || typeof config.realms !== 'object') {
  config = { version: 1, server: 111, realms: {} };
}
let currentServer = Number.isInteger(config.server) && config.server > 0 && config.server <= 99999 ? config.server : 111;
const expanded = new Set();
const rows = new Map();
let busy = false;
let stopRequested = false;
let previewStop = false;
let planned = 0;
let received = 0;
let startedAt;
let activeTask;
let workerReadyAt;
let settings;
let runningContinuousLevy = false;
let runningManualDelegation = false;
const manualTaskNames = new Map([['manual-silver-delegation', '手动银币 100 连委派']]);
const taskName = id => byId.get(id)?.name ?? manualTaskNames.get(id) ?? id;
const roundResults = [];

function node(tag, text, className) {
  const element = document.createElement(tag);
  if (text !== undefined) element.textContent = text;
  if (className) element.className = className;
  return element;
}

function valid(value, rule) {
  if (rule.kind === 'boolean') return typeof value === 'boolean';
  if (rule.kind === 'choice') return rule.values.some(option => option.value === value);
  if (rule.kind === 'multi-choice') return Array.isArray(value) && new Set(value).size === value.length &&
    [...value].every(selected => rule.values.some(option => option.value === selected));
  if (value === null) return rule.unlimited;
  return Number.isSafeInteger(value) && value >= rule.min && value <= rule.max;
}

function save() {
  config.server = currentServer;
  config.realms[currentServer] = settings;
  try { localStorage.setItem(storageKey, JSON.stringify(config)); } catch { /* allow execution when storage is unavailable */ }
}

function load(saved = config.realms[currentServer]) {
  settings = Object.fromEntries(taskCatalog.map(({ id, options = {}, defaultChecked = false }) => [id, {
    checked: typeof saved?.[id]?.checked === 'boolean' ? saved[id].checked : defaultChecked,
    options: Object.fromEntries(Object.entries(options).map(([key, rule]) => {
      const previous = saved?.[id]?.options;
      const value = id === 'stable' && key === 'mode' && previous?.mode === undefined && previous?.until300 === true
        ? 'until300' : previous?.[key];
      return [key, valid(value, rule) ? value : rule.default];
    })),
  }]));
}

function selection() {
  return taskCatalog.filter(task => settings[task.id].checked).map(({ id }) => ({ id, options: settings[id].options }));
}

function setPhase(phase, text) {
  $('connection').dataset.phase = phase;
  $('connection').textContent = phases[phase] ?? phases.idle;
  $('phase-message').textContent = text;
  $('phase-message').title = text;
}

function rowStatus(id, status, result) {
  if (!rows.has(id)) return;
  const element = rows.get(id).status;
  const count = Number.isSafeInteger(result?.requested) && result.requested > 0 && Number.isSafeInteger(result.completed)
    ? ` · ${result.completed}/${result.requested}` : '';
  element.textContent = (labels[status] ?? '') + count;
  element.hidden = !status;
  element.dataset.state = status ?? '';
}

function updateControls() {
  const count = selection().length;
  const dailyCount = count;
  $('selection-count').textContent = `已选 ${count} / ${taskCatalog.length} 项`;
  const delegationCount = $('manual-delegation-count');
  if (delegationCount) {
    if (document.activeElement !== delegationCount) delegationCount.value = config.silverDelegation?.[currentServer] ?? '';
    delegationCount.disabled = busy;
  }
  const delegationStart = $('manual-delegation-start');
  if (delegationStart) delegationStart.disabled = busy || (!api && !preview);
  $('start').disabled = busy || dailyCount === 0 || (!api && !preview);
  $('start').hidden = busy;
  $('stop').hidden = !busy;
  $('stop').disabled = stopRequested;
  $('stop').textContent = stopRequested ? '正在停止…' : byId.get(activeTask)?.stopsAfterRound
    ? '当前扫荡轮次结束后停止' : runningManualDelegation ? '当前 100 连批次结束后停止' : '当前任务结束后停止';
  $('server').disabled = busy;
  $('select-all').disabled = busy || dailyCount === taskCatalog.length;
  $('clear-all').disabled = busy || dailyCount === 0;
  $('restore-defaults').disabled = busy;
  for (const [id, row] of rows) {
    row.check.disabled = busy;
    row.check.checked = settings[id].checked;
    if (row.manual) {
      row.manual.disabled = busy || (!api && !preview);
      row.fields.querySelector('[data-levy-budget]').disabled = busy;
    }
    row.item.dataset.selected = String(row.check.checked);
    const values = settings[id].options;
    const fixed = {};
    for (const [optionId, rule] of Object.entries(byId.get(id).options ?? {})) {
      Object.assign(fixed, rule.values?.find(option => option.value === values[optionId])?.fixedOptions);
    }
    for (const field of row.fields.querySelectorAll('[data-option]')) {
      const input = field.querySelector('input,select');
      const optionId = field.dataset.option;
      const isFixed = Object.hasOwn(fixed, optionId);
      if (field.tagName === 'FIELDSET') {
        field.disabled = busy;
        field.querySelector('.option-required').hidden = !row.check.checked || values[optionId].length > 0;
      } else {
        input.disabled = busy || isFixed;
        if (isFixed) input.value = String(fixed[optionId]);
        else if (input.type === 'number' && input !== document.activeElement) input.value = values[optionId] ?? '';
      }
    }
  }
}

function multiChoiceInput(task, id, rule) {
  const field = node('fieldset', undefined, 'task-multichoice');
  field.dataset.option = id;
  field.append(node('legend', rule.label));
  const empty = node('p', '请至少选择一本技能书。', 'option-required');
  empty.hidden = true;
  field.append(empty);
  const list = node('div', undefined, 'task-multichoice-list');
  for (const { value, label } of rule.values) {
    const item = node('label');
    const input = node('input');
    input.type = 'checkbox';
    input.checked = settings[task.id].options[id].includes(value);
    input.addEventListener('change', () => {
      const selected = new Set(settings[task.id].options[id]);
      if (input.checked) selected.add(value);
      else selected.delete(value);
      const values = rule.values.filter(entry => selected.has(entry.value)).map(entry => entry.value);
      if (!valid(values, rule)) return;
      settings[task.id].options[id] = values;
      save();
      updateControls();
    });
    item.append(input, node('span', label));
    list.append(item);
  }
  field.append(list);
  return field;
}

function optionInput(task, id, rule) {
  if (rule.kind === 'multi-choice') return multiChoiceInput(task, id, rule);
  const field = node('label', undefined, 'task-field');
  field.append(node('span', rule.label));
  let input;
  if (rule.kind === 'choice') {
    field.classList.add('task-choice');
    input = node('select');
    for (const { value, label } of rule.values) {
      const option = node('option', label);
      option.value = String(value);
      input.append(option);
    }
  } else {
    input = node('input');
    if (rule.kind === 'boolean') input.type = 'checkbox';
    else {
      input.type = 'number';
      input.min = rule.min;
      input.max = rule.max;
      input.step = 1;
      input.required = !rule.unlimited;
      if (rule.unlimited) {
        input.placeholder = rule.placeholder ?? '用完免费次数';
        input.title = rule.emptyHint ?? '留空时用完免费次数';
      }
    }
  }
  function showValue(value) {
    if (rule.kind === 'boolean') input.checked = value;
    else input.value = value === null ? '' : String(value);
  }
  function getValue() {
    if (rule.kind === 'boolean') return input.checked;
    if (rule.kind === 'choice') return rule.values.find(option => String(option.value) === input.value)?.value;
    if (input.validity.badInput) return undefined;
    return input.value === '' && rule.unlimited ? null : input.valueAsNumber;
  }
  showValue(settings[task.id].options[id]);
  input.addEventListener('change', () => {
    const value = getValue();
    if (!valid(value, rule)) {
      showValue(settings[task.id].options[id]);
      if (!busy) setPhase('idle', `「${task.name}」的${rule.label}设置无效，已恢复原值。`);
      return;
    }
    settings[task.id].options[id] = value;
    save();
    updateControls();
  });
  field.dataset.option = id;
  field.append(input);
  return field;
}

function continuousLevyControls(task) {
  const section = node('section', undefined, 'manual-levy');
  section.setAttribute('aria-labelledby', 'fixed-levy-title');
  const rule = task.continuousBudget;
  const field = node('label', undefined, 'task-field');
  field.append(node('span', rule.label));
  const input = node('input');
  input.type = 'number';
  input.min = rule.min;
  input.max = rule.max;
  input.step = 1;
  input.required = true;
  input.value = config.continuousLevy?.[currentServer] ?? rule.default;
  input.dataset.levyBudget = '';
  input.addEventListener('change', () => {
    if (!valid(input.valueAsNumber, rule)) return;
    config.continuousLevy ??= {};
    config.continuousLevy[currentServer] = input.valueAsNumber;
    save();
  });
  field.append(input);
  const button = node('button', '开始定额强征', 'task-toggle');
  button.type = 'button';
  button.addEventListener('click', () => startContinuousLevy(task));
  const title = node('h3', '定额强征', 'manual-levy-title');
  title.id = 'fixed-levy-title';
  section.append(title, node('p', '此功能不随日常自动运行。手动点击开始后，助手会代你连续强征，下一次会超出预算时结束。', 'task-description'), field, button);
  return { section, button };
}

function startContinuousLevy(task) {
  if (busy) return;
  const budget = rows.get(task.id).fields.querySelector('[data-levy-budget]').valueAsNumber;
  if (!valid(budget, task.continuousBudget)) {
    setPhase('idle', `请输入 ${task.continuousBudget.min}–${task.continuousBudget.max} 金币的预算。`);
    return;
  }
  if (!commitServer()) return;
  config.continuousLevy ??= {};
  config.continuousLevy[currentServer] = budget;
  save();
  return launchRun([{ id: task.id, options: { budget } }], { type: 'continuous-levy' });
}

function renderTasks() {
  rows.clear();
  const fragment = document.createDocumentFragment();
  for (const task of taskCatalog) {
    const item = node('article', undefined, 'task-row');
    const top = node('div', undefined, 'task-top');
    const label = node('label', undefined, 'task-check');
    const check = node('input');
    check.type = 'checkbox';
    check.setAttribute('aria-label', task.name);
    const taskText = node('span', undefined, 'task-text');
    const status = node('span', undefined, 'task-status');
    status.hidden = true;
    taskText.append(node('span', task.name, 'task-title'), status);
    label.append(check, taskText);
    check.addEventListener('change', () => {
      settings[task.id].checked = check.checked;
      save();
      updateControls();
    });
    top.append(label);
    item.append(top);
    const fields = node('div', undefined, 'task-options');
    fields.id = `fields-${task.id}`;
    fields.hidden = !expanded.has(task.id);
    const rules = Object.entries(task.options ?? {});
    const manual = task.continuousBudget ? continuousLevyControls(task) : undefined;
    if (rules.length || task.description) {
      const toggle = node('button', undefined, 'task-expand');
      const caption = node('span', fields.hidden ? (rules.length ? '设置' : '说明') : '收起', 'task-toggle');
      toggle.append(caption);
      toggle.type = 'button';
      toggle.setAttribute('aria-controls', fields.id);
      toggle.setAttribute('aria-expanded', String(!fields.hidden));
      toggle.setAttribute('aria-label', `${task.name}的设置或说明`);
      toggle.addEventListener('click', () => {
        fields.hidden = !fields.hidden;
        toggle.setAttribute('aria-expanded', String(!fields.hidden));
        caption.textContent = fields.hidden ? (rules.length ? '设置' : '说明') : '收起';
        if (fields.hidden) expanded.delete(task.id);
        else expanded.add(task.id);
      });
      top.append(toggle);
      if (task.description) fields.append(node('p', task.description, 'task-description'));
      fields.append(...rules.map(([id, rule]) => optionInput(task, id, rule)));
      if (manual) fields.append(manual.section);
      item.append(fields);
    }
    fragment.append(item);
    rows.set(task.id, { item, status, check, fields, manual: manual?.button });
  }
  const manual = document.createElement('article');
  manual.className = 'task-row manual-delegation-row';
  const manualTop = node('div', undefined, 'task-top');
  const manualLabel = node('label', undefined, 'task-check');
  const manualCheck = node('input');
  manualCheck.type = 'checkbox';
  manualCheck.checked = true;
  manualCheck.disabled = true;
  manualCheck.setAttribute('aria-label', '手动银币 100 连委派（固定启用，需单独手动开始）');
  const manualTitle = node('span', undefined, 'task-text');
  manualTitle.append(node('span', '手动银币 100 连委派', 'task-title'));
  manualTitle.append(node('span', '手动开始', 'task-status'));
  manualLabel.append(manualCheck, manualTitle);
  const manualFields = node('div', undefined, 'task-options manual-delegation-fields');
  manualFields.id = 'fields-manual-silver-delegation';
  manualFields.hidden = !expanded.has('manual-silver-delegation');
  manualFields.append(node('p', '不参与日常自动运行。每批委派 100 次；次数留空时持续到银币不足以支付下一批。', 'task-description'));
  const manualCount = node('label', undefined, 'task-field');
  manualCount.append(node('span', '100 连批次数'));
  const manualInput = node('input');
  manualInput.id = 'manual-delegation-count';
  manualInput.type = 'number';
  manualInput.min = 1;
  manualInput.max = 1000000;
  manualInput.step = 1;
  manualInput.inputMode = 'numeric';
  manualInput.placeholder = '留空：持续到银币不足';
  manualInput.value = config.silverDelegation?.[currentServer] ?? '';
  manualInput.addEventListener('change', () => {
    config.silverDelegation ??= {};
    config.silverDelegation[currentServer] = manualInput.value.trim();
    save();
  });
  manualCount.append(manualInput);
  manualFields.append(manualCount);
  const manualStart = node('button', '开始银币 100 连委派', 'primary');
  manualStart.type = 'button';
  manualStart.id = 'manual-delegation-start';
  manualStart.addEventListener('click', startManualDelegation);
  manualFields.append(manualStart);
  const manualToggle = node('button', undefined, 'task-expand');
  const manualCaption = node('span', manualFields.hidden ? '设置' : '收起', 'task-toggle');
  manualToggle.append(manualCaption);
  manualToggle.type = 'button';
  manualToggle.setAttribute('aria-controls', manualFields.id);
  manualToggle.setAttribute('aria-expanded', String(!manualFields.hidden));
  manualToggle.setAttribute('aria-label', '手动银币 100 连委派的设置');
  manualToggle.addEventListener('click', () => {
    manualFields.hidden = !manualFields.hidden;
    manualToggle.setAttribute('aria-expanded', String(!manualFields.hidden));
    manualCaption.textContent = manualFields.hidden ? '设置' : '收起';
    if (manualFields.hidden) expanded.delete('manual-silver-delegation');
    else expanded.add('manual-silver-delegation');
  });
  manualTop.append(manualLabel, manualToggle);
  manual.append(manualTop, manualFields);
  fragment.append(manual);
  $('tasks').replaceChildren(fragment);
  updateControls();
}

function setSummary(summary) {
  $('spent').textContent = summary ? format(summary.spent) : '—';
  $('earned').textContent = summary ? format(summary.earned) : '—';
  $('change').textContent = Number.isSafeInteger(summary?.change) ? signed(summary.change) : '—';
  $('accounting-note').hidden = !summary?.incomplete;
  $('accounting-note').textContent = '金币收支仅统计已确认部分。余额变化可能包含未核实的奖励或扣款。';
}

function showProgress() {
  $('run-count').hidden = planned === 0;
  $('run-count').textContent = `已结算 ${received} / ${planned}`;
}

function resourceTable(rows, label) {
  const table = node('table', undefined, 'resource-table');
  table.setAttribute('aria-label', label);
  const head = table.createTHead().insertRow();
  for (const title of ['资源', '支出', '获得', '净额']) head.append(node('th', title));
  const body = table.createTBody();
  for (const { resource, spent, earned } of rows) {
    const row = body.insertRow();
    const net = earned - spent;
    row.append(node('th', resourceNames[resource] ?? resource), node('td', format(spent)),
      node('td', format(earned)), node('td', signed(net), net > 0 ? 'gain' : net < 0 ? 'loss' : ''));
  }
  return table;
}

function showResourceSummary() {
  if (!roundResults.length) return;
  const section = node('details', undefined, 'round-resources');
  section.open = true;
  section.append(node('summary', '本轮资源汇总'));
  const totals = resourceTotals(roundResults);
  if (totals.length) section.append(resourceTable(totals, '本轮资源汇总'));
  else section.append(node('p', '本轮暂无已记录的收支。'));
  const pending = roundResults.filter(item => item.unverified.length || item.error);
  if (pending.length) section.append(node('p', '部分结果待核实 · ' +
    pending.map(item => taskName(item.id)).join('、')));
  $('reports').prepend(section);
  $('reports').scrollTop = 0;
}

function addResult(result) {
  const heading = node('div', undefined, 'report-heading');
  const status = node('span', labels[result.status], 'task-status');
  status.dataset.state = result.status;
  heading.append(node('h3', byId.get(result.id)?.name ?? result.id), status);
  const card = node('article', undefined, 'report');
  card.append(heading, node('p', result.message));
  const rows = resourceTotals([result]);
  const net = new Map(rows.map(item => [item.resource, item.earned - item.spent]));
  if (result.status !== 'skipped' && !net.has('gold') && result.changes.gold === undefined &&
      !result.error && !result.unverified.some(note => note.includes('金币'))) {
    rows.unshift({ resource: 'gold', spent: 0, earned: 0 });
  }
  if (rows.length) card.append(resourceTable(rows, taskName(result.id) + '收支'));
  const measured = result.movements.filter(item => item.source === 'balance');
  if (measured.length) card.append(node('p', '按余额核算 · ' +
    measured.map(item => resourceNames[item.resource] ?? item.resource).join('、')));
  if (result.details?.length) {
    const lines = node('ul', undefined, 'accounting-details');
    for (const detail of result.details) lines.append(node('li', detail));
    card.append(lines);
  }
  const balances = Object.entries(result.changes).filter(([resource, amount]) => net.get(resource) !== amount).map(([resource, amount]) => `${resourceNames[resource] ?? resource} ${signed(amount)}`);
  if (balances.length) card.append(node('p', `余额净变化 ${balances.join('、')}`));
  if (result.unverified.length) card.append(node('p', `未核实 ${result.unverified.join('、')}`, 'unverified'));
  if (result.error && result.error !== result.message) card.append(node('p', result.error, 'error'));
  $('report-empty').hidden = true;
  $('reports').prepend(card);
}

function finish(event) {
  busy = false;
  stopRequested = false;
  if (event.summary) setSummary(event.summary);
  showResourceSummary();
  for (const [id, row] of rows) {
    if (row.status.dataset.state === 'waiting' || row.status.dataset.state === 'running') rowStatus(id, 'pending');
  }
  const details = { completed: runningManualDelegation ? '手动银币 100 连委派已结束。' : runningContinuousLevy ? '定额强征已结束。' : '本轮日常已结束。', partial: '本轮已结束，有任务执行异常。', stopped: '已停止，已结算任务保留在本轮结算中。', failed: '本轮执行中断。' };
  setPhase(event.status === 'partial' ? 'completed' : event.status, event.reason || details[event.status]);
  updateControls();
}

function receive(event) {
  if (event.type === 'ready') workerReadyAt = performance.now() - startedAt;
  if (event.type === 'phase' && !stopRequested) setPhase(event.phase, event.message);
  if (event.type === 'task-start') {
    activeTask = event.id;
    if (!stopRequested) setPhase('running', '正在执行' + taskName(event.id) + '…');
    rowStatus(event.id, 'running');
    updateControls();
  }
  if (event.type === 'task-progress' && !stopRequested) setPhase('running', event.message);
  if (event.type === 'task-result') {
    rowStatus(event.result.id, event.result.status, event.result);
    roundResults.push(event.result);
    addResult(event.result);
    setSummary(event.summary);
    received++;
    showProgress();
  }
  if (event.type === 'finished') {
    if (workerReadyAt !== undefined) console.info(`任务后台就绪用时 ${workerReadyAt.toFixed(0)} ms`);
    finish(event);
  }
}

function commitServer() {
  const text = $('server').value.trim();
  if (!/^[1-9]\d{0,4}$/.test(text)) {
    $('server').setAttribute('aria-invalid', 'true');
    setPhase('idle', '请输入 1–99999 之间的区号。');
    return false;
  }
  $('server').removeAttribute('aria-invalid');
  const number = Number(text);
  if (number !== currentServer) {
    currentServer = number;
    load();
    save();
    renderTasks();
  }
  return true;
}

async function startManualDelegation() {
  if (busy || !commitServer()) return;
  const field = $('manual-delegation-count');
  const raw = field.value.trim();
  const count = raw === '' ? null : Number(raw);
  if (count !== null && (!Number.isSafeInteger(count) || count < 1 || count > 1000000)) {
    setPhase('idle', '100 连批次数请输入 1–1,000,000 的整数，或留空持续到银币不足。');
    field.setAttribute('aria-invalid', 'true');
    return;
  }
  field.removeAttribute('aria-invalid');
  config.silverDelegation ??= {};
  config.silverDelegation[currentServer] = raw;
  save();
  return launchRun([], { type: 'silver-delegation', count });
}

async function start() {
  if (busy || !commitServer()) return;
  const chosen = selection();
  if (!chosen.length) return;
  const unconfigured = chosen.find(({ id, options }) =>
    Object.entries(byId.get(id).options ?? {}).some(([key, rule]) => rule.kind === 'multi-choice' && !options[key].length));
  if (unconfigured) {
    const row = rows.get(unconfigured.id);
    if (row.fields.hidden) row.item.querySelector('.task-expand').click();
    row.fields.querySelector('fieldset input').focus();
    setPhase('idle', '请至少选择一本技能书。');
    return;
  }
  return launchRun(chosen);
}

async function launchRun(chosen, mode = null) {
  activeTask = undefined;
  runningContinuousLevy = mode?.type === 'continuous-levy';
  runningManualDelegation = mode?.type === 'silver-delegation';
  busy = true;
  stopRequested = false;
  previewStop = false;
  planned = chosen.length || (mode ? 1 : 0);
  received = 0;
  startedAt = performance.now();
  workerReadyAt = undefined;
  roundResults.length = 0;
  $('reports').replaceChildren();
  $('report-empty').hidden = false;
  setSummary();
  showProgress();
  const ids = new Set(chosen.map(task => task.id));
  for (const task of taskCatalog) rowStatus(task.id, ids.has(task.id) ? 'waiting' : undefined);
  setPhase('connecting', '正在启动任务后台…');
  updateControls();
  try {
    const request = { serverId: currentServer, selection: chosen };
    const runRequest = mode?.type === 'silver-delegation'
      ? { serverId: currentServer, silverDelegation: { count: mode.count } }
      : mode?.type === 'continuous-levy'
        ? { serverId: currentServer, continuousLevy: chosen[0].options }
        : request;
    if (preview) {
      if (mode?.type === 'silver-delegation') await simulateManualDelegation(mode.count);
      else await simulate(request);
    } else {
      const events = new api.core.Channel(receive);
      await api.core.invoke('start_run', { request: runRequest, onEvent: events });
    }
  } catch (error) { finish({ status: 'failed', reason: error?.message ?? String(error) }); }
}

async function stop() {
  if (!busy || stopRequested) return;
  stopRequested = true;
  setPhase('stopped', byId.get(activeTask)?.stopAfterAction ?? (byId.get(activeTask)?.stopsAfterRound ? '当前扫荡轮次结束后停止。' : '当前任务结束后停止。'));
  updateControls();
  try {
    if (preview) previewStop = true;
    else await api.core.invoke('stop_run');
  } catch (error) {
    stopRequested = false;
    setPhase('running', error?.message ?? String(error));
    updateControls();
  }
}

async function simulateManualDelegation(count) {
  const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
  const batches = count ?? 2;
  const cost = 95000;
  receive({ type: 'ready' });
  await delay(180);
  receive({ type: 'phase', phase: 'running', message: `模拟运行 · ${currentServer} 区` });
  receive({ type: 'task-start', id: 'manual-silver-delegation' });
  await delay(340);
  const result = { id: 'manual-silver-delegation', status: 'completed', completed: batches, requested: count ?? undefined,
    message: `银币 100 连委派完成 ${batches} 批，共 ${batches * 100} 次。`,
    movements: [{ resource: 'silver', direction: 'spent', amount: batches * cost }],
    details: [count === null ? '模拟持续到银币不足后停止。' : '已达到设定批次数。'], unverified: [], changes: {} };
  receive({ type: 'task-result', result, summary: { spent: 0, earned: 0, change: 0, incomplete: false } });
  receive({ type: 'finished', status: previewStop ? 'stopped' : 'completed', summary: { spent: 0, earned: 0, change: 0, incomplete: false } });
}

async function simulate(request) {
  const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
  const summary = { spent: 0, earned: 0, change: 0, incomplete: false };
  receive({ type: 'ready' });
  await delay(180);
  receive({ type: 'phase', phase: 'running', message: `模拟运行 · ${request.serverId} 区` });
  for (const { id, options } of request.selection) {
    if (previewStop) break;
    receive({ type: 'task-start', id });
    await delay(340);
    const result = { id, status: 'completed', message: '模拟任务已完成。', movements: [], changes: {}, unverified: [] };
    if (id === 'stable') {
      const until300 = options.mode === 'until300';
      const spent = until300 ? 220 : 120;
      summary.spent += spent;
      result.completed = until300 ? 3 : 2;
      if (until300) result.details = ['下一次互动达到 300 金币价格档，已停止'];
      else result.requested = 2;
      result.message = `模拟马场互动 ${result.completed} 次。`;
      result.movements.push({ resource: 'gold', direction: 'spent', amount: spent });
      result.changes.gold = -spent;
    }
    if (id === 'largess') {
      summary.earned += 100;
      result.message = '模拟领取了封赏。';
      result.movements.push({ resource: 'gold', direction: 'earned', amount: 100 });
      result.changes.gold = 100;
    }
    if (id === 'assistant') {
      summary.spent += 30;
      result.message = '模拟完成 2/2 项，已确认花费 30 金币。';
      result.completed = result.requested = 2;
      result.details = ['征收 · 0 金币', '巡查 · 30 金币'];
      result.movements.push({ resource: 'gold', direction: 'spent', amount: 30 });
      result.changes.gold = -30;
    }
    if (id === 'force-levy') {
      const spend = options.budget === undefined ? (options.stopPrice > 2 ? 2 : 0) : Math.min(6, options.budget);
      result.status = spend ? 'completed' : 'skipped';
      result.message = spend ? `模拟强征，花费 ${spend} 金币。` : '已达单次停止价格。';
      if (spend) {
        result.movements.push({ resource: 'gold', direction: 'spent', amount: spend });
        result.changes.gold = -spend;
        summary.spent += spend;
      }
    }
    if (id === 'shake-lottery') {
      result.completed = result.requested = 3;
      result.message = '模拟完成 3 次免费摇奖。';
      result.movements.push({ resource: 'silver', direction: 'earned', amount: 40000 });
    }
    if (id === 'skill-dungeon') {
      const books = byId.get(id).options.books.values.filter(book => options.books.includes(book.value));
      const rounds = options.rounds === 'limit' ? 3 : options.rounds;
      result.completed = result.requested = books.length * rounds;
      result.message = `模拟完成 ${result.completed} 轮扫荡。`;
      result.details = books.map(book => `${book.label} · 扫荡 ${rounds} 次 · 重置 ${rounds - 1} 次 · ${(rounds - 1) * 20} 金币 · 掉落 6 本`);
      for (const book of books) result.movements.push({ resource: book.label, direction: 'earned', amount: 6 });
      const spend = books.length * (rounds - 1) * 20;
      if (spend) result.movements.push({ resource: 'gold', direction: 'spent', amount: spend });
      if (spend) result.changes.gold = -spend;
      summary.spent += spend;
    }
    if (id === 'refinement-stone-exchange') {
      const product = byId.get(id).options.product.values.find(entry => entry.value === options.product);
      const requested = product.fixedOptions?.quantity ?? options.quantity;
      const rounds = Math.min(requested, 2);
      result.completed = rounds;
      result.requested = requested;
      result.status = rounds < requested ? 'partial' : 'completed';
      result.message = `${product.label.split(' · ')[0]}，模拟兑换 ${rounds}/${requested} 次。`;
    }
    summary.change = summary.earned - summary.spent;
    receive({ type: 'task-result', result, summary });
  }
  receive({ type: 'finished', status: previewStop ? 'stopped' : 'completed', summary });
}

function selectAll(checked) {
  for (const [id, value] of Object.entries(settings)) {
    const hasEmptySelection = Object.entries(byId.get(id).options ?? {}).some(([key, rule]) =>
      rule.kind === 'multi-choice' && !value.options[key].length);
    value.checked = checked && !hasEmptySelection;
  }
  save();
  updateControls();
}

function restoreDefaults() {
  if (busy || !commitServer()) return;
  load(null);
  save();
  renderTasks();
}

$('server').value = currentServer;
$('server').addEventListener('change', commitServer);
$('select-all').addEventListener('click', () => selectAll(true));
$('clear-all').addEventListener('click', () => selectAll(false));
$('restore-defaults').addEventListener('click', restoreDefaults);
$('start').addEventListener('click', start);
$('stop').addEventListener('click', stop);
if (api) api.event.listen('deferred-close', () => {
  stopRequested = true;
  setPhase('stopped', '已请求停止。待当前任务结束后，可再次关闭窗口。');
  updateControls();
});
if (preview) {
  document.title += '（模拟）';
  setPhase('idle', '预览模式。运行只生成模拟数据。');
}
load();
renderTasks();
requestAnimationFrame(() => console.info(`面板就绪用时 ${performance.now().toFixed(0)} ms（页面时间）`));

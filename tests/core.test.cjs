const { test } = require('node:test');
const assert = require('node:assert/strict');
const c = require('../steam-inventory-helper.user.js');
const wallet = { wallet_currency: 23, wallet_market_minimum: '7', wallet_currency_increment: '1', wallet_trade_max_balance: '1260000' };
const raw = { steam_fee: { ecurrency: 23, fee_rate: '0.0500000000000000028', fee_cap: '0' }, publisher_fee: { ecurrency: 23, fee_rate: '0.100000001490116119', fee_cap: '0' } };
const config = c.feeConfig(raw, wallet);
test('decimal parsing never silently truncates price or accepts exponential input', () => {
  assert.equal(c.money('3.64'), 364);
  assert.equal(c.money('0.29'), 29);
  for (const value of ['0', '-1', '1.234', '1e2', 'NaN', 'Infinity', '1,20', '']) assert.throws(() => c.money(value));
});
test('wildcards support literal regex metacharacters and Unicode item names', () => {
  assert(c.wildcard('粗蛮之刃', '*之刃'));
  assert(c.wildcard('A [B](x)+. 武器', 'a [b](x)+. ??'));
  assert(!c.wildcard('Other', ''));
  assert(!c.wildcard('aXb', 'a.b'));
});
test('live wallet fixture matches native 3.64 buyer -> 3.18 seller', () => {
  assert.equal(c.quote(364, 'buyer', config).seller, 318);
  assert.equal(c.quote(362, 'buyer', config).seller, 316);
  assert.equal(c.quote(197, 'buyer', config).seller, 172);
  assert.equal(c.quote(21, 'buyer', config).seller, 7);
  assert.throws(() => c.quote(20, 'buyer', config));
  assert.throws(() => c.quote(6, 'seller', config));
  assert.throws(() => c.quote(1260001, 'seller', config));
});
test('buyer prices are affordable and maximal across low values and fee boundaries', () => {
  for (let buyer = 21; buyer < 10000; buyer++) {
    const result = c.quote(buyer, 'buyer', config);
    assert(result.buyer <= buyer);
    assert(c.total(result.seller + 1, config).buyer > buyer);
    assert.equal(result.buyer, result.seller + result.fees.reduce((a, b) => a + b));
  }
});
test('caps and zero fee rates work without assuming 15% at every price', () => {
  const capped = { ...config, fees: [{ rate: .05, cap: 10 }, { rate: .1, cap: 20 }] };
  assert.equal(c.total(10000, capped).buyer, 10030);
  assert.equal(c.quote(10030, 'buyer', capped).seller, 10000);
  const zero = { ...config, fees: [{ rate: 0, cap: 0 }, { rate: 0, cap: 0 }] };
  assert.equal(c.quote(100, 'buyer', zero).seller, 100);
});
test('unrecognized wallet and malformed fee metadata fail closed', () => {
  for (const changed of [{ wallet_currency: 1 }, { wallet_market_minimum: undefined }, { wallet_currency_increment: 100 }]) assert.throws(() => c.feeConfig(raw, { ...wallet, ...changed }));
  assert.throws(() => c.feeConfig({}, wallet));
  assert.throws(() => c.feeConfig({ ...raw, steam_fee: { ecurrency: 1, fee_rate: .05 } }, wallet));
  for (const fee_rate of [null, '', undefined]) assert.throws(() => c.feeConfig({ ...raw, steam_fee: { ecurrency: 23, fee_rate } }, wallet));
});
function harness(responses) {
  const ledger = {}, sent = [], events = [];
  let stopped = false;
  const io = {
    stopped: () => stopped,
    validate: () => {},
    read: id => ledger[id],
    write: (item, state) => { ledger[item.assetid] = state; events.push(state.status); },
    submit: async item => {
      assert.equal(ledger[item.assetid].status, 'submitting');
      sent.push(item.assetid); const response = responses.shift();
      if (response instanceof Error) throw response;
      return response;
    },
    update: () => {}, delay: async () => {}
  };
  return { ledger, sent, events, io, stop: () => { stopped = true; } };
}
const plan = [{ assetid: '1' }, { assetid: '2' }, { assetid: '3' }];
test('success and pending confirmation advance the queue exactly once', async () => {
  const h = harness([{ success: true }, { success: 1, requires_confirmation: true }, { success: true, needs_mobile_confirmation: true }]);
  await c.runQueue(plan, h.io);
  assert.deepEqual(h.sent, ['1', '2', '3']);
  assert.deepEqual(h.events, ['submitting', 'listed', 'submitting', 'pending', 'submitting', 'pending']);
});
test('timeout, malformed response and rejection all stop without retrying', async () => {
  for (const value of [new Error('timeout'), undefined, {}, { success: false, message: 'Rate limited' }]) {
    const h = harness([value]);
    await assert.rejects(c.runQueue(plan, h.io));
    assert.deepEqual(h.sent, ['1']);
    assert.equal(h.ledger['1'].status, 'unknown');
    await assert.rejects(c.runQueue(plan, h.io));
    assert.deepEqual(h.sent, ['1']);
  }
});
test('storage failure before submission prevents the request', async () => {
  const h = harness([]); h.io.write = () => { throw Error('storage unavailable'); };
  await assert.rejects(c.runQueue(plan, h.io)); assert.deepEqual(h.sent, []);
});
test('storage failure after submission leaves durable submitting marker', async () => {
  const h = harness([{ success: true }]); const write = h.io.write;
  h.io.write = (item, state) => { if (state.status !== 'submitting') throw Error('disk full'); write(item, state); };
  await assert.rejects(c.runQueue(plan, h.io));
  assert.deepEqual(h.sent, ['1']); assert.equal(h.ledger['1'].status, 'submitting');
});
test('stopping an in-flight request records its result but never submits next item', async () => {
  const h = harness([{ success: true }]); const submit = h.io.submit;
  h.io.submit = async item => { h.stop(); return submit(item); };
  await c.runQueue(plan, h.io);
  assert.deepEqual(h.sent, ['1']); assert.equal(h.ledger['1'].status, 'listed');
});
test('account/inventory validation failure prevents any request', async () => {
  const h = harness([]); h.io.validate = () => { throw Error('account changed'); };
  await assert.rejects(c.runQueue(plan, h.io)); assert.deepEqual(h.sent, []);
});
test('stop while validating also prevents submitting the current item', async () => {
  const h = harness([]); h.io.validate = async () => { h.stop(); };
  await c.runQueue(plan, h.io); assert.deepEqual(h.sent, []);
});
const duplicateMessage = '您已上架该物品并正等待确认。请确认或撤下现有的上架物品。';
test('explicit existing pending responses are skipped, never reported as newly listed', () => {
  for (const message of [duplicateMessage, 'You already have a listing for this item pending confirmation. Please confirm or remove it.']) {
    const result = c.classify({ success: false, message });
    assert.equal(result.status, 'existing_pending');
    assert.equal(result.serverMessage, message);
    assert.match(result.message, /原挂单价格未核实/);
  }
});
test('existing pending response does not prevent later items and is not retried', async () => {
  const h = harness([{ success: false, message: duplicateMessage }, { success: true }, { success: true, requires_confirmation: true }]);
  await c.runQueue(plan, h.io);
  assert.deepEqual(h.sent, ['1', '2', '3']);
  assert.deepEqual(h.events, ['submitting', 'existing_pending', 'submitting', 'listed', 'submitting', 'pending']);
  await assert.rejects(c.runQueue(plan, h.io));
  assert.deepEqual(h.sent, ['1', '2', '3']);
});
test('old screenshot error records remain blocked and are reinterpreted without changing stored evidence', () => {
  const old = Object.freeze({ status: 'unknown', message: duplicateMessage, name: 'Test item', buyer: 362, seller: 316, time: '2026-11-26T00:00:00Z' });
  const normalized = c.normalizeRecord(old);
  assert.equal(normalized.status, 'existing_pending');
  assert.equal(normalized.serverMessage, duplicateMessage);
  assert.equal(normalized.time, old.time);
  assert.equal(old.status, 'unknown');
  assert.strictEqual(c.normalizeRecord(normalized), normalized);
  const unknown = { status: 'unknown', message: 'Request timed out' };
  assert.strictEqual(c.normalizeRecord(unknown), unknown);
});
test('generic confirmation text, other errors and confirmation flags without success still stop', async () => {
  for (const data of [
    { success: false, message: 'Please confirm your listing' },
    { success: false, message: '您尚未上架该物品，请确认价格' },
    { success: false, message: 'You already have a listing for this item pending confirmation failed' },
    { success: false, requires_confirmation: true },
    { success: false, message: 'There was a problem listing your item' }
  ]) {
    const h = harness([data]);
    await assert.rejects(c.runQueue(plan, h.io));
    assert.deepEqual(h.sent, ['1']); assert.equal(h.ledger['1'].status, 'unknown');
  }
});

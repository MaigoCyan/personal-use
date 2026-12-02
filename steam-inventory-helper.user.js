// ==UserScript==
// @name         Steam Dota 2 / CS2 批量出售助手
// @namespace    local.steam-inventory-helper
// @version      0.6.9
// @homepageURL  https://github.com/MaigoCyan/personal-use
// @updateURL    https://github.com/MaigoCyan/personal-use/releases/latest/download/steam-inventory-helper.user.js
// @downloadURL  https://github.com/MaigoCyan/personal-use/releases/latest/download/steam-inventory-helper.user.js
// @description  人民币 Dota 2 / CS2 全库存筛选、费用预览、逐件上架与异常停止
// @match        https://steamcommunity.com/id/*/inventory*
// @match        https://steamcommunity.com/profiles/*/inventory*
// @grant        unsafeWindow
// @run-at       document-idle
// @license      AGPL-3.0-only
// ==/UserScript==

/* Independent implementation. Compatibility investigation inspired by
 * Chr_'s_Inventory_Helper 2.2 (Chr_, AGPL-3.0). No auto-update URL is inherited.
 * Steam endpoints and fee rules are internal and may change; fail closed.
 */
(function () {
  'use strict';
  const VERSION = '0.6.9';
  function money(text) {
    if (!/^(?:0|[1-9]\d{0,5})(?:\.\d{1,2})?$/.test(String(text).trim())) throw Error('金额须为最多两位小数的正数');
    const [whole, fraction = ''] = String(text).trim().split('.');
    const result = Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
    if (!result) throw Error('金额必须大于零');
    return result;
  }
  const format = cents => (cents / 100).toFixed(2);
  function inventoryLabel(asset, appid) {
    const d = asset?.description;
    if (!d || Number(appid) !== 730) return d?.name || '';
    const exterior = d.tags?.find(t => t.category === 'Exterior');
    const wear = exterior?.localized_tag_name || exterior?.name || d.market_hash_name?.match(/\((Factory New|Minimal Wear|Field-Tested|Well-Worn|Battle-Scarred)\)$/)?.[1];
    return wear && !d.name.includes(wear) ? d.name + ' · ' + wear : d.name;
  }
  function wearFloat(asset) {
    const value = Array.isArray(asset.asset_properties) && asset.asset_properties.find(p => String(p.propertyid) === '2')?.float_value;
    return value !== false && value != null && value !== '' && Number(value) >= 0 && Number(value) <= 1 ? String(value) : '';
  }
  function wildcard(text, pattern) {
    const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.');
    return new RegExp('^' + escaped + '$', 'iu').test(text);
  }
  function feeConfig(raw, wallet) {
    const floor = Number(wallet.wallet_market_minimum);
    const increment = Number(wallet.wallet_currency_increment);
    const maximum = Number(wallet.wallet_trade_max_balance);
    if (Number(wallet.wallet_currency) !== 23 || increment !== 1 || !Number.isSafeInteger(floor) || floor < 1 || !Number.isSafeInteger(maximum) || maximum < floor) {
      throw Error('首版仅支持人民币、1 分步长，且须读取完整的钱包金额规则');
    }
    const fees = ['steam_fee', 'publisher_fee'].map(key => {
      const value = raw[key];
      const rate = Number(value?.fee_rate);
      const cap = Number(value?.fee_cap ?? 0);
      if (!value || value.fee_rate == null || String(value.fee_rate).trim() === '' || Number(value.ecurrency) !== 23 || !Number.isFinite(rate) || rate < 0 || rate > 1 || !Number.isSafeInteger(cap) || cap < 0) throw Error('Steam 手续费结构不完整或币种不匹配');
      return { rate, cap };
    });
    return { floor, increment, maximum, fees };
  }
  function total(seller, config) {
    if (!Number.isSafeInteger(seller) || seller < config.floor) throw Error('到手金额低于 Steam 最低金额');
    const fees = config.fees.map(({ rate, cap }) => {
      if (rate <= 1e-5) return 0;
      const amount = Math.max(config.floor, Math.trunc(seller * rate));
      return cap > 0 ? Math.min(amount, cap) : amount;
    });
    return { seller, buyer: seller + fees.reduce((a, b) => a + b, 0), fees };
  }
  function quote(cents, mode, config) {
    let result;
    if (mode === 'seller') result = total(cents, config);
    else if (mode === 'buyer') {
      if (cents < total(config.floor, config).buyer) throw Error('买家支付金额低于 Steam 最低金额');
      let lo = config.floor, hi = cents;
      while (lo < hi) {
        const mid = Math.ceil((lo + hi) / 2);
        if (total(mid, config).buyer <= cents) lo = mid;
        else hi = mid - 1;
      }
      result = total(lo, config);
    } else throw Error('未知价格模式');
    if (result.buyer > config.maximum || result.seller > config.maximum || result.buyer < 3 * config.floor) throw Error('价格超出 Steam 允许范围');
    return { ...result, requested: cents, adjusted: mode === 'buyer' && result.buyer !== cents };
  }
  function existingPending(message) {
    // Match the explicit duplicate-listing response, not generic confirmation advice.
    return typeof message === 'string' && /^(?:您已上架该物品并正等待确认|You already have a listing for this item pending confirmation)(?=[。.!！]|$)/iu.test(message.trim());
  }
  function existingPendingResult(message) {
    return { status: 'existing_pending', message: '已有挂单等待 Steam 确认，本次跳过；原挂单价格未核实', serverMessage: message };
  }
  function normalizeRecord(record) {
    // Preserve the persisted evidence and blocking state; never clear or retry it.
    if (record?.status === 'unknown' && existingPending(record.message)) return { ...record, ...existingPendingResult(record.message) };
    return record;
  }
  function classify(data) {
    if (!data || ![true, 1].includes(data.success)) {
      if (existingPending(data?.message)) return existingPendingResult(data.message);
      return { status: 'unknown', message: String(data?.message || '服务器未明确确认成功，请核对市场记录') };
    }
    const pending = [true, 1, '1'].includes(data.requires_confirmation) || [true, 1, '1'].includes(data.needs_mobile_confirmation) || [true, 1, '1'].includes(data.needs_email_confirmation);
    return { status: pending ? 'pending' : 'listed', message: pending ? '请求已接受，等待 Steam 确认' : '已上架（并非已售出）' };
  }
  async function runQueue(plan, io) {
    for (let index = 0; index < plan.length; index++) {
      const item = plan[index];
      if (io.stopped?.()) break;
      await io.validate(item);
      if (io.stopped?.()) break;
      if (io.read(item.assetid)) throw Error('该物品有历史提交记录，请先核对：' + item.assetid);
      // Persist BEFORE the request. A crash, timeout or ambiguous response blocks retries.
      io.write(item, { status: 'submitting', message: '正在提交；刷新后须核对市场记录' });
      let result;
      try { result = classify(await io.submit(item)); }
      catch (error) { result = { status: 'unknown', message: '提交结果未知，请核对市场记录。' + (error?.message || '未收到有效响应') }; }
      io.write(item, result);
      io.update(item, result);
      if (result.status === 'unknown') throw Error(result.message);
      if (index + 1 < plan.length && !io.stopped?.()) await io.delay();
    }
  }
  const core = { money, format, wildcard, feeConfig, total, quote, existingPending, normalizeRecord, classify, runQueue };
  if (typeof module !== 'undefined' && module.exports) { module.exports = core; return; }

  const page = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;
  if (document.getElementById('d2-bulk-helper')) return;
  const host = document.createElement('div'); host.id = 'd2-bulk-helper';
  const shadow = host.attachShadow({ mode: 'open' });
  shadow.innerHTML = `<style>
    :host{position:fixed;right:12px;top:48px;z-index:1000;color:#e3eaf3;font:12px/1.4 system-ui}
    details{width:min(600px,92vw);background:#172331;border:1px solid #55718d;border-radius:7px;box-shadow:0 6px 20px #0008}
    main details{box-sizing:border-box;width:100%}#quotes{overflow-wrap:anywhere}#quotes button{flex-shrink:0}main>aside{border-left:1px solid #3a5065;padding-left:6px}
    details > summary.panel-title{cursor:grab;touch-action:none;user-select:none}
    summary{padding:8px;cursor:pointer;background:#22364b;font-weight:bold}
    main{display:grid;grid-template-columns:minmax(0,1fr) minmax(88px,22%);align-items:start;gap:8px;padding:9px;max-height:72vh;overflow:auto}label{display:inline-block;margin:3px 5px 3px 0}
    input,select,button{font:inherit;padding:3px 5px;background:#263b50;color:#fff;border:1px solid #68819a;border-radius:4px}
    input[type=text]{width:130px}input[type=number]{width:52px}input[type=checkbox]{accent-color:#65b8ef}
    button{cursor:pointer;margin:2px}button:disabled{opacity:.45;cursor:default}.primary{background:#286798}
    #quotes{display:flex;flex-direction:column;align-items:stretch;width:100%;gap:2px;font-size:11px;color:#b9cada}#quotes button{text-align:left;margin:0;padding:2px 5px;font:inherit;font-variant-numeric:tabular-nums}
    table{border-collapse:collapse;width:100%;font-size:11px}th,td{padding:4px;border-bottom:1px solid #3a5065;text-align:left}
    .scroll{max-height:210px;overflow:auto}small,p{color:#b9cada}#message{white-space:pre-wrap;color:#ffd17b}
    #scan-details{margin:5px 0;color:#b9cada}#total{font-weight:bold;color:#8ed0ff}#purchase-ratio{color:#8ed0ff;margin:3px 0 7px}a{color:#8ed0ff}#records{max-height:110px;overflow:auto}code{font-size:10px}
  </style><details open><summary class="panel-title" title="拖动调整位置，点击折叠或展开">Steam Dota 2 / CS2 批量出售助手 · ${VERSION}</summary><main><div>
    <section id="settings">
      <label>名称 <input id="pattern" type="text" placeholder="如 *粗蛮之刃*"></label>
      <button id="current">使用当前物品名称</button>
      <label>范围 <strong>全部库存</strong></label>
      <br>
      <label>买家支付价 <input id="price" type="text" placeholder="例如 3.64" inputmode="decimal"></label>
      <button id="scan">读取库存与手续费</button>

    </section>
    <label>单件购买价（元，可选） <input id="purchase-price" type="text" placeholder="例如 2.00" inputmode="decimal"></label>
    <p id="purchase-ratio" role="status">填写购买价后显示：购买价 ÷ 预览到手价。</p>
    <details id="scan-details"><summary>库存读取统计（点击展开）</summary><div id="message" role="status">选择 Dota 2 或 Counter-Strike 2 库存，填写名称和买家支付价后读取全部库存。支持 * 和 ? 通配符。</div></details>
    <div class="scroll"><table><thead><tr><th>选择</th><th>物品</th><th>买家支付</th><th>你收到</th><th>状态</th></tr></thead><tbody id="rows"></tbody></table></div>
    <p id="total"></p>
    <button id="start" class="primary" disabled>确认批量上架</button>
    <div id="queue-status" role="status"></div><small>等待手机确认与已上架分别记录；异常不自动重试。</small>
    <details style="width:auto;margin-top:12px"><summary>本机提交记录（不含登录凭据）</summary><div id="records"></div></details>
  </div><aside aria-label="市场报价"><div id="quotes" aria-live="polite">点选物品查看卖价</div></aside></main></details>`;
  document.body.appendChild(host);
  const $ = id => shadow.getElementById(id);
  let rows = [], context = null, busy = false, preparedAt = 0, previewSeller = null;
  const handle = shadow.querySelector('.panel-title');
  let drag = null, moved = false, positioned = false;
  function placePanel(x, y) {
    const bounds = handle.getBoundingClientRect();
    host.style.right = 'auto';
    host.style.left = Math.max(0, Math.min(x, window.innerWidth - bounds.width - 2)) + 'px';
    host.style.top = Math.max(0, Math.min(y, window.innerHeight - bounds.height - 2)) + 'px';
    positioned = true;
  }
  handle.addEventListener('pointerdown', e => {
    if (e.button !== 0 || !e.isPrimary) return;
    const rect = host.getBoundingClientRect();
    drag = {id:e.pointerId, x:e.clientX, y:e.clientY, left:rect.left, top:rect.top};
    moved = false;
    handle.setPointerCapture(e.pointerId);
  });
  handle.addEventListener('pointermove', e => {
    if (drag?.id !== e.pointerId) return;
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
    if (!moved && Math.hypot(dx, dy) < 5) return;
    moved = true;
    placePanel(drag.left + dx, drag.top + dy);
  });
  handle.addEventListener('lostpointercapture', () => { drag = null; });
  handle.addEventListener('click', e => {
    if (moved && e.detail) e.preventDefault();
    moved = false;
  });
  window.addEventListener('resize', () => {
    if (!positioned) return;
    const rect = host.getBoundingClientRect();
    placePanel(rect.left, rect.top);
  });
  const statuses = { submitting: '提交中/待核对', unknown: '结果未知/待核对', pending: '等待 Steam 确认', existing_pending: '已有挂单待确认（跳过）', listed: '已上架' };
  let reportingQueue = false;
  const say = text => { $('message').textContent = text; if (reportingQueue) $('queue-status').textContent = text; };
  function active() {
    const view = page.g_ActiveInventory, wallet = page.g_rgWalletInfo;
    const inv = Number(view?.appid) === 730 && String(view.contextid) === '0'
      ? view.m_rgChildInventories?.[2] : view;
    if (!inv || ![570, 730].includes(Number(inv.appid)) || String(inv.contextid) !== '2') throw Error('请先选择 Dota 2 或 Counter-Strike 2 的可出售库存');
    if (!page.UserYou || inv.m_owner !== page.UserYou || String(inv.m_steamid) !== String(page.g_steamID)) throw Error('只能操作当前登录账户自己的库存');
    if (!page.g_bMarketAllowed) throw Error('当前账户尚不能在市场出售');
    if (Number(wallet?.wallet_currency) !== 23) throw Error('目前仅支持人民币钱包');
    if (!page.g_sessionID) throw Error('登录状态无效，请重新登录');
    return { inv, wallet, owner: String(page.g_steamID), appid: Number(inv.appid), contextid: String(inv.contextid) };
  }
  const storageKey = owner => 'd2-bulk-helper:v1:journal:' + owner;
  const recordId = item => `${item.appid}_${item.contextid}_${item.assetid}`;
  function journal(owner) {
    const data = JSON.parse(localStorage.getItem(storageKey(owner)) || '{}');
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw Error('本机记录损坏，停止提交');
    return Object.fromEntries(Object.entries(data).map(([id, record]) => [id, normalizeRecord(record)]));
  }
  function writeRecord(owner, item, result) {
    const data = journal(owner);
    data[recordId(item)] = { name: item.name, appid: item.appid, contextid: item.contextid, buyer: item.buyer, seller: item.seller, ...result, time: new Date().toISOString() };
    localStorage.setItem(storageKey(owner), JSON.stringify(data));
  }
  async function fees(wallet, appid) {
    const response = await fetch(`/market/ajaxfeestructure/?appid=${appid}`, { credentials: 'include', signal: AbortSignal.timeout(15000) });
    if (!response.ok) throw Error('手续费读取失败 HTTP ' + response.status);
    const raw = await response.json();
    if (![true, 1].includes(raw.success)) throw Error('Steam 未返回有效的手续费结构（appid ' + appid + '）');
    return feeConfig(raw, wallet);
  }
  function setBusy(value) {
    busy = value;
    $('settings').querySelectorAll('input,select,button').forEach(e => { e.disabled = value; });
    shadow.querySelectorAll('#quotes button').forEach(e => { e.disabled = value; });
    $('rows').querySelectorAll('input').forEach(e => { e.disabled = value || !!e.dataset.blocked; });
    $('records').querySelectorAll('button').forEach(e => { e.disabled = value; });
    updateTotals();
  }
  function selected() { return rows.filter(r => r.checkbox.checked && !r.blocked); }
  function updatePurchaseRatio() {
    const text = $('purchase-price').value.trim();
    const output = $('purchase-ratio');
    if (!text) { output.textContent = '填写购买价后显示：购买价 ÷ 预览到手价。'; return; }
    let cost;
    try { cost = /^0(?:\.0{1,2})?$/.test(text) ? 0 : money(text); }
    catch { output.textContent = '购买价须为非负金额，最多两位小数。'; return; }
    if (!Number.isSafeInteger(previewSeller) || previewSeller <= 0) {
      output.textContent = '请先读取库存与手续费，取得预览到手价后计算。'; return;
    }
    const ratio = cost / previewSeller;
    output.textContent = `单件购买价 ¥${format(cost)} ÷ 预览到手价 ¥${format(previewSeller)} = ${ratio.toFixed(4)}（${(ratio * 100).toFixed(2)}%）`;
  }
  function updateTotals() {
    const list = selected();
    $('total').textContent = `已选 ${list.length} 件；买家合计 ¥${format(list.reduce((s, r) => s + r.buyer, 0))}；你合计收到 ¥${format(list.reduce((s, r) => s + r.seller, 0))}`;
    $('start').disabled = busy || !list.length || !context;
    updatePurchaseRatio();
  }
  function invalidate() {
    if (busy) return;
    rows = []; context = null; previewSeller = null; $('rows').replaceChildren(); updateTotals();
  }
  function recordList(owner) {
    $('records').replaceChildren();
    const unlockAll = document.createElement('button');
    unlockAll.textContent = '解锁全部本机记录';
    unlockAll.disabled = busy;
    unlockAll.onclick = safe(async () => {
      if (busy) return;
      if (!navigator.locks) throw Error('浏览器缺少多标签页互斥支持');
      await navigator.locks.request('d2-bulk-helper:' + owner, { ifAvailable: true }, lock => {
        if (!lock) throw Error('另一个标签页正在上架，暂时不能解锁');
        localStorage.setItem(storageKey(owner), '{}');
        invalidate();
        recordList(owner);
        reportingQueue = true;
        say('本机记录已全部解锁，请重新读取库存。');
      });
    });
    $('records').append(unlockAll);
    for (const [id, record] of Object.entries(journal(owner)).reverse()) {
      const line = document.createElement('div');
      const text = document.createElement('span');
      text.textContent = `${record.name} · ${id} · ${statuses[record.status] || record.status} `;
      if (record.status === 'unknown' && record.message) text.textContent += '（' + record.message + '） ';
      const clear = document.createElement('button'); clear.textContent = '核对后解除拦截'; clear.disabled = busy;
      clear.onclick = safe(async () => {
        if (busy || !confirm(`请在 Steam 市场和手机确认列表核对物品 ${id}。\n只有确定没有现存挂单或待确认记录，才解除拦截。\n确定解除？`)) return;
        if (!navigator.locks) throw Error('浏览器缺少多标签页互斥支持');
        await navigator.locks.request('d2-bulk-helper:' + owner, { ifAvailable: true }, lock => {
          if (!lock) throw Error('另一个标签页正在上架，不能解除拦截');
          const data = journal(owner); delete data[id]; localStorage.setItem(storageKey(owner), JSON.stringify(data));
          invalidate(); recordList(owner); say('记录已解除。重新读取库存后才能上架。');
        });
      });
      line.append(text, clear); $('records').append(line);
    }
  }
  async function scan() {
    reportingQueue = false;
    $('queue-status').textContent = '';
    invalidate(); setBusy(true);
    try {
      const start = active();
      const pattern = $('pattern').value.trim();
      if (!pattern || pattern.length > 200) throw Error('请输入名称或通配符（最多 200 字符）');

      const cents = money($('price').value);
      say('正在读取库存和当前手续费…');
      if (typeof start.inv.LoadCompleteInventory !== 'function') throw Error('库存加载接口已变化');
      say('正在加载当前游戏的全部库存和手续费…');
      await Promise.race([Promise.resolve(start.inv.LoadCompleteInventory()), new Promise((_, reject) => setTimeout(() => reject(Error('库存加载超时，请稍后重试')), 30000))]);
      if (active().inv !== start.inv) throw Error('库存已切换，请重新读取');
      const config = await fees(start.wallet, start.appid);
      const price = quote(cents, 'buyer', config);
      const assets = Object.values(start.inv.m_rgAssets);
      const history = journal(start.owner), seen = new Set();
      const counts = { loaded: assets.length, duplicate: 0, nameMismatch: 0, notMarketable: 0, stacked: 0, previouslyHandled: 0 };
      const candidates = assets.filter(a => {
        if (!a?.assetid) return false;
        if (seen.has(String(a.assetid))) { counts.duplicate++; return false; }
        seen.add(String(a.assetid));
        if (Number(a.description?.marketable) !== 1) { counts.notMarketable++; return false; }
        if (start.appid === 730 && selectedHash ? a.description.market_hash_name !== selectedHash : !wildcard(inventoryLabel(a, start.appid), pattern)) { counts.nameMismatch++; return false; }
        if (Number(a.amount) !== 1) { counts.stacked++; return false; }
        if (history[`${start.appid}_${start.contextid}_${a.assetid}`]) counts.previouslyHandled++;
        return true;
      });
      rows = candidates.map(a => ({ assetid: String(a.assetid), appid: start.appid, contextid: start.contextid, name: inventoryLabel(a, start.appid) + (start.appid === 730 && wearFloat(a) ? ' · 磨损值 ' + wearFloat(a) : ''), marketHash: a.description.market_hash_name, ...price, blocked: !!history[`${start.appid}_${start.contextid}_${a.assetid}`] }));
      context = { owner: start.owner, appid: start.appid, contextid: start.contextid, config, signature: JSON.stringify(config) };
      previewSeller = price.seller;
      preparedAt = Date.now();
      for (const item of rows) {
        const tr = document.createElement('tr'), td = document.createElement('td');
        item.checkbox = document.createElement('input'); item.checkbox.type = 'checkbox'; item.checkbox.checked = !item.blocked;
        if (item.blocked) item.checkbox.dataset.blocked = 'true';
        item.checkbox.onchange = updateTotals;
        td.append(item.checkbox); tr.append(td);
        const existing = history[`${item.appid}_${item.contextid}_${item.assetid}`]?.status === 'existing_pending';
        for (const text of [item.name + '\n' + item.assetid, existing ? '原挂单价未核实' : '¥' + format(item.buyer), existing ? '—' : '¥' + format(item.seller)]) {
          const cell = document.createElement('td'); cell.textContent = text; tr.append(cell);
        }
        item.statusCell = document.createElement('td'); item.statusCell.textContent = item.blocked ? statuses[history[`${item.appid}_${item.contextid}_${item.assetid}`].status] || '有历史记录' : '未提交';
        tr.append(item.statusCell); $('rows').append(tr);
      }
      recordList(start.owner);
      say(`已完整加载 ${counts.loaded} 项（重复 ${counts.duplicate} 项）；名称匹配且可出售 ${candidates.length} 件，本批展示 ${rows.length} 件。\n未出售标记 ${counts.notMarketable} 件；名称不匹配 ${counts.nameMismatch} 件；堆叠物品 ${counts.stacked} 件；已有提交记录 ${counts.previouslyHandled} 件。若库存画面有物品但已加载数量不包含它，可能是 Steam 库存接口尚未返回。${price.adjusted ? `\n手续费取整后实际买家支付为 ¥${format(price.buyer)}，请核对。` : ''}\n此预览 5 分钟内有效。`);
    } catch (e) { context = null; say(e.message); }
    finally { setBusy(false); }
  }
  async function startQueue() {
    if (busy || !context) return;
    reportingQueue = true;
    if (Date.now() - preparedAt > 300000) { invalidate(); say('预览已过期，请重新读取'); return; }
    const plan = selected().map(({ assetid, appid, contextid, name, buyer, seller, marketHash }) => Object.freeze({ assetid, appid, contextid, name, buyer, seller, marketHash }));
    if (!plan.length) return;
    const ctx = context;
    let submitted = 0;

    say('正在检查账户及手续费，请稍候…');
    setBusy(true);
    try {
      if (!navigator.locks) throw Error('浏览器缺少多标签页互斥支持，无法开始');
      await navigator.locks.request('d2-bulk-helper:' + ctx.owner, { ifAvailable: true }, async lock => {
        if (!lock) throw Error('另一个标签页正在批量上架');
        const now = active();
        if (now.owner !== ctx.owner) throw Error('登录账户已变化');
        if (now.appid !== ctx.appid || now.contextid !== ctx.contextid) throw Error('当前游戏库存已切换，请重新读取');
        if (JSON.stringify(await fees(now.wallet, now.appid)) !== ctx.signature) throw Error('手续费规则已变化，请重新生成预览');
        await runQueue(plan, {
          validate: item => {
            const current = active();
            const a = current.appid === ctx.appid && current.contextid === ctx.contextid ? current.inv.m_rgAssets[item.assetid] : null;
            if (current.owner !== ctx.owner || !a || Number(a.amount) !== 1 || Number(a.description?.marketable) !== 1 || a.description.market_hash_name !== item.marketHash) throw Error('库存或物品状态已变化，请重新读取');
          },
          read: id => journal(ctx.owner)[`${ctx.appid}_${ctx.contextid}_${id}`],
          write: (item, result) => writeRecord(ctx.owner, item, result),
          submit: async item => {
            submitted++;
            say(`正在提交 ${submitted}/${plan.length}：${item.name}，等待 Steam 响应…`);
            const body = new URLSearchParams({ sessionid: String(page.g_sessionID), appid: String(item.appid), contextid: item.contextid, assetid: item.assetid, amount: '1', price: String(item.seller) });
            const response = await fetch('/market/sellitem/', { method: 'POST', body, credentials: 'include', signal: AbortSignal.timeout(30000) });
            if (!response.ok) {
              const detail = await response.json().catch(() => null);
              throw Error('HTTP ' + response.status + (typeof detail?.message === 'string' ? '：' + detail.message : ''));
            }
            return response.json();
          },
          update: (item, result) => {
            const row = rows.find(r => r.assetid === item.assetid);
            row.blocked = true; row.checkbox.checked = false; row.checkbox.dataset.blocked = 'true';
            row.statusCell.textContent = statuses[result.status];
            if (result.status === 'existing_pending') {
              row.statusCell.parentElement.children[2].textContent = '原挂单价未核实';
              row.statusCell.parentElement.children[3].textContent = '—';
            }
            say(`${item.name}：${result.message}`); updateTotals();
          },
          delay: () => new Promise(resolve => setTimeout(resolve, 1500))
        });
        say('队列处理完成；已有待确认挂单的物品已跳过。请核对市场挂单及 Steam 手机确认列表。');
      });
    } catch (e) { say('已停止：' + e.message + '\n核对后点击“读取库存与手续费”，重新预览剩余物品。'); }
    finally {
      context = null; setBusy(false);
      try { recordList(ctx.owner); } catch (e) { say('本机记录写入失败，请手动核对市场：' + e.message); }
    }
  }
  let quoteRequest = 0;
  async function showQuotes(appid, hash, name) {
    const request = ++quoteRequest, box = $('quotes');
    box.textContent = '正在读取最低卖价…';
    try {
      if (!hash) throw Error('物品缺少市场名称');
      const query = new URLSearchParams({q:'Load', qp:JSON.stringify([Number(appid), hash])});
      const path = '/market/orderbook?' + query;
      const options = {credentials:'same-origin', cache:'no-store', headers:{'x-valve-request-type':'queryAction'}};
      const response = page.fetch ? await page.fetch(path, options) : await fetch(path, options);
      if (!response.ok) throw Error('人民币订单簿请求 HTTP ' + response.status);
      const result = (await response.json()).data;
      const book = result?.success && result.data;
      if (Number(book?.eCurrency) !== 23) throw Error('Steam 实时订单簿仍未返回人民币，请确认市场页已登录人民币钱包账户');
      if (!Array.isArray(book.rgCompactSellOrders)) throw Error('订单簿缺少卖价列表');
      if (request !== quoteRequest) return;
      const orders = book.rgCompactSellOrders;
      box.textContent = orders.length ? '最低卖价' : '暂无卖单';
      for (let i = 0; i < Math.min(orders.length, 12 * 2); i += 2) {
        const cents = orders[i], quantity = orders[i + 1];
        if (!Number.isSafeInteger(cents) || cents <= 0 || !Number.isSafeInteger(quantity) || quantity <= 0) throw Error('卖价或数量格式异常');
        const button = document.createElement('button'), amount = (cents / 100).toFixed(2);
        button.textContent = '¥' + amount + ' ×' + quantity;
        button.title = name + ' · 点击填入买家支付价';
        button.disabled = busy;
        button.onclick = () => {
          if (busy || request !== quoteRequest) return;
          $('price').value = amount;
          invalidate();
        };
        box.append(button);
      }
    } catch (error) {
      if (request === quoteRequest) box.textContent = '报价失败：' + error.message + '。切换物品后再选回可重试。';
    }
  }
  let lastSelection = '', selectedHash = '';
  function syncSelection(force = false) {
    if (busy) return;
    const view = page.g_ActiveInventory, item = view?.selectedItem;
    const supported = [570, 730].includes(Number(view?.appid));
    const name = inventoryLabel(item, view?.appid), hash = item?.description?.market_hash_name;
    const key = supported && name ? JSON.stringify([view.appid, item.contextid, item.assetid, hash, name]) : '';
    if (key === lastSelection) {
      if (force && key) {
        selectedHash = hash || '';
        if ($('pattern').value !== name) invalidate();
        $('pattern').value = name;
        $('quotes').style.display = '';
      }
      return;
    }
    lastSelection = key;
    selectedHash = hash || '';
    $('quotes').style.display = '';
    ++quoteRequest;
    $('quotes').replaceChildren();
    invalidate();
    if (!key) {
      if (force) $('quotes').textContent = '请先在库存中选择物品';
      return;
    }
    $('pattern').value = name;
    void showQuotes(view.appid, hash, name);
  }
  function safe(fn) { return () => Promise.resolve().then(fn).catch(e => say(e.message)); }
  $('scan').onclick = safe(scan); $('start').onclick = safe(startQueue);
  $('current').onclick = safe(() => syncSelection(true));
  $('pattern').addEventListener('input', () => { selectedHash = ''; $('quotes').style.display = 'none'; });
  window.setInterval(syncSelection, 300);
  syncSelection();
  $('purchase-price').addEventListener('input', updatePurchaseRatio);
  $('settings').querySelectorAll('input,select').forEach(e => e.addEventListener('input', invalidate));
  window.addEventListener('storage', e => {
    if (!busy && context && e.key === storageKey(context.owner)) { invalidate(); say('其他标签页更新了提交记录，请重新读取库存。'); }
  });
  window.addEventListener('beforeunload', e => { if (busy) { e.preventDefault(); e.returnValue = ''; } });
  updateTotals();
})();

// ==UserScript==
// @name         Steam Dota 2 / CS2 批量出售助手
// @namespace    local.steam-inventory-helper
// @version      0.9.7
// @homepageURL  https://github.com/MaigoCyan/personal-use
// @updateURL    https://github.com/MaigoCyan/personal-use/releases/latest/download/steam-inventory-helper.user.js
// @downloadURL  https://github.com/MaigoCyan/personal-use/releases/latest/download/steam-inventory-helper.user.js
// @description  Steam 社区物品、Dota 2、CS2 库存出售及游戏挂单管理
// @match        https://steamcommunity.com/id/*/inventory*
// @match        https://steamcommunity.com/profiles/*/inventory*
// @match        https://steamcommunity.com/market/activelistings*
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
  const VERSION = '0.9.7';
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
  // Active listings: pure identity, price comparison and complete pagination.
  const listingApps = new Map([[570,'Dota 2'],[730,'CS2'],[753,'Steam']]);
  const categoryOrder = [...listingApps.keys()];
  function listingKey(item) {
    if (!listingApps.has(Number(item.appid)) || typeof item.marketHash !== 'string' || !item.marketHash.trim()) throw Error('缺少完整市场名称或游戏不支持');
    return JSON.stringify([Number(item.appid), item.marketHash]);
  }
  function isOverpriced(asking, usual, threshold) {
    if (!Number.isFinite(threshold) || threshold < 0 || threshold > 100) throw Error('阈值须为 0–100');
    return Number.isSafeInteger(asking) && asking > 0 && Number.isSafeInteger(usual) && usual > 0 && (asking - usual) * 100 > asking * threshold;
  }
  async function collectListings(loadPage) {
    const items = new Map(), visited = new Set();
    let cursor = 0, totalCount;
    do {
      if (visited.has(cursor)) throw Error('挂单分页循环，请重新读取');
      visited.add(cursor);
      const result = await loadPage(cursor);
      if (!Array.isArray(result.items) || !Number.isSafeInteger(result.total) || result.total < 0 || (totalCount != null && result.total !== totalCount)) throw Error('挂单数量发生变化，请重新读取');
      totalCount = result.total;
      for (let i = 0; i < result.items.length; i++) {
        const item = result.items[i];
        if (!item.id) throw Error('挂单缺少标识');
        if (items.has(item.id) && JSON.stringify(items.get(item.id)) !== JSON.stringify(item)) throw Error('同一挂单发生变化，请重新读取');
        items.set(item.id, item);
      }
      cursor = result.nextCursor;
    } while (cursor != null);
    if (items.size !== totalCount) throw Error('挂单读取不完整，请重新读取');
    return Array.from(items.values());
  }
  function normalizeListing(raw) {
    const l = raw.listing || {}, d = raw.description || {}, a = raw.asset || l.asset || {};
    const cents = value => /^\d+$/.test(String(value)) && Number.isSafeInteger(Number(value)) ? Number(value) : null;
    const seller = cents(l.original_price_per_unit), steam = cents(l.steam_fee_per_unit), publisher = cents(l.publisher_fee_per_unit);
    const currency = Number(l.currencyid) - 2000;
    const askingCents = seller != null && steam != null && publisher != null ? seller + steam + publisher : null;
    const exterior = d.tags?.find(t => t.category === 'Exterior');
    return { id: String(l.listingid || ''), owner: String(l.steamid_lister || ''), appid: Number(d.appid || a.appid), marketHash: d.market_hash_name || '',
      name: inventoryLabel({description:d}, d.appid), exterior: exterior?.localized_tag_name || exterior?.name || '', wear: wearFloat(a),
      low: cents(raw.market_low) || null, created: cents(l.time_created) || null,
      askingCents, usualCents: Number(raw.recent_price_currency) === currency ? cents(raw.recent_price) : null,
      currency, quantity: Number(a.amount), cancelable: l.active === true && Number(l.status) === 1 && !!l.listingid && !!l.steamid_lister,
      blocked: l.active !== true || Number(l.status) !== 1 || !!l.has_pending_price_change || Number(l.time_can_reprice || 0) > Date.now()/1000 || !(askingCents > 0) || Number(a.amount) !== 1 };
  }
  // Overview groups retain their original listing IDs for action previews.
  function groupListings(items) {
    const groups = new Map();
    for (const item of items) {
      const key = JSON.stringify([item.owner,item.appid,item.marketHash,item.currency,item.askingCents,
        item.marketHash && item.askingCents ? null : item.id]);
      if (!groups.has(key)) groups.set(key,{...item,key,quantity:0,ids:new Set()});
      const group = groups.get(key);
      group.ids.add(item.id);
      group.quantity += Number.isSafeInteger(item.quantity) && item.quantity > 0 ? item.quantity : 1;
      if (item.created && (!group.created || item.created < group.created)) group.created = item.created;
      if (item.low && (!group.low || item.low < group.low)) group.low = item.low;
    }
    return Array.from(groups.values());
  }
  // A separate journal/queue for repricing; never reuse inventory submission records.
  async function runReprice(plan, io) {
    if (new Set(plan.map(x => x.listingId)).size !== plan.length) throw Error('改价计划包含重复挂单');
    for (let index = 0; index < plan.length; index++) {
      const item = plan[index];
      if (item.oldBuyerCents === item.newBuyerCents) continue;
      await io.validate(item);
      if (io.read(item.listingId)) throw Error('此挂单已有改价记录，请核对并重新读取');
      io.write(item, {status:'submitting', message:'正在提交'});
      let result;
      try {
        const data = await io.submit(item);
        if (data?.eResult !== 1 || data?.eUpdateResult !== 1) throw Error('Steam 未确认改价成功');
        result = data.bRequiresConfirmation ? {status:'pending',message:'等待 Steam 确认'} : {status:'updated',message:'已改价'};
      } catch (error) { result = {status:'unknown',message:'结果未知，请核对市场记录：' + error.message}; }
      io.write(item, result); io.update(item, result);
      if (result.status === 'unknown') throw Error(result.message);
      if (index + 1 < plan.length) await io.delay();
    }
  }
  async function runCancel(plan, io) {
    if (new Set(plan.map(x => x.listingId)).size !== plan.length) throw Error('下架计划包含重复挂单');
    for (let index = 0; index < plan.length; index++) {
      const item = plan[index];
      await io.validate(item);
      if (io.read(item.listingId)) throw Error('此挂单已有下架记录，请重新读取并核对');
      io.write(item, {status:'submitting',message:'正在下架'});
      let result;
      try {
        if (await io.submit(item) !== 1) throw Error('Steam 未确认下架成功');
        result = {status:'cancelled',message:'已下架'};
      } catch (error) { result = {status:'unknown',message:'下架结果未知，请核对 Steam 挂单：'+error.message}; }
      io.write(item,result);io.update(item,result);
      if (result.status === 'unknown') throw Error(result.message);
      if (index + 1 < plan.length) await io.delay();
    }
  }
  const core = { groupListings, money, format, wildcard, feeConfig, total, quote, existingPending, normalizeRecord, classify, runQueue, listingKey, isOverpriced, collectListings, normalizeListing, runReprice, runCancel };
  if (typeof module !== 'undefined' && module.exports) { module.exports = core; return; }

  const page = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;
  if (/^\/market\/activelistings\/?$/.test(location.pathname)) { initActiveListings(); return; }

  // Active listings: native read/mutation transport. No cancel-and-relist fallback.
  async function marketRequest(path, options = {}) {
    const controller = new AbortController(), timer = setTimeout(() => controller.abort(), 20000);
    try {
      const response = await (page.fetch || fetch).call(page, path, {...options, credentials:'same-origin', cache:'no-store', redirect:'manual', signal:controller.signal});
      if (!response.ok || response.type === 'opaqueredirect') throw Error('Steam 请求失败，请检查登录状态');
      return (await response.json()).data;
    } finally { clearTimeout(timer); }
  }
  function marketQuery(name, args = []) { return marketRequest('/market/actions?' + new URLSearchParams({q:name,qp:JSON.stringify(args)}), {headers:{'x-valve-request-type':'queryAction'}}); }
  async function listingPage(offset) {
    const data = await marketQuery('QueryMyListings', [offset,50,{category:'active',bGetAllData:true}]);
    if (data?.eResult !== 1 || !Array.isArray(data.rgItems)) throw Error('无法读取挂单');
    return {items:data.rgItems.map(normalizeListing),total:data.cTotal,nextCursor:offset + data.rgItems.length < data.cTotal ? offset + data.rgItems.length : null};
  }
  // Native React rows carry activeListing. Read only: no React state mutation.
  function rowListing(element) {
    for (let node = element; node && node !== document.body; node = node.parentElement) {
      const key = Object.keys(node).find(k => k.startsWith('__reactFiber$'));
      let fiber = key && node[key];
      for (let i = 0; fiber && i < 25; i++, fiber = fiber.return) {
        const raw = fiber.memoizedProps?.activeListing;
        if (raw?.listing?.listingid) return normalizeListing(raw);
      }
    }
    return null;
  }
  function initActiveListings() {
    if (document.getElementById('sih-active-listings')) return;
    const host = document.createElement('div'); host.id = 'sih-active-listings';
    const root = host.attachShadow({mode:'open'});
    root.innerHTML = `<style>
      :host{position:fixed;right:12px;top:48px;z-index:1000;color:#e3eaf3;font:12px/1.4 system-ui}
      details{width:min(620px,94vw);background:#172331;border:1px solid #55718d;border-radius:6px;box-shadow:0 6px 20px #0008}
      summary{padding:7px;background:#22364b;cursor:grab;touch-action:none;user-select:none;font-weight:600}
      main{display:grid;grid-template-columns:minmax(0,1fr) 122px;gap:8px;padding:9px;max-height:80vh;overflow:auto}aside{border-left:1px solid #3a5065;padding-left:6px}
      input,button{font:inherit;background:#263b50;color:#fff;border:1px solid #68819a;border-radius:3px;padding:3px 5px}button{cursor:pointer}button:disabled{opacity:.45;cursor:default}
      input[type=text]{width:100px}input[type=number]{width:48px}label{display:inline-block;margin:4px 5px 4px 0}
      #name{overflow-wrap:anywhere;color:#8ed0ff}#quotes{display:flex;flex-direction:column;gap:2px}#quotes button{text-align:left;font-size:11px;padding:2px 5px}
      table{color:#e3eaf3;width:100%;border-collapse:collapse;font-size:11px}td,th{text-align:left;padding:4px;border-bottom:1px solid #3a5065}td:first-child{width:18px}.scroll{max-height:235px;overflow:auto;margin:6px 0}
      #status{color:#ffd17b;white-space:pre-wrap;margin-top:5px}#count{color:#8ed0ff;margin:6px 0}#purchase-ratio{color:#8ed0ff;font-size:10px;margin:2px 0 4px}#start{background:#286798}#cancel{background:#713b42;margin-left:4px}small{color:#b9cada}
    </style><details open><summary>Steam 挂单管理 · ${VERSION}</summary><main><section>
      <button id="overview" style="float:right">挂单总览</button><div id="name">点击挂单行选择商品（完整匹配）</div>
      <label>标红阈值 <input id="threshold" type="number" min="0" max="100" step="0.1" value="10"> %</label><br>
      <label>买家支付价 <input id="price" type="text" inputmode="decimal"></label><button id="reload" disabled>重新读取</button>
      <label>单件购买价 <input id="purchase-price" type="text" inputmode="decimal" placeholder="可选 2.00"></label>
      <div id="purchase-ratio" role="status">填写购买价后显示：购买价 ÷ 预览到手价。</div>
      <div id="count"></div><div class="scroll"><table><thead><tr><th></th><th>商品</th><th>原价</th><th>新价</th><th>状态</th></tr></thead><tbody id="rows"></tbody></table></div>
      <button id="start" disabled>确认批量改价</button><button id="cancel" disabled>一键下架已选挂单</button>
      <button id="cancel-all" hidden disabled style="border-color:#c37b77;color:#ffc4bf"></button>
      <div id="status" role="status"></div><small>降低价格可能需要手机确认。</small>
    </section><aside><div id="quotes">点选商品查看卖价</div></aside></main></details>
    <style>
      dialog{width:min(1380px,94vw);height:min(760px,86vh);padding:0;background:#14202d;color:inherit;font:inherit;border:1px solid #55718d;border-radius:8px}
      dialog::backdrop{background:#050b13b8}
      dialog[open]{display:grid;grid-template-rows:auto minmax(0,1fr)}
      header{display:flex;align-items:center;gap:12px;flex-wrap:wrap;padding:8px 14px;background:#22364b}
      header strong{font-size:15px}header #search{width:180px}#overview-close{margin-left:auto}
      #split{display:grid;grid-template-columns:minmax(0,1fr) min(46%,610px);min-height:0}
      #split>div{overflow:auto;border-right:1px solid #3a5065}
      dialog main{align-content:start;max-height:none;min-height:0}
      dialog #overview,dialog #reload,dialog #threshold-label,dialog #threshold-label+br{display:none}
      dialog #name{font-weight:600;margin:5px 0}
      #summary-table{font-size:12px;font-variant-numeric:tabular-nums}
      #summary-table th{position:sticky;top:0;background:#1d3043;white-space:nowrap;cursor:pointer}
      #summary-table :is(th,td){padding:9px 8px;width:auto}
      #summary-table th:not(:first-child),#groups td:not(.product){text-align:right;white-space:nowrap}
      #groups .shared{background:#192b3d;color:#e3eaf3;border-right:1px solid #3a5065;cursor:default}
      #groups tr{cursor:pointer}#groups tr:hover{background:#223d54}
      #groups tr.category{background:#223c53;color:#9cdaff;font-weight:600}
      #summary-table #groups .category td{padding:0;border-left:3px solid #68b7ea}
      #groups .category button{display:block;width:100%;padding:6px 9px;text-align:left;font:inherit;color:inherit;background:transparent;border:0}
      #groups .category button:hover{background:#2a4963}
      #groups .category button::before{content:'▸';display:inline-block;width:15px}
      #groups .category button[aria-expanded=true]::before{content:'▾'}
      #groups .red{color:#ff7979}#groups [aria-selected=true]{background:#254966;box-shadow:inset 3px 0 #72caff}
      #hint{padding:14px;color:#b9cada}
      @media(max-width:1050px){#split{grid-template-columns:1fr;grid-template-rows:45% 55%}}
    </style>
    <dialog id="overview-dialog" aria-label="挂单总览">
      <header><strong>挂单总览</strong><input id="search" type="search" placeholder="搜索商品名称">
        <label><input id="only-red" type="checkbox">只看标红</label>
        <label>标红阈值 <input id="limit" type="number" min="0" max="100" step="0.1" value="10"> %</label>
        <button id="refresh">刷新</button><button id="overview-close">关闭</button>
      </header>
      <div id="split"><div><table id="summary-table"><thead><tr>
        <th data-sort="name">商品名称</th><th data-sort="quantity">数量</th><th data-sort="askingCents">我的售价</th>
        <th data-sort="low">当前最低价</th><th data-sort="created">最早上架时间</th>
      </tr></thead><tbody id="groups"></tbody></table><div id="hint"></div></div></div>
    </dialog>`;
    document.body.append(host);
    const $ = id => root.getElementById(id);
    let selected = null, generation = 0, quoteGeneration = 0, rows = [], all = [], config = null, busy = false, loading = false, journalKey = '', cancelJournalKey = '', account = '';
    const settingsKey = 'sih:active-listings:threshold';
    try { const saved = localStorage.getItem(settingsKey); if (saved != null) {isOverpriced(1,1,Number(saved)); $('threshold').value = saved;} } catch {}
    const style = document.createElement('style');style.textContent = '.sih-overpriced,.sih-overpriced *{color:#ff5757!important}';document.head.append(style);
    function markRows() {
      const threshold = Number($('threshold').value);
      if (!Number.isFinite(threshold) || threshold < 0 || threshold > 100) return;
      document.querySelectorAll('[style*="nameblock"]').forEach(cell => {
        if (cell.style.getPropertyValue('--grid-column').trim() !== 'nameblock') return;
        const item = rowListing(cell);
        const red = !!item && listingApps.has(item.appid) && item.currency === 23 && isOverpriced(item.askingCents,item.usualCents,threshold);
        if (cell.classList.contains('sih-overpriced') !== red) cell.classList.toggle('sih-overpriced',red);
      });
    }
    $('threshold').oninput = () => {try {isOverpriced(1,1,Number($('threshold').value));localStorage.setItem(settingsKey,$('threshold').value);markRows();}catch(e){$('status').textContent=e.message}};
    let markTimer;
    new MutationObserver(() => {clearTimeout(markTimer);markTimer=setTimeout(markRows,50)}).observe(document.body,{childList:true,subtree:true});markRows();
    function records(key=journalKey) {const value=JSON.parse(localStorage.getItem(key)||'{}');if (!value || Array.isArray(value) || typeof value!=='object') throw Error('本机挂单记录损坏');return value;}
    // Overview keeps one product snapshot, but normal actions only see the chosen price.
    let productRows=[];
    function cancelTargets(allPrices) {
      return (allPrices ? productRows : rows).filter(r =>
        (allPrices || r.checked) && r.cancelable && !r.cancelBlocked);
    }
    function render() {
      for(const id of ['overview','overview-close','search','only-red','limit'])$(id).disabled=busy;
      $('refresh').disabled=busy;
      let q;try {if(config) q=quote(money($('price').value),'buyer',config)}catch{}
      const purchaseText=$('purchase-price').value.trim();let ratioText='填写购买价后显示：购买价 ÷ 预览到手价。';
      if(purchaseText){
        let cost;
        try{cost=/^0(?:\.0{1,2})?$/.test(purchaseText)?0:money(purchaseText)}catch{cost=null}
        if(cost==null)ratioText='购买价须为非负金额，最多两位小数。';
        else if(q?.seller>0){const ratio=cost/q.seller;ratioText=`单件购买价 ¥${format(cost)} ÷ 预览到手价 ¥${format(q.seller)} = ${ratio.toFixed(4)}（${(ratio*100).toFixed(2)}%）`}
        else ratioText='请先输入买家支付价并读取手续费，再计算比例。';
      }
      $('purchase-ratio').textContent=ratioText;
      $('rows').replaceChildren();let count=0;
      rows.forEach(row => {
        const tr=document.createElement('tr'),box=document.createElement('input');box.type='checkbox';box.checked=row.checked;box.disabled=busy||row.cancelBlocked;
        box.onchange=()=>{row.checked=box.checked;render()};
        const td=document.createElement('td');td.append(box);tr.append(td);
        const values=[row.name+(row.wear?' · 磨损值 '+row.wear:'')+(row.quantity>1?' · 堆叠 ×'+row.quantity:''),row.askingCents? '¥'+format(row.askingCents):'—',q?'¥'+format(q.buyer):'—',row.message||(q?.buyer===row.askingCents?'同价跳过':row.blocked?'暂不可改价':row.cancelable?'待处理':'不可下架')];
        values.forEach(text=>{const cell=document.createElement('td');cell.textContent=text;tr.append(cell)});$('rows').append(tr);
        if(row.checked&&!row.blocked&&q&&q.buyer!==row.askingCents)count++;
      });
      const cancelCount=cancelTargets(false).length;
      const across=$('cancel-all'), targets=cancelTargets(true);
      const unchecked=rows.some(r=>r.cancelable&&!r.cancelBlocked&&!r.checked);
      across.hidden=!activeGroup||new Set(targets.map(r=>r.askingCents)).size<2;
      across.disabled=busy||loading||across.hidden||unchecked;
      across.textContent=`下架同商品全部价格（${targets.length} 条）`;
      across.title=unchecked?'请先勾选当前价格下所有可下架挂单':'包含筛选隐藏的同款挂单，点击立即下架';
      $('count').textContent=selected?`全部挂单 ${all.length} 件；完整匹配 ${rows.length} 条；将改价 ${count} 件；可下架 ${cancelCount} 条挂单`+(q?.adjusted?`；可用买家价 ¥${format(q.buyer)}`:''):'';
      $('start').disabled=busy||loading||!count;$('cancel').disabled=busy||loading||!cancelCount;$('price').disabled=busy;$('purchase-price').disabled=busy;$('reload').disabled=busy||loading||!selected;
    }
    async function loadSelection(item, force=false, group=null) {
      if(busy)return;
      let key;try{key=listingKey(item)}catch(e){$('status').textContent=e.message;return}
      if(!force&&selected&&listingKey(selected)===key&&activeGroup?.key===group?.key)return;
      activeGroup=group;
      productRows=[];
      const changed=!selected||listingKey(selected)!==key, token=++generation;
      selected=item;rows=[];all=[];config=null;loading=true;$('name').textContent=item.name+(group?' · 原价 ¥'+format(group.askingCents):'');$('status').textContent='正在读取全部分页…';render();
      if(changed) loadQuotes(item,++quoteGeneration);
      try {
        const snapshot=group ? overviewItems : await collectListings(listingPage);
        const billing=await marketQuery('QueryUserBillingInfo');
        if(!billing?.success||!billing.account_name)throw Error('请登录 Steam');
        const fees=await marketQuery('QueryFeeStructure',[item.appid,23]);
        const fee=feeConfig(fees,billing.wallet_info);
        if(token!==generation)return;
        const matched=snapshot.filter(x=>x.appid===item.appid&&x.marketHash===item.marketHash);
        if(matched.some(x=>x.owner!==item.owner||x.currency!==23)||!item.owner)throw Error('账户或币种不匹配，请刷新页面');
        account=billing.account_name;journalKey='sih:repricing:v1:'+item.owner;cancelJournalKey='sih:cancellation:v1:'+item.owner;
        const journal=records(),cancelJournal=records(cancelJournalKey);let reconciled=false;
        matched.forEach(x=>{const r=journal[x.id];if(r&&['updated','pending'].includes(r.status)&&!x.blocked&&r.newBuyerCents===x.askingCents){delete journal[x.id];reconciled=true}});
        if(reconciled)localStorage.setItem(journalKey,JSON.stringify(journal));
        all=snapshot;config=fee;
        productRows=matched.map(x=>({...x,blocked:x.blocked||!!journal[x.id]||!!cancelJournal[x.id],cancelBlocked:!x.cancelable||!!cancelJournal[x.id],checked:x.cancelable&&!cancelJournal[x.id]||!x.blocked&&!journal[x.id]&&!cancelJournal[x.id],message:cancelJournal[x.id]?.message||journal[x.id]?.message||''}));
        rows=group?productRows.filter(x=>group.ids.has(x.id)):productRows;
        $('status').textContent='读取完成，核对新价后点击确认批量改价。';
      }catch(e){if(token===generation)$('status').textContent=e.message}
      finally{if(token===generation){loading=false;render()}}
    }
    async function loadQuotes(item,token) {
      $('quotes').textContent='读取报价…';
      try {
        const data=await marketRequest('/market/orderbook?'+new URLSearchParams({q:'Load',qp:JSON.stringify([item.appid,item.marketHash])}),{headers:{'x-valve-request-type':'queryAction'}});
        const book=data?.data;
        if(!data?.success||Number(book?.eCurrency)!==23||!Array.isArray(book.rgCompactSellOrders))throw Error('人民币报价暂不可用');
        if(token!==quoteGeneration)return;
        $('quotes').replaceChildren();const title=document.createElement('small');title.textContent='最低卖价';$('quotes').append(title);
        const orders=book.rgCompactSellOrders;
        for(let i=0;i<Math.min(24,orders.length);i+=2){if(!Number.isSafeInteger(orders[i])||orders[i]<=0||!Number.isSafeInteger(orders[i+1])||orders[i+1]<=0)throw Error('报价数据不完整');const b=document.createElement('button');b.textContent=`¥${format(orders[i])} ×${orders[i+1]}`;b.onclick=()=>{if(!busy){$('price').value=format(orders[i]);render()}};$('quotes').append(b)}
        if(!orders.length)$('quotes').textContent='暂无卖单';
      }catch(e){if(token===quoteGeneration)$('quotes').textContent=e.message+'，可手动填价；切换商品后重试'}
    }
    document.addEventListener('click',e=>{
      if(e.composedPath().includes(host))return;
      const item=rowListing(e.target);if(!item)return;
      if(e.target.closest('button,input,select,[role="button"]'))return;
      const productLink=e.target.closest('a[href*="/market/listings/"]');
      if(productLink){e.preventDefault();e.stopPropagation();loadSelection(item);return}
      if(!e.target.closest('a'))loadSelection(item);
    },true);
    $('reload').onclick=()=>{if(selected)loadSelection(selected,true,activeGroup)};$('price').oninput=render;$('purchase-price').oninput=render;
    // Overview uses the list snapshot. Only selecting a product loads its order book.
    const dialog = $('overview-dialog'), actions = root.querySelector('main');
    $('threshold').parentElement.id='threshold-label';
    let overviewItems=[], groups=[], activeGroup=null, sortField='', direction=1, revision=0;
    const collapsedApps=new Set();
    const limitKey='sih:overview:threshold';
    try { $('limit').value=localStorage.getItem(limitKey) || '10'; } catch {}
    function clearSelection() {
      generation++; quoteGeneration++;
      selected=activeGroup=config=null;
      productRows=[];
      rows=[]; all=[]; loading=false;
      $('price').value=$('purchase-price').value=$('status').textContent='';
      $('name').textContent='点击挂单行选择商品（完整匹配）';
      $('quotes').textContent='点选商品查看卖价';
      render();
    }
    function drawGroups() {
      const threshold=$('limit').value && $('limit').validity.valid ? $('limit').valueAsNumber : 10;
      const query=$('search').value.trim().toLowerCase();
      const red=g=>isOverpriced(g.askingCents,g.low,threshold);
      const visible=groups.filter(g=>(!$('only-red').checked||red(g)) &&
        (g.name+' '+g.marketHash).toLowerCase().includes(query));
      visible.sort((a,b)=>{
        if(a.appid!==b.appid)return categoryOrder.indexOf(a.appid)-categoryOrder.indexOf(b.appid);
        if(!sortField)return Number(red(b))-Number(red(a));
        const x=a[sortField],y=b[sortField];
        if(x==null||y==null)return Number(x==null)-Number(y==null);
        return direction*(sortField==='name'?x.localeCompare(y,'zh-CN'):x-y);
      });
      if(!busy&&activeGroup&&!visible.includes(activeGroup))clearSelection();
      const body=$('groups');
      body.replaceChildren();
      $('hint').hidden=!!visible.length;
      $('hint').textContent='无匹配挂单';
      const price=n=>n?'¥'+format(n):'—';
      // First visible price determines product order. Retain the sort within each product.
      const products=new Map();
      for(const g of visible){
        const key=JSON.stringify([g.owner,g.appid,g.marketHash||g.id,g.currency]);
        if(!products.has(key))products.set(key,[]);
        products.get(key).push(g);
      }
      let currentApp;
      for(const prices of products.values())for(const g of prices){
        if(currentApp!==g.appid){
          currentApp=g.appid;
          const heading=body.insertRow();
          heading.className='category';
          const label=heading.insertCell();
          label.colSpan=5;
          const appid=currentApp, toggle=document.createElement('button');
          toggle.type='button';
          toggle.textContent=listingApps.get(appid);
          toggle.dataset.appid=String(appid);
          toggle.setAttribute('aria-expanded',String(!collapsedApps.has(appid)));
          label.append(toggle);
          heading.onclick=()=>{
            if(busy)return;
            if(collapsedApps.has(appid))collapsedApps.delete(appid);
            else{
              collapsedApps.add(appid);
              if(activeGroup?.appid===appid)clearSelection();
            }
            drawGroups();
            body.querySelector('[data-appid="'+appid+'"]')?.focus({preventScroll:true});
          };
        }
        if(collapsedApps.has(currentApp))continue;
        const tr=body.insertRow();
        if(red(g))tr.className='red';
        tr.setAttribute('aria-selected',String(activeGroup===g));
        if(g===prices[0]){
          const name=tr.insertCell();
          name.textContent=g.name||g.marketHash;
          name.rowSpan=prices.length;
          name.className=prices.length>1?'product shared':'product';
          if(prices.length>1)name.onclick=e=>e.stopPropagation();
        }
        const date=g.created?new Date(g.created*1000).toLocaleString('sv-SE').slice(0,16):'—';
        for(const value of [g.quantity,price(g.askingCents),price(g.low),date])
          tr.insertCell().textContent=value;
        tr.onclick=()=>{
          if(busy||!g.askingCents)return;
          if(activeGroup!==g){
            $('price').value='';
            if(activeGroup?.marketHash!==g.marketHash||activeGroup?.appid!==g.appid)$('purchase-price').value='';
          }
          loadSelection(g,false,g);
          body.querySelector('[aria-selected=true]')?.setAttribute('aria-selected','false');
          tr.setAttribute('aria-selected','true');
        };
      }
    }
    async function refreshOverview(){
      if(busy)return;
      const token=++revision;
      clearSelection();
      groups=[]; overviewItems=[]; $('groups').replaceChildren();
      $('hint').hidden=false; $('hint').textContent='正在读取全部分页…';
      $('refresh').disabled=true;
      try{
        const items=await collectListings(listingPage);
        if(token!==revision)return;
        overviewItems=items.filter(x=>listingApps.has(x.appid)&&x.currency===23);
        // Localized Steam names may be shared by cards from different games.
        const names=new Map(), ambiguous=new Set();
        for(const item of overviewItems){
          if(item.appid!==753 || !item.name || !item.marketHash)continue;
          if(names.has(item.name)&&names.get(item.name)!==item.marketHash)ambiguous.add(item.name);
          names.set(item.name,item.marketHash);
        }
        for(const item of overviewItems){
          if(item.appid===753 && ambiguous.has(item.name) && item.marketHash){
            item.name=item.marketHash.includes(item.name)?item.marketHash:item.name+' · '+item.marketHash;
          }
        }
        groups=groupListings(overviewItems);
        drawGroups();
      }catch(e){if(token===revision)$('hint').textContent=e.message}
      finally{if(token===revision)$('refresh').disabled=false}
    }
    $('overview').onclick=()=>{
      if(busy)return;
      $('split').append(actions);
      dialog.showModal();
      refreshOverview();
    };
    function closeOverview(){
      if(busy)return;
      revision++;
      dialog.close();
      root.querySelector('details').append(actions);
      clearSelection();
    }
    dialog.oncancel=e=>{e.preventDefault();closeOverview()};
    $('overview-close').onclick=closeOverview;
    $('refresh').onclick=refreshOverview;
    $('search').oninput=$('only-red').onchange=()=>{if(!$('refresh').disabled)drawGroups()};
    $('limit').oninput=()=>{
      if($('limit').value&&$('limit').validity.valid){
        try{localStorage.setItem(limitKey,$('limit').value)}catch{}
      }
      if(!$('refresh').disabled)drawGroups();
    };
    const headings=dialog.querySelectorAll('[data-sort]');
    for(const th of headings){
      th.dataset.label=th.textContent;
      th.onclick=()=>{
        if($('refresh').disabled)return;
        direction=sortField===th.dataset.sort?-direction:1;
        sortField=th.dataset.sort;
        for(const h of headings)h.textContent=h.dataset.label+(h===th?(direction===1?' ↑':' ↓'):'');
        drawGroups();
      };
    }
    // Freeze the preview, acquire an origin-wide lock, then revalidate each item.
    $('start').onclick=async()=>{
      if(busy||loading||$('start').disabled)return;
      busy=true;render();$('status').textContent='正在检查挂单…';
      try {
        if(!navigator.locks)throw Error('浏览器不支持并发保护');
        const q=quote(money($('price').value),'buyer',config);
        const plan=rows.filter(x=>x.checked&&!x.blocked&&x.askingCents!==q.buyer).map(x=>Object.freeze({listingId:x.id,appid:x.appid,marketHash:x.marketHash,owner:x.owner,oldBuyerCents:x.askingCents,newBuyerCents:q.buyer,sellerCents:q.seller}));
        await navigator.locks.request('sih:active-listings:'+selected.owner,{mode:'exclusive',ifAvailable:true},async lock=>{
          if(!lock)throw Error('另一个标签页正在改价');
          const billing=await marketQuery('QueryUserBillingInfo');
          if(billing?.account_name!==account||Number(billing?.wallet_info?.wallet_currency)!==23)throw Error('账户或币种发生变化');
          const freshConfig=feeConfig(await marketQuery('QueryFeeStructure',[selected.appid,23]),billing.wallet_info);
          if(quote(q.buyer,'buyer',freshConfig).seller!==q.seller)throw Error('手续费发生变化，请重新读取');
          const snapshot=await collectListings(listingPage);
          const validate=(x,current)=>{if(!current||current.owner!==x.owner||current.appid!==x.appid||current.marketHash!==x.marketHash||current.askingCents!==x.oldBuyerCents||current.currency!==23||current.blocked)throw Error('挂单已变化，请重新读取')};
          plan.forEach(x=>validate(x,snapshot.find(r=>r.id===x.listingId)));
          await runReprice(plan,{
            validate:async x=>{const index=snapshot.findIndex(r=>r.id===x.listingId);const live=await listingPage(Math.floor(index/50)*50);validate(x,live.items.find(r=>r.id===x.listingId))},
            read:id=>records(cancelJournalKey)[id]||records()[id],
            write:(x,result)=>{const journal=records();journal[x.listingId]={...result,newBuyerCents:x.newBuyerCents,oldBuyerCents:x.oldBuyerCents,time:Date.now()};localStorage.setItem(journalKey,JSON.stringify(journal))},
            submit:x=>marketRequest('/market/actions',{method:'POST',headers:{'x-valve-request-type':'mutationAction','Content-Type':'application/json; charset=utf-8'},body:JSON.stringify({m:'UpdateSellListingPrice',mp:[x.listingId,x.sellerCents,2023]})}),
            update:(x,result)=>{const row=rows.find(r=>r.id===x.listingId);row.message=result.message;row.blocked=true;row.checked=false;render()},
            delay:()=>new Promise(r=>setTimeout(r,1500))
          });
          $('status').textContent='改价队列处理完成；待确认的挂单请在 Steam 中确认。';
        });
      }catch(e){$('status').textContent='已停止：'+e.message}
      finally{busy=false;rows.forEach(r=>{r.blocked=true;r.checked=false});render()}
    };
    $('cancel').onclick=()=>cancelListings(false);
    $('cancel-all').onclick=()=>cancelListings(true);
    async function cancelListings(allPrices){
      if(busy||loading||$(allPrices?'cancel-all':'cancel').disabled)return;
      const plan=cancelTargets(allPrices).map(x=>Object.freeze({listingId:x.id,appid:x.appid,marketHash:x.marketHash,owner:x.owner,oldBuyerCents:x.askingCents,quantity:x.quantity}));
      if(!plan.length)return;
      busy=true;render();$('status').textContent=`正在检查并下架 ${plan.length} 件挂单…`;
      try{
        if(!navigator.locks)throw Error('浏览器不支持并发保护');
        await navigator.locks.request('sih:active-listings:'+selected.owner,{mode:'exclusive',ifAvailable:true},async lock=>{
          if(!lock)throw Error('另一个标签页正在处理挂单');
          const billing=await marketQuery('QueryUserBillingInfo');
          if(billing?.account_name!==account)throw Error('Steam 账户发生变化');
          const snapshot=await collectListings(listingPage);
          const validate=(x,current)=>{if(!current||!current.cancelable||current.askingCents!==x.oldBuyerCents||current.quantity!==x.quantity||current.currency!==23||current.owner!==x.owner||current.appid!==x.appid||current.marketHash!==x.marketHash)throw Error('挂单已变化，请重新读取')};
          const previous=records(cancelJournalKey);
          for(const x of plan){
            validate(x,snapshot.find(r=>r.id===x.listingId));
            if(previous[x.listingId])throw Error('已有下架记录，请刷新挂单');
          }
          let completed=0;
          await runCancel(plan,{
            validate:async x=>validate(x,snapshot.find(r=>r.id===x.listingId)),
            read:id=>records(cancelJournalKey)[id],
            write:(x,result)=>{const journal=records(cancelJournalKey);journal[x.listingId]={...result,time:Date.now()};localStorage.setItem(cancelJournalKey,JSON.stringify(journal))},
            submit:x=>marketRequest('/market/actions',{method:'POST',headers:{'x-valve-request-type':'mutationAction','Content-Type':'application/json; charset=utf-8'},body:JSON.stringify({m:'CancelSellListing',mp:[x.listingId]})}),
            update:(x,result)=>{
              const row=productRows.find(r=>r.id===x.listingId);
              row.message=result.message;row.cancelBlocked=true;row.blocked=true;row.checked=false;
              if(result.status==='cancelled')$('status').textContent=`已下架 ${++completed}/${plan.length} 条`;
              render();
            },
            delay:()=>new Promise(r=>setTimeout(r,1500))
          });
          $('status').textContent='已完成下架；如 Steam 页面仍显示挂单，请刷新核对。';
        });
      }catch(e){$('status').textContent='已停止：'+e.message}
      finally{busy=false;render()}
    };
    // Dragging stays local to this panel; native page interaction is untouched.
    const handle=root.querySelector('summary');let drag=null,moved=false;
    handle.onpointerdown=e=>{if(e.button!==0)return;const r=host.getBoundingClientRect();drag={id:e.pointerId,x:e.clientX,y:e.clientY,left:r.left,top:r.top};moved=false;handle.setPointerCapture(e.pointerId)};
    handle.onpointermove=e=>{if(!drag)return;const dx=e.clientX-drag.x,dy=e.clientY-drag.y;if(Math.abs(dx)+Math.abs(dy)>4)moved=true;if(moved){host.style.right='auto';host.style.left=Math.max(0,Math.min(innerWidth-handle.offsetWidth,drag.left+dx))+'px';host.style.top=Math.max(0,Math.min(innerHeight-30,drag.top+dy))+'px'}};
    handle.onpointerup=()=>{drag=null};handle.onpointercancel=()=>{drag=null};handle.onclick=e=>{if(moved){e.preventDefault();moved=false}};
  }

  // Inventory page: existing scanning, quotes and selling UI.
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
  </style><details open><summary class="panel-title" title="拖动调整位置，点击折叠或展开">Steam 社区 / Dota 2 / CS2 批量出售助手 · ${VERSION}</summary><main><div>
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
    <details id="scan-details"><summary>库存读取统计（点击展开）</summary><div id="message" role="status">选择 Steam、Dota 2 或 CS2 库存，填写名称和买家支付价后读取全部库存。支持 * 和 ? 通配符。</div></details>
    <div class="scroll"><table><thead><tr><th>选择</th><th>物品</th><th>买家支付</th><th>你收到</th><th>状态</th></tr></thead><tbody id="rows"></tbody></table></div>
    <p id="total"></p>
    <button id="start" class="primary" disabled>确认批量上架</button>
    <button id="stop" type="button" hidden>停止批量上架</button>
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
  // Steam community items use context 6, including cards from other games.
  function saleInventory(view) {
    const appid = Number(view?.appid);
    const target = appid === 753 ? '6' : [570,730].includes(appid) ? '2' : null;
    if (!target) return null;
    const inv = String(view.contextid) === '0' ? view.m_rgChildInventories?.[target] : view;
    return Number(inv?.appid) === appid && String(inv.contextid) === target ? inv : null;
  }
  // Inventory browsing only. Keep Steam's own pages, asset amounts and sale preview intact.
  function installStackView() {
    const native = document.getElementById('inventories');
    if (!native || document.getElementById('sih-stack-toggle')) return;
    const bar = document.createElement('div');
    bar.id = 'sih-stack';
    bar.innerHTML = `<style>
      #sih-stack{margin:0 0 6px;color:#c6d4df;font:12px/1.4 system-ui}
      #sih-stack button{cursor:pointer;color:inherit;background:#263d52;border:1px solid #48627c;border-radius:3px;padding:4px 10px;font:inherit}
      #sih-stack button:hover,#sih-stack button[aria-pressed=true]{color:white;background:#286798}
      #sih-stack button:disabled{opacity:.45;cursor:default}
      #sih-stack #sih-stack-grid:not(:empty){display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:5px;padding:6px 4px;background:#101316}
      #sih-stack #sih-stack-grid button{position:relative;aspect-ratio:1;min-width:0;padding:0;background:#29313a;border-radius:0}
      #sih-stack-grid img{display:block;width:100%;height:100%;object-fit:contain}
      #sih-stack-grid span{position:absolute;right:2px;bottom:2px;background:#081521ed;color:#fff;font-weight:bold;padding:1px 5px;border-radius:3px}
      #sih-stack-grid button:is(:hover,.chosen){outline:2px solid #77caff;outline-offset:-2px}
      #sih-stack-nav{float:right}#sih-stack-nav span,#sih-stack-msg{padding:0 8px}
      #sih-stack.open ~ #inventories,#sih-stack.open ~ #inventory_pagecontrols{display:none!important}
    </style><div id="sih-stack-nav" hidden><button type="button" aria-label="上一页">‹</button><span></span><button id="sih-stack-next" type="button" aria-label="下一页">›</button></div>
    <button id="sih-stack-toggle" type="button" aria-pressed="false">堆叠显示</button><span id="sih-stack-msg"></span><div id="sih-stack-grid"></div>`;
    native.before(bar);
    const toggle = bar.querySelector('#sih-stack-toggle'), grid = bar.querySelector('#sih-stack-grid');
    const nav = bar.querySelector('#sih-stack-nav'), msg = bar.querySelector('#sih-stack-msg');
    const prev = nav.firstElementChild, next = nav.lastElementChild;
    let view, inv, groups = [], index = 0, revision = 0, signature = '';
    const filterKey = () => JSON.stringify([page.Filter?.strLastFilter,page.Filter?.rgCurrentTags,inv?.m_cItems]);
    function reset(message = '') {
      revision++;
      bar.classList.remove('open');
      toggle.setAttribute('aria-pressed','false');
      nav.hidden = true;
      msg.textContent = message;
      grid.replaceChildren();
      groups = [];
    }
    function drawPage() {
      const size = Number(page.INVENTORY_PAGE_ITEMS) || 25;
      const pages = Math.ceil(groups.length / size);
      nav.hidden = pages < 2;
      prev.disabled = index === 0;
      next.disabled = index + 1 >= pages;
      nav.querySelector('span').textContent = `${index+1} / ${pages}`;
      msg.textContent = groups.length ? '' : '没有匹配物品';
      grid.replaceChildren();
      for (const {asset,count} of groups.slice(index*size,(index+1)*size)) {
        const tile = document.createElement('button'), img = document.createElement('img');
        const element = asset.element;
        const url = page.$J?.(element)?.data('lazyLoadImage') || element?.querySelector('img')?.src;
        tile.type = 'button';
        tile.title = inventoryLabel(asset,inv.appid) || asset.description.market_hash_name || '';
        tile.style.borderColor = element?.style.borderColor || '#536276';
        img.alt = tile.title;
        if (url) img.src = url;
        tile.append(img);
        if (count > 1) {
          const badge = document.createElement('span');
          badge.textContent = '×' + count;
          tile.append(badge);
        }
        tile.classList.toggle('chosen',view.selectedItem === asset);
        tile.onclick = () => {
          if (page.g_ActiveInventory !== view || saleInventory(view) !== inv) return reset();
          inv.SelectItem(null,element,asset,true);
          grid.querySelector('.chosen')?.classList.remove('chosen');
          tile.classList.add('chosen');
          syncSelection();
        };
        grid.append(tile);
      }
    }
    function regroup() {
      const byName = new Map();
      for (const holder of inv.m_rgItemElements) {
        const node = holder?.[0], asset = node?.rgItem;
        if (!asset?.description || node.filtered) continue;
        const key = asset.description.market_hash_name || asset;
        if (!byName.has(key)) byName.set(key,{asset,count:0});
        const group = byName.get(key);
        group.count += Number(asset.amount) || 1;
        if (view.selectedItem === asset) group.asset = asset;
      }
      signature = filterKey();
      groups = Array.from(byName.values());
      index = 0;
      drawPage();
    }
    function syncView() {
      const current = page.g_ActiveInventory, child = saleInventory(current);
      const changed = current !== view || child !== inv;
      if (changed) {
        reset();
        view = current;
        inv = child;
      }
      bar.hidden = !inv || inv.m_owner !== page.UserYou;
      if (changed && !bar.hidden && [570,730].includes(Number(inv.appid))) openStack(true);
      if (bar.classList.contains('open') && signature !== filterKey()) regroup();
    }
    prev.onclick = () => { index--; drawPage(); };
    next.onclick = () => { index++; drawPage(); };
    function selectTradable() {
      // Steam builds the checkboxes on demand, on the active (possibly app-wide) view.
      if (!document.querySelector('#filter_options.filter_expanded')) page.ShowTagFilters?.();
      const box = view.getTagContainer?.()?.querySelector('input[tag_name="tradable"]');
      if (box && !box.checked) box.click();
    }
    async function openStack(defaults) {
      const token = ++revision;
      toggle.setAttribute('aria-pressed','true');
      msg.textContent = '正在加载全部库存…';
      try {
        await Promise.resolve((defaults ? view : inv).LoadCompleteInventory());
        if (token !== revision) return;
        if (page.g_ActiveInventory !== view || saleInventory(view) !== inv) return reset();
        if (defaults) selectTradable();
        regroup();
        bar.classList.add('open');
      } catch { if (token === revision) reset('库存加载失败，请重试'); }
    }
    toggle.onclick = () => {
      syncView();
      if (bar.hidden || toggle.getAttribute('aria-pressed') === 'true') return reset();
      openStack(false);
    };
    syncView();
    window.setInterval(syncView,300);
  }
  function active() {
    const view = page.g_ActiveInventory, wallet = page.g_rgWalletInfo;
    const inv = saleInventory(view);
    if (!inv) throw Error('请先选择 Steam 社区物品、Dota 2 或 CS2 库存');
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
        const exact = selectedHash && (start.appid === 730 || start.appid === 753);
        if (exact ? a.description.market_hash_name !== selectedHash : !wildcard(inventoryLabel(a, start.appid), pattern)) { counts.nameMismatch++; return false; }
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
    const stop = $('stop');
    let stopped = false;
    stop.hidden = false;
    stop.disabled = false;
    stop.onclick = () => {
      stopped = true;
      stop.disabled = true;
      say('正在停止，已发出的请求将等待 Steam 返回结果。');
    };
    try {
      if (!navigator.locks) throw Error('浏览器缺少多标签页互斥支持，无法开始');
      await navigator.locks.request('d2-bulk-helper:' + ctx.owner, { ifAvailable: true }, async lock => {
        if (!lock) throw Error('另一个标签页正在批量上架');
        const now = active();
        if (now.owner !== ctx.owner) throw Error('登录账户已变化');
        if (now.appid !== ctx.appid || now.contextid !== ctx.contextid) throw Error('当前游戏库存已切换，请重新读取');
        if (JSON.stringify(await fees(now.wallet, now.appid)) !== ctx.signature) throw Error('手续费规则已变化，请重新生成预览');
        await runQueue(plan, {
          stopped: () => stopped,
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
        if (stopped) say(`已手动停止，已发送 ${submitted}/${plan.length} 件。继续前请重新读取库存与手续费。`);
        else say('队列处理完成；已有待确认挂单的物品已跳过。请核对市场挂单及 Steam 手机确认列表。');
      });
    } catch (e) { say('已停止：' + e.message + '\n核对后点击“读取库存与手续费”，重新预览剩余物品。'); }
    finally {
      stop.hidden = true;
      stop.onclick = null;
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
    const view = page.g_ActiveInventory, inv = saleInventory(view);
    const item = view?.selectedItem || inv?.selectedItem;
    const supported = inv && (item?.contextid == null || String(item.contextid) === String(inv.contextid));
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
    selectedHash = key ? hash || '' : '';
    $('quotes').style.display = '';
    ++quoteRequest;
    $('quotes').replaceChildren();
    invalidate();
    if (!key) {
      if (force) $('quotes').textContent = '请先在库存中选择物品';
      return;
    }
    $('pattern').value = name;
    if (Number(view.appid) === 753 && Number(item.description.marketable) !== 1) {
      $('quotes').textContent = '该物品不可在市场出售';
      return;
    }
    void showQuotes(view.appid, hash, name);
  }
  function safe(fn) { return () => Promise.resolve().then(fn).catch(e => say(e.message)); }
  $('scan').onclick = safe(scan); $('start').onclick = safe(startQueue);
  $('current').onclick = safe(() => syncSelection(true));
  $('pattern').addEventListener('input', () => { selectedHash = ''; $('quotes').style.display = 'none'; });
  window.setInterval(syncSelection, 300);
  installStackView();
  syncSelection();
  $('purchase-price').addEventListener('input', updatePurchaseRatio);
  $('settings').querySelectorAll('input,select').forEach(e => e.addEventListener('input', invalidate));
  window.addEventListener('storage', e => {
    if (!busy && context && e.key === storageKey(context.owner)) { invalidate(); say('其他标签页更新了提交记录，请重新读取库存。'); }
  });
  window.addEventListener('beforeunload', e => { if (busy) { e.preventDefault(); e.returnValue = ''; } });
  updateTotals();
})();

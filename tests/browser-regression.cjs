// Isolated browser UI regression. Creates and closes about:blank tabs only.
// All account data, storage, confirmations and HTTP responses are fixtures.
// Does not attach to the Steam tab or send any Steam requests.
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const endpoint = process.env.STEAM_HELPER_CDP || 'http://127.0.0.1:9223';
const source = fs.readFileSync(path.join(__dirname, '..', 'steam-inventory-helper.user.js'), 'utf8');
async function connection(url) {
  const ws = new WebSocket(url);
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
  let serial = 0;
  const pending = new Map();
  ws.onmessage = event => {
    const response = JSON.parse(event.data), entry = pending.get(response.id);
    if (!entry) return;
    pending.delete(response.id); clearTimeout(entry.timer);
    if (response.error) entry.reject(Error(response.error.message)); else entry.resolve(response.result);
  };
  return {
    send(method, params = {}) {
      return new Promise((resolve, reject) => {
        const id = ++serial;
        const timer = setTimeout(() => { pending.delete(id); reject(Error('CDP timeout: ' + method)); }, 15000);
        pending.set(id, { resolve, reject, timer }); ws.send(JSON.stringify({ id, method, params }));
      });
    }, close: () => ws.close()
  };
}
function fixture(scenario) {
  return `(async () => {
    const scenario = ${JSON.stringify(scenario)};
    const message = '您已上架该物品并正等待确认。请确认或撤下现有的上架物品。';
    const values = new Map();
    const localStorage = { getItem: k => values.get(k) || null, setItem: (k, v) => values.set(k, v) };
    const storageKey = 'd2-bulk-helper:v1:journal:fixture';
    if (scenario === 'legacy' || scenario === 'unlock') localStorage.setItem(storageKey, JSON.stringify({'570_2_101':{name:'Fixture item',status:'unknown',message,buyer:362,seller:316}}));
    if (scenario === 'unlock') {
      const records = JSON.parse(localStorage.getItem(storageKey));
      records['730_2_999'] = {name:'CS2 fixture',status:'pending'};
      localStorage.setItem(storageKey, JSON.stringify(records));
    }
    const owner = {}, assets = Object.fromEntries(['101','102','103'].map(assetid => [assetid,{assetid,amount:'1',description:{marketable:1,name:'Fixture item',market_hash_name:'Fixture item'}}]));
    const steam = scenario === 'steam' || scenario === 'steam-all';
    const appid = steam ? 753 : scenario === 'cs2' ? 730 : 570;
    const hash = steam ? '123-Fixture item' : 'Fixture item';
    const inv = {appid,contextid:'2',m_steamid:'fixture',m_owner:owner,m_rgAssets:assets,m_iCurrentPage:0,LoadCompleteInventory:async()=>{},GetPageItems:()=>Object.values(assets).map(rgItem=>[{rgItem}])};
    const unsafeWindow = {g_ActiveInventory:scenario === 'cs2' ? {appid,contextid:0,m_rgChildInventories:{2:inv},selectedItem:assets['101']} : inv,UserYou:owner,g_steamID:'fixture',g_sessionID:'test-only',g_bMarketAllowed:true,g_rgWalletInfo:{wallet_currency:23,wallet_market_minimum:7,wallet_currency_increment:1,wallet_trade_max_balance:1260000}};
    const requests = [];
    if(scenario==='grid'){
      document.body.innerHTML='<div id="inventories"></div><div id="inventory_pagecontrols"></div>';
      assets['102'].description.market_hash_name='Other version';
      inv.m_rgItemElements=Object.values(assets).map(a=>{
        a.element=document.createElement('div');
        a.element.innerHTML='<img src="data:,">';
        return [{rgItem:a}];
      });
      unsafeWindow.INVENTORY_PAGE_ITEMS=1;
      inv.SelectItem=(_,el,a)=>{if(el===a.element)inv.selectedItem=a};
      unsafeWindow.Filter={strLastFilter:'',rgCurrentTags:{}};
      const tags=document.createElement('div');
      document.body.append(tags);
      inv.getTagContainer=()=>tags;
      unsafeWindow.ShowTagFilters=()=>{
        tags.innerHTML='<input type="checkbox" tag_name="tradable">';
        tags.firstChild.onchange=()=>{
          const on=tags.firstChild.checked;
          unsafeWindow.Filter.rgCurrentTags=on?{misc:['tradable']}:{};
          inv.m_rgItemElements[1][0].filtered=on;
        };
      };
    }
    if (steam) {
      inv.contextid='6';
      for(const a of Object.values(assets)) {
        a.contextid='6';a.description.market_hash_name=hash;a.description.market_fee_app=123;
      }
      for(const [id,other] of [['104','456-Fixture item'],['105',hash+' (Foil)'],['106',hash],['107',hash]])
        assets[id]={assetid:id,amount:id==='106'?'2':'1',description:{marketable:id==='107'?0:1,name:'Fixture item',market_hash_name:other}};
      inv.selectedItem=assets['101'];
      if(scenario==='steam-all')unsafeWindow.g_ActiveInventory={appid,contextid:0,m_rgChildInventories:{6:inv},selectedItem:inv.selectedItem};
    }
    const fetch = async (url, options) => {
      if (url === '/market/listings/730/Fixture%20item') {
        const book = {eCurrency:1,rgCompactSellOrders:[50,99]};
        const queries = [{queryKey:['market','orderbook',730,'Fixture item'],state:{data:book}}];
        const payload = {renderContext:{queryData:JSON.stringify({queries})}};
        return {ok:true,text:async()=>'<script id="valve-ssr-data">'+JSON.stringify(payload)+'</script>'};
      }
      if (url.startsWith('/market/orderbook?')) {
        const params = new URLSearchParams(url.split('?')[1]);
        if (params.get('q') !== 'Load' || params.get('qp') !== JSON.stringify([appid,hash])
            || options.headers['x-valve-request-type'] !== 'queryAction') throw Error('Incorrect order book request');
        return {ok:true,json:async()=>({data:{success:true,data:{eCurrency:23,rgCompactSellOrders:[362,4,363,2]}}})};
      }
      if (url === '/market/ajaxfeestructure/?appid=' + appid) return {ok:true,json:async()=>({success:1,steam_fee:{ecurrency:23,fee_rate:.05,fee_cap:0},publisher_fee:{ecurrency:23,fee_rate:.100000001490116119,fee_cap:0}})};
      if (url !== '/market/sellitem/' || options.method !== 'POST') throw Error('Unexpected fixture request');
      const id = options.body.get('assetid'); requests.push(id);
      if (scenario==='stop-flight') await new Promise(r=>setTimeout(r,200));
      if (options.body.get('appid') !== String(appid) || options.body.get('contextid') !== (steam?'6':'2')) throw Error('Incorrect app/context in listing request');
      if (options.body.get('price') !== '316') throw Error('Incorrect seller price');
      return {ok:true,json:async()=> id === '101' ? {success:false,message} : {success:true,requires_confirmation:id==='103'}};
    };
    const confirm = () => true;
    const navigator = {locks:{request:async (name, options, fn)=>fn({name})}};
    ${source}
    const s = document.querySelector('#d2-bulk-helper').shadowRoot;
    if(scenario==='grid'){
      const toggle=document.querySelector('#sih-stack-toggle'),native=document.querySelector('#inventories');
      const check=(ok,msg)=>{if(!ok)throw Error(msg)};
      const tradable=()=>inv.getTagContainer().firstChild;
      const wait=ms=>new Promise(r=>setTimeout(r,ms));
      const tile=()=>document.querySelector('#sih-stack-grid button');
      await wait(420);
      check(tradable()?.checked&&document.querySelector('#sih-stack-next').disabled,'Dota defaults missing');
      tradable().click();await wait(420);
      check(!tradable().checked,'Manual filter overridden');
      check(tile()?.textContent.includes('×2')&&getComputedStyle(native).display==='none','Cross-page grouping failed');
      check(Object.keys(assets).length===3&&assets['101'].amount==='1','Assets changed');
      tile().click();check(inv.selectedItem===assets['101'],'Native selection failed');
      document.querySelector('#sih-stack-next').click();
      check(!tile().textContent.includes('×2'),'Same-name variants merged');
      inv.m_rgItemElements[1][0].filtered=true;
      unsafeWindow.Filter.strLastFilter='filtered';await wait(420);
      check(tile()?.textContent.includes('×2'),'Filter change ignored');
      toggle.click();await wait(420);
      check(getComputedStyle(native).display!=='none'&&!tile(),'Grid not restored');
      unsafeWindow.g_ActiveInventory={...inv,appid:730,contextid:0,m_rgChildInventories:{2:{...inv,appid:730}}};
      await wait(500);
      check(tradable().checked&&tile(),'CS2 defaults missing');
      tradable().click();
      unsafeWindow.g_ActiveInventory={...inv,appid:753,contextid:'6'};
      await wait(420);
      check(!tradable().checked&&!tile(),'Steam defaults changed');
      toggle.click();await wait(60);unsafeWindow.g_ActiveInventory=null;await wait(420);
      check(getComputedStyle(native).display!=='none'&&!tile()&&!requests.length,'Inventory switch or mutation');
      return {grid:true};
    }
    if (scenario === 'cs2' || steam) {
      for (let attempt=0; attempt<20 && !s.querySelector('#quotes button'); attempt++)
        await new Promise(resolve=>globalThis.setTimeout(resolve,25));
      const level = s.querySelector('#quotes button');
      if (level?.textContent !== '¥3.62 ×4') throw Error('Automatic selection quote missing');
      level.click();
      if (s.getElementById('price').value !== '3.62') throw Error('Quote price not filled');
      s.getElementById('current').click();
      await Promise.resolve();
      if (s.getElementById('pattern').value !== 'Fixture item') throw Error('CS2 selection name missing');
    }
    if(!steam)s.getElementById('pattern').value = '*';
    else s.getElementById('purchase-price').value='2.00';
    s.getElementById('price').value = '3.62';
    s.getElementById('scan').click();
    await new Promise(r=>globalThis.setTimeout(r,80));
    if(steam&&!s.getElementById('purchase-ratio').textContent.includes('63.29%'))throw Error('Steam ratio missing: '+s.getElementById('message').textContent);
    const before = {rows:s.querySelectorAll('tbody tr').length,firstChecked:s.querySelector('tbody input').checked,firstDisabled:s.querySelector('tbody input').disabled,firstPrice:s.querySelector('tbody tr').children[2].textContent};
    if(steam&&before.rows!==3)throw Error('Wrong Steam market variant or quantity');
    if (s.querySelector('#agree, #verified') || requests.length) throw Error('Preview must wait for the start button without consent checkboxes');
    if (s.getElementById('scan-details').open) throw Error('Scan details should start collapsed');
    if (scenario === 'unlock') {
      const otherKey = 'd2-bulk-helper:v1:journal:other';
      localStorage.setItem(otherKey, '{"keep":true}');
      const unlock = s.getElementById('records').querySelector('button');
      if (unlock.textContent !== '解锁全部本机记录') throw Error('Unlock label is corrupted');
      unlock.click();
      await new Promise(r=>globalThis.setTimeout(r,30));
      if (Object.keys(JSON.parse(localStorage.getItem(storageKey))).length) throw Error('Record not cleared');
      if (s.getElementById('queue-status').textContent !== '本机记录已全部解锁，请重新读取库存。') throw Error('Unlock message is corrupted');
      if (localStorage.getItem(otherKey) !== '{"keep":true}') throw Error('Other account changed');
      if (!s.getElementById('start').disabled) throw Error('Old preview still enabled');
      s.getElementById('scan').click();
      await new Promise(r=>globalThis.setTimeout(r,80));
      if (!s.querySelector('tbody input').checked || s.querySelector('tbody input').disabled) throw Error('Unlocked item not selectable');
      if (requests.length) throw Error('Unlock submitted an item');
      return {unlocked:true};
    }
    if (s.getElementById('start').disabled) throw Error('Start remained disabled');
    const stop=s.getElementById('stop');
    if(!stop?.hidden) throw Error('Expected hidden stop button before start');
    s.getElementById('start').click();
    if(scenario.startsWith('stop-')){
      await Promise.resolve();
      if(scenario!=='stop-check') await new Promise(r=>setTimeout(r,80));
      if(stop.hidden||stop.disabled) throw Error('Stop unavailable');
      stop.click();
      if(!stop.disabled) throw Error('Repeated stop allowed');
      for(let i=0;i<80&&!stop.hidden;i++) await new Promise(r=>setTimeout(r,50));
      if(!stop.hidden||!s.getElementById('start').disabled||!s.getElementById('queue-status').textContent.includes('已手动停止')) throw Error('Stop did not finish');
      return {requests,states:Object.values(JSON.parse(localStorage.getItem(storageKey)||'{}')).map(r=>r.status)};
    }
    await Promise.resolve();
    if (!s.getElementById('queue-status').textContent.includes('正在检查')) throw Error('No immediate confirmation feedback');
    await new Promise(r=>globalThis.setTimeout(r,80));
    for(let i=0; i<160 && !s.getElementById('queue-status').textContent.includes('队列处理完成'); i++) await new Promise(r=>globalThis.setTimeout(r,50));
    return {scenario,before,requests,recordStates:Object.values(JSON.parse(localStorage.getItem(storageKey))).map(r=>r.status),firstPrice:s.querySelector('tbody tr').children[2].textContent,firstStatus:s.querySelector('tbody tr').lastElementChild.textContent,message:s.getElementById('message').textContent,stopHidden:stop.hidden};
  })()`;
}
(async () => {
  const version = await fetch(endpoint + '/json/version').then(r => r.json());
  const browser = await connection(version.webSocketDebuggerUrl);
  try {
    for (const scenario of ['stop-check','stop-flight','stop-delay','grid', 'steam', 'steam-all', 'fresh', 'legacy', 'cs2', 'unlock']) {
      const { targetId } = await browser.send('Target.createTarget', { url: 'about:blank' });
      let page;
      try {
        const tabs = await fetch(endpoint + '/json/list').then(r => r.json());
        page = await connection(tabs.find(t => t.id === targetId).webSocketDebuggerUrl);
        const response = await page.send('Runtime.evaluate', { expression: fixture(scenario), awaitPromise: true, returnByValue: true });
        if (response.exceptionDetails) throw Error(JSON.stringify(response.exceptionDetails));
        const actual = response.result.value;
        if(scenario.startsWith('stop-')){
          assert.deepEqual(actual.requests,scenario==='stop-check'?[]:['101']);
          assert.deepEqual(actual.states,scenario==='stop-check'?[]:['existing_pending']);
          console.log('PASS '+scenario);
          continue;
        }
        if(scenario==='grid'){assert.equal(actual.grid,true);console.log('PASS native inventory grid stacking');continue;}
        if (scenario === 'unlock') { assert.equal(actual.unlocked,true); console.log('PASS unlock all records and rescan'); continue; }
        assert.equal(actual.before.rows, 3);
        assert.deepEqual(actual.requests, scenario === 'legacy' ? ['102','103'] : ['101','102','103']);
        assert.deepEqual(actual.recordStates, ['existing_pending','listed','pending']);
        assert.equal(actual.firstPrice, '原挂单价未核实');
        assert.equal(actual.firstStatus, '已有挂单待确认（跳过）');
        assert.equal(actual.stopHidden, true);
        assert.match(actual.message, /队列处理完成/);
        if (scenario === 'legacy') { assert.equal(actual.before.firstChecked, false); assert.equal(actual.before.firstDisabled, true); }
        console.log('PASS isolated browser scenario: ' + scenario + ' (mock submissions: ' + actual.requests.join(',') + ')');
      } finally {
        if (page) page.close();
        await browser.send('Target.closeTarget', { targetId });
      }
    }
  } finally { browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });

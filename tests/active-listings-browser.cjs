// Visible Edge, synthetic tabs only. No Steam network or real transactions.
const fs=require('node:fs');
const endpoint=process.env.STEAM_HELPER_CDP||'http://127.0.0.1:9223';
const source=fs.readFileSync(require('node:path').join(__dirname,'../steam-inventory-helper.user.js'),'utf8');
async function connect(url){
  const ws=new WebSocket(url);await new Promise((r,j)=>{ws.onopen=r;ws.onerror=j});let id=0;const pending=new Map();
  ws.onmessage=e=>{const x=JSON.parse(e.data),p=pending.get(x.id);if(p){pending.delete(x.id);clearTimeout(p.t);x.error?p.j(Error(x.error.message)):p.r(x.result)}};
  return {send:(method,params={})=>new Promise((r,j)=>{const n=++id,t=setTimeout(()=>j(Error('CDP timeout')),20000);pending.set(n,{r,j,t});ws.send(JSON.stringify({id:n,method,params}))}),close:()=>ws.close()};
}
function fixture(scenario){return `(async()=>{
  const scenario=${JSON.stringify(scenario)}, location={pathname:'/market/activelistings'};
  const values=new Map(), localStorage={getItem:k=>values.get(k)||null,setItem:(k,v)=>values.set(k,v)};
  if(scenario==='old-record')localStorage.setItem('sih:repricing:v1:fixture',JSON.stringify({'1':{status:'unknown',message:'结果未知',newBuyerCents:800}}));
  if(scenario==='cancel-old-record')localStorage.setItem('sih:cancellation:v1:fixture',JSON.stringify({'1':{status:'unknown',message:'下架结果未知'}}));
  const raw=(id,hash='Fixture (Minimal Wear)')=>({listing:{listingid:String(id),steamid_lister:'fixture',currencyid:'2023',original_price_per_unit:'870',steam_fee_per_unit:'43',publisher_fee_per_unit:'87',active:true,status:1,asset:{appid:730,amount:'1',asset_properties:[{propertyid:'2',float_value:0.08+id/10000}]}},description:{appid:730,name:'合成测试商品',market_hash_name:hash,tags:[{category:'Exterior',localized_tag_name:hash.includes('Minimal')?'略有磨损':'久经沙场'}]},recent_price:899,recent_price_currency:23});
  const items=Array.from({length:51},(_,i)=>raw(i+1,i===1?'Fixture (Field-Tested)':i===50?'Fixture (Minimal Wear)':'Other '+i));items[0]=raw(1);
  const addRow=x=>{const row=document.createElement('div');row.style.setProperty('--grid-column','1/-1');const cell=document.createElement('div');cell.style.setProperty('--grid-column','nameblock');const link=document.createElement('a');link.href='https://steamcommunity.com/market/listings/730/'+encodeURIComponent(x.description.market_hash_name);link.textContent=x.description.name;link.onclick=e=>e.preventDefault();cell.append(link);row.append(cell);const btn=document.createElement('button');btn.textContent='修改';row.append(btn);row.__reactFiber$fixture={memoizedProps:{activeListing:x}};document.body.append(row);return {row,cell,link,btn}};
  const a=addRow(items[0]),b=addRow(items[1]);let posts=[],books=[],reads=0,billingReads=0;
  const sleep=ms=>new Promise(r=>setTimeout(r,ms));
  if(scenario==='steam-market'){
    for(const [index,hash] of [[0,'123-Card'],[50,'123-Card'],[1,'456-Card'],[2,'123-Card (Foil)'],[3,'123-Background'],[4,'123-Emoticon'],[5,'123-Booster']]){
      const x=items[index];
      x.description={appid:753,name:hash.split('-')[1].split(' ')[0],market_hash_name:hash};
      x.listing.asset={appid:753,amount:'1'};
      x.market_low=800;
    }
    a.link.href='https://steamcommunity.com/market/listings/753/123-Card';
  }
  const fetch=async(url,opts={})=>{
    if(opts.method==='POST'){const body=JSON.parse(opts.body);posts.push(body);if(scenario==='timeout'||scenario==='cancel-timeout')throw Error('timeout');if(scenario==='partial'&&posts.length===2)return {ok:true,json:async()=>({data:{eResult:2}})};if(scenario==='cancel-partial'&&posts.length===2)return {ok:true,json:async()=>({data:0})};if(body.m==='CancelSellListing')return {ok:true,json:async()=>({data:1})};return {ok:true,json:async()=>({data:{eResult:1,eUpdateResult:1,bRequiresConfirmation:scenario==='pending'}})}};
    const q=new URL('https://steamcommunity.com'+url).searchParams,args=JSON.parse(q.get('qp')||'[]');let data;
    if(scenario==='steam-market'&&(url.startsWith('/market/orderbook')||q.get('q')==='QueryFeeStructure')&&args[0]!==753)throw Error('Wrong Steam app');
    if(url.startsWith('/market/orderbook')){books.push(args[1]);if((scenario==='stale'||scenario==='reload-quote')&&args[1].includes('Minimal'))await sleep(250);if(scenario==='quote-failed')throw Error('offline');data={success:true,data:{eCurrency:23,rgCompactSellOrders:Array.from({length:12},(_,i)=>[args[1].includes('Minimal')?800+i:700+i,i+1]).flat()}}}
    else if(q.get('q')==='QueryMyListings'){reads++;if(scenario==='changed'&&reads>2)items[0].listing.original_price_per_unit='900';data={eResult:1,cTotal:items.length,rgItems:items.slice(args[0],args[0]+args[1])}}
    else if(q.get('q')==='QueryUserBillingInfo')data={success:true,account_name:['account-switch','cancel-account-switch'].includes(scenario)&&++billingReads>1?'other':'fixture',wallet_info:{wallet_currency:23,wallet_market_minimum:7,wallet_currency_increment:1,wallet_trade_max_balance:1260000}};
    else if(q.get('q')==='QueryFeeStructure')data={steam_fee:{ecurrency:23,fee_rate:0.05},publisher_fee:{ecurrency:23,fee_rate:0.1}};
    else throw Error('Unexpected request '+url);
    return {ok:true,json:async()=>({data})};
  };
  const navigator={locks:{request:async(n,o,fn)=>fn(scenario==='locked'?null:{name:n})}};
  const unsafeWindow={fetch};
  ${source}
  const s=document.getElementById('sih-active-listings')?.shadowRoot;
  const check=(v,m)=>{if(!v)throw Error(m)};
  check(s,'Active listings panel missing');
  const dataRows=()=>[...s.querySelectorAll('#groups tr[aria-selected]')];
  if(scenario==='categories'){
    const el=id=>s.getElementById(id);
    const headings=()=>[...s.querySelectorAll('#groups .category')].map(r=>r.textContent).join('/');
    const products=[[753,'集换式卡牌',50],[730,'手枪 | 蓝色',560],[570,'嘲讽动作',320],[753,'个人资料背景',70],[570,'信使',100]];
    items.splice(0,items.length,...products.map(([appid,name,price],i)=>{
      const x=raw(i+1,name);
      x.description={appid,name,market_hash_name:name};
      x.listing.asset={appid,amount:'1'};
      Object.assign(x.listing,{original_price_per_unit:price,steam_fee_per_unit:7,publisher_fee_per_unit:7,time_created:1766000000+i});
      x.market_low=appid===753?40:price+14;
      return x;
    }));
    el('overview').click();await sleep(80);
    check(headings()==='Dota 2/CS2/Steam','Wrong default categories');
    const sort=s.querySelector('[data-sort=askingCents]');
    for(const first of ['信使','嘲讽动作']){
      sort.click();
      check(headings()==='Dota 2/CS2/Steam'&&dataRows()[0].cells[0].textContent===first,'Sort crossed category boundaries');
    }
    el('only-red').click();check(headings()==='Steam','Empty categories after red filter');
    el('only-red').click();
    el('search').value='手枪';el('search').dispatchEvent(new Event('input'));
    check(headings()==='CS2','Search did not hide empty categories');
    el('search').value='';el('search').dispatchEvent(new Event('input'));
    s.querySelector('#groups .category').click();await sleep(30);
    const toggle=i=>s.querySelectorAll('#groups .category button')[i];
    check(dataRows().length===3&&toggle(0).getAttribute('aria-expanded')==='false','Dota collapse failed');
    toggle(1).click();sort.click();
    check(dataRows().length===2&&headings()==='Dota 2/CS2/Steam','Independent collapse lost on sort');
    el('only-red').click();el('only-red').click();
    check(dataRows().length===2,'Filter reset collapsed categories');
    toggle(0).click();
    check(dataRows().length===4,'Dota expansion affected CS2');
    check(reads===1&&!books.length&&!posts.length,'Category interaction sent requests');
    dataRows()[0].click();await sleep(100);
    check(!el('cancel').disabled,'Selection unavailable');
    toggle(2).click();
    check(!el('cancel').disabled,'Other category cleared selection');
    toggle(0).click();
    check(!dataRows().length&&el('cancel').disabled&&el('start').disabled&&!el('rows').children.length,'Hidden selection still actionable');
    toggle(0).click();toggle(2).click();
    check(books.length===1&&!posts.length&&reads===1,'Toggle triggered extra requests');
    const r=el('overview-dialog').getBoundingClientRect();
    return {scenario,ok:true,clip:{x:r.x,y:r.y,width:r.width,height:r.height,scale:1}};
  }
  if(scenario==='steam-market'){
    const el=id=>s.getElementById(id);
    el('overview').click();await sleep(120);
    check(dataRows().length===50&&reads===2&&!books.length,'Missing Steam groups or extra quotes');
    const labels=[...s.querySelectorAll('#groups .product')].map(cell=>cell.textContent);
    check(labels.includes('123-Card')&&labels.includes('456-Card')&&labels.includes('123-Card (Foil)'),'Ambiguous Steam names');
    check(a.cell.classList.contains('sih-overpriced'),'Steam listing not marked');
    for(const term of ['Background','Emoticon','Booster','123-Card (Foil)','456-Card','123-Card']){
      el('search').value=term;el('search').dispatchEvent(new Event('input'));
      check(dataRows().length===(term==='123-Card'?2:1),'Incorrect search '+term);
    }
    const card=dataRows().find(r=>r.cells[1].textContent==='2');
    check(card&&card.cells[3].textContent==='¥8.00','Wrong cross-page quantity or low');
    card.click();await sleep(100);
    check(books.join()==='123-Card'&&el('rows').rows.length===2&&el('quotes').querySelectorAll('button').length===12&&!posts.length,'Steam selection or quotes failed');
    return {scenario,ok:true};
  }
  if(scenario.startsWith('overview')){
    const el=id=>s.getElementById(id);
    const groups=dataRows;
    items.push(raw(52));items[51].listing.original_price_per_unit='970';
    for(const [i,x] of items.entries()){x.market_low=900;x.listing.time_created=1700000000+i}
    items[50].listing.time_created=1600000000;
    items[2].listing.original_price_per_unit='920';
    items[2].market_low=1000;
    check(el('overview'),'Missing overview');
    el('overview').click();await sleep(80);
    check(groups().length===51&&reads===2&&!books.length,'Wrong pagination or extra quotes');
    const sortPrice=s.querySelector('[data-sort=askingCents]');
    for(const order of ['asc','desc']){
      sortPrice.click();
      const first=groups().find(row=>row.cells[0].rowSpan===2);
      check(first&&first.nextElementSibling.cells.length===4,'Same product must share one name cell');
      const prices=[first.cells[2].textContent,first.nextElementSibling.cells[1].textContent];
      check(prices.join() === (order==='asc'?'¥10.00,¥11.00':'¥11.00,¥10.00'),'Interleaved products');
    }
    el('only-red').click();check(groups().length===1&&groups()[0].cells[0].rowSpan===1,'Strict low threshold');
    el('only-red').click();el('search').value='Fixture (Minimal';el('search').dispatchEvent(new Event('input'));
    check(groups().length===2&&groups()[0].cells[0].rowSpan===2,'Variant search');
    el('overview-dialog').querySelector('[data-sort=created]').click();
    check(groups()[0].cells[1].textContent==='2'&&groups()[0].cells[4].textContent.includes('2020'),'Earliest date');
    el('overview-dialog').querySelector('[data-sort=created]').click();
    check(groups()[0].cells[2].textContent==='¥11.00','Reverse date');
    groups()[1].click();await sleep(60);groups()[0].click();await sleep(80);
    check(books.length===1&&el('rows').children.length===1,'Same product quotes or selection');
    if(scenario.startsWith('overview-all')){
      const cancelAll=el('cancel-all');
      check(cancelAll&&!cancelAll.hidden&&!cancelAll.disabled&&cancelAll.textContent.includes('3 条'),'Missing cancel across price groups');
      el('only-red').click();
      check(groups().length===1&&cancelAll.textContent.includes('3 条'),'Filter changed all-price count');
      el('rows').querySelector('input').click();
      check(cancelAll.disabled,'Unchecked listing could be cancelled');
      el('rows').querySelector('input').click();
      if(scenario==='overview-all-stale')items[50].listing.original_price_per_unit='990';
      cancelAll.click();cancelAll.click();
      if(scenario==='overview-all-stale'){
        await sleep(200);
        check(!posts.length&&el('status').textContent.includes('挂单已变化'),'Other price changed without stopping');
      }else{
        await sleep(3500);
        check(posts.every(x=>x.m==='CancelSellListing')&&posts.map(x=>x.mp[0]).sort().join()==='1,51,52','Wrong cross-price IDs');
        check(cancelAll.disabled&&el('cancel').disabled,'Can repeat cancellation');
      }
      return {scenario,ok:true};
    }
    el('quotes').querySelector('button').click();
    if(scenario==='overview-preview'){
      const r=el('overview-dialog').getBoundingClientRect();
      return {scenario,ok:true,clip:{x:r.x,y:r.y,width:r.width,height:r.height,scale:1}};
    }
    if(scenario==='overview-stale')items[51].listing.original_price_per_unit='990';
    el(scenario==='overview-reprice'?'start':'cancel').click();await sleep(200);
    check(scenario==='overview-stale'?posts.length===0:posts.length===1&&posts[0].mp[0]==='52','Wrong price group submitted');
    el('overview-close').click();check(!el('overview-dialog').open&&el('cancel').disabled,'Stale selection after close');
    return {scenario,ok:true};
  }
  a.btn.click();await sleep(20);check(books.length===0,'Native modify button hijacked');
  let followed=false;a.link.onclick=e=>{followed=true;e.preventDefault()};
  const click=new MouseEvent('click',{bubbles:true,cancelable:true});a.link.dispatchEvent(click);
  check(click.defaultPrevented&&!followed,'Product link must select instead of navigating');
  if(scenario==='stale'){b.link.click();await sleep(300);check(s.getElementById('quotes').textContent.includes('7.00'),'Stale quote overwrote selection');check(s.querySelectorAll('tbody tr').length===1,'Stale matches');return {scenario,ok:true}}
  await sleep(120);check(s.querySelectorAll('tbody tr').length===2,'Must match all pages and exact exterior: '+s.getElementById('status').textContent);
  if(scenario==='reload-quote'){s.getElementById('reload').click();await sleep(200);check(s.querySelectorAll('#quotes button').length===12,'Reload stranded pending quote');check(books.length===1,'Reload duplicated quote');return {scenario,ok:true}}
  if(scenario==='quote-failed'){check(s.getElementById('quotes').textContent.includes('可手动填价'),'Quote failure not explained');check(posts.length===0,'Failure submitted');return {scenario,ok:true}}
  check(s.querySelectorAll('#quotes button').length===12,'Need 12 quote levels');
  check(getComputedStyle(s.querySelector('td')).color==='rgb(227, 234, 243)','Table text must contrast with dark background');
  const extra=addRow(raw(99));await sleep(80);check(extra.cell.classList.contains('sih-overpriced'),'New pagination row not marked');
  const image=document.createElement('img');a.link.append(image);image.click();await sleep(20);check(books.length===1&&!followed,'Image click navigated or repeated selection fetched again');
  check(a.cell.classList.contains('sih-overpriced'),'Missing red mark');
  const threshold=s.getElementById('threshold');threshold.value='11';threshold.dispatchEvent(new Event('input'));check(!a.cell.classList.contains('sih-overpriced'),'Threshold did not clear red');
  s.querySelector('#quotes button').click();check(s.getElementById('price').value==='8.00','Quote not copied');
  check(s.getElementById('purchase-price'),'Missing purchase price input');
  s.getElementById('purchase-price').value='2.00';s.getElementById('purchase-price').dispatchEvent(new Event('input'));
  check(s.getElementById('purchase-ratio').textContent==='单件购买价 ¥2.00 ÷ 预览到手价 ¥6.97 = 0.2869（28.69%）','Wrong purchase ratio for buyer price');
  s.getElementById('price').value='8.10';s.getElementById('price').dispatchEvent(new Event('input'));
  check(s.getElementById('purchase-ratio').textContent==='单件购买价 ¥2.00 ÷ 预览到手价 ¥7.05 = 0.2837（28.37%）','Ratio did not update when buyer price changed');
  s.getElementById('price').value='8.00';s.getElementById('price').dispatchEvent(new Event('input'));
  s.getElementById('purchase-price').value='-1';s.getElementById('purchase-price').dispatchEvent(new Event('input'));
  check(s.getElementById('purchase-ratio').textContent.includes('最多两位小数'),'Invalid purchase price not explained');
  s.getElementById('purchase-price').value='2.00';s.getElementById('purchase-price').dispatchEvent(new Event('input'));
  if(scenario==='preview'){threshold.value='10';threshold.dispatchEvent(new Event('input'));const r=document.getElementById('sih-active-listings').getBoundingClientRect();return {scenario,ok:true,clip:{x:r.x,y:r.y,width:r.width,height:r.height,scale:1}}}
  if(scenario.startsWith('cancel')){
    const cancel=s.getElementById('cancel');check(!cancel.disabled,'Cancel button should follow selected cancelable listings');
    if(scenario==='cancel-old-record'){const first=s.querySelector('tbody input');check(first.disabled&&!first.checked,'Old unknown cancel record must block reprice and cancel');}
    cancel.click();await sleep(2100);
    const expected=scenario==='cancel-account-switch'?0:['cancel-timeout','cancel-old-record'].includes(scenario)?1:2;
    check(posts.length===expected,'Unexpected cancel count '+posts.length);
    check(posts.every(x=>x.m==='CancelSellListing'&&x.mp.length===1),'Cancel used wrong native action or payload');
    const statuses=Object.values(JSON.parse(localStorage.getItem('sih:cancellation:v1:fixture')||'{}')).map(x=>x.status);
    if(scenario==='cancel-partial'||scenario==='cancel-timeout')check(statuses.includes('unknown')&&s.getElementById('status').textContent.includes('结果未知'),'Ambiguous cancel must stop and persist unknown status');
    if(scenario==='cancel-account-switch')check(s.getElementById('status').textContent.includes('账户发生变化'),'Cancel continued after account changed');
    if(scenario==='cancel-old-record')check(!posts.some(x=>x.mp[0]==='1'),'Old unknown cancel record was retried');
    return {scenario,ok:true,cancelled:posts.length,statuses};
  }
  if(scenario==='uncheck'){s.querySelector('tbody input').click();check(!s.querySelector('tbody input').checked,'Cannot exclude a float');}
  check(posts.length===0,'Submitted before confirmation');
  s.getElementById('start').click();s.getElementById('start').click();
  await sleep(2100);
  const expected=['locked','changed','account-switch'].includes(scenario)?0:['timeout','uncheck','old-record'].includes(scenario)?1:2;
  check(posts.length===expected,'Unexpected submission count '+posts.length+' '+s.getElementById('status').textContent);
  if(posts.length){check(posts[0].m==='UpdateSellListingPrice','Wrong native action');check(posts[0].mp[2]===2023,'Wrong currency');check(posts[0].mp[1]<800,'Sent buyer price instead of seller price')}
  if(scenario==='pending')check(s.textContent.includes('等待 Steam 确认'),'Pending status missing');
  if(scenario==='partial'||scenario==='timeout')check(s.textContent.includes('结果未知'),'Unknown status missing');
  return {scenario,ok:true,submissions:posts.length};
})()`}
(async()=>{const v=await fetch(endpoint+'/json/version').then(r=>r.json()),browser=await connect(v.webSocketDebuggerUrl);
try{for(const scenario of (process.env.SIH_SCENARIOS||'categories,steam-market,reload-quote,success,stale,timeout,pending,partial,locked,changed,quote-failed,uncheck,old-record,account-switch,cancel-success,cancel-partial,cancel-timeout,cancel-old-record,cancel-account-switch,overview-cancel,overview-all,overview-all-stale,overview-stale,overview-reprice,overview-preview,preview').split(',')){const {targetId}=await browser.send('Target.createTarget',{url:'about:blank'});let page;
try{const tabs=await fetch(endpoint+'/json/list').then(r=>r.json());page=await connect(tabs.find(t=>t.id===targetId).webSocketDebuggerUrl);const r=await page.send('Runtime.evaluate',{expression:fixture(scenario),awaitPromise:true,returnByValue:true});if(r.exceptionDetails)throw Error(JSON.stringify(r.exceptionDetails));if(r.result.value.clip){const shot=await page.send('Page.captureScreenshot',{format:'png',clip:r.result.value.clip});fs.writeFileSync('docs/superpowers/evidence/'+(scenario==='preview'?'active-listings':scenario==='categories'?'categories':'overview')+'-synthetic.png',Buffer.from(shot.data,'base64'))}console.log('PASS',r.result.value)}finally{page?.close();await browser.send('Target.closeTarget',{targetId})}}}finally{browser.close()}})().catch(e=>{console.error(e);process.exitCode=1});

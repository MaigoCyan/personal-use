const {test}=require('node:test');
const assert=require('node:assert/strict');
const c=require('../steam-inventory-helper.user.js');
test('overview combines units by variant and price, using earliest time and list low',()=>{
  const row=(id,price,time,amount,hash='A')=>c.normalizeListing({
    listing:{listingid:id,steamid_lister:'x',currencyid:2023,time_created:time,asset:{amount},
      original_price_per_unit:price,steam_fee_per_unit:5,publisher_fee_per_unit:10},
    description:{appid:730,name:hash,market_hash_name:hash},market_low:80,recent_price:98,recent_price_currency:23});
  const groups=c.groupListings([row('1',85,300,2),row('2',85,100,1),row('3',86,200,1),row('4',85,200,1,'B')]);
  assert.equal(groups.length,3);
  assert.deepEqual([groups[0].quantity,groups[0].created,groups[0].low,groups[0].askingCents],[3,100,80,100]);
  assert.equal(c.normalizeListing({recent_price:800}).low,null);
});
const item=(id='1',marketHash='AK-47 (Minimal Wear)')=>({id,appid:730,marketHash,askingCents:1000});
test('strict threshold, missing prices and invalid thresholds',()=>{
  assert.equal(c.isOverpriced(1000,900,10),false);
  assert.equal(c.isOverpriced(1000,899,10),true);
  for(const v of [0,null,NaN,-1]) assert.equal(c.isOverpriced(1000,v,10),false);
  for(const v of [-1,101,NaN]) assert.throws(()=>c.isOverpriced(1000,900,v));
});
test('exact game and market variant identity',()=>{
  const base=c.listingKey(item());
  for(const x of [{...item(),appid:570},item('2','AK-47 (Field-Tested)'),item('2','StatTrak™ AK-47 (Minimal Wear)'),item('2','Souvenir AK-47 (Minimal Wear)')]) assert.notEqual(c.listingKey(x),base);
  assert.equal(c.listingKey(item('2')),base);
  assert.throws(()=>c.listingKey({...item(),marketHash:''}));
});
test('all pages deduplicate consistent IDs',async()=>{
  const pages=[{items:[item()],nextCursor:1,total:2},{items:[item(),item('2')],nextCursor:null,total:2}];
  assert.equal((await c.collectListings(async n=>pages[n])).length,2);
});
test('incomplete, changing, cyclic and failed pages reject',async()=>{
  await assert.rejects(()=>c.collectListings(async()=>({items:[item()],nextCursor:null,total:2})));
  await assert.rejects(()=>c.collectListings(async()=>({items:[item()],nextCursor:0,total:2})));
  await assert.rejects(()=>c.collectListings(async n=>({items:[{...item(),askingCents:1000+n}],nextCursor:n?null:1,total:1})));
  await assert.rejects(()=>c.collectListings(async()=>{throw Error('offline')}));
});
const native=(overrides={})=>({listing:{listingid:'11',steamid_lister:'fixture',currencyid:'2023',original_price_per_unit:'870',steam_fee_per_unit:'43',publisher_fee_per_unit:'87',active:true,status:1,asset:{appid:730,amount:'1'},...overrides},description:{appid:730,name:'Fixture',market_hash_name:'Fixture (Minimal Wear)',tags:[]},recent_price:899,recent_price_currency:23});
test('native listing normalization uses per unit fees and same-currency usual price',()=>{
  const x=c.normalizeListing(native());
  assert.equal(x.askingCents,1000); assert.equal(x.usualCents,899); assert.equal(x.currency,23); assert.equal(x.owner,'fixture');
  assert.equal(c.normalizeListing({...native(),recent_price_currency:1}).usualCents,null);
  assert.equal(c.normalizeListing(native({has_pending_price_change:true})).blocked,true);
  assert.equal(c.normalizeListing(native({original_price_per_unit:undefined})).blocked,true);
});
function ioFixture(response={eResult:1,eUpdateResult:1}) {
  const records={},sent=[],delays=[];
  return {records,sent,delays,validate:async()=>{},read:id=>records[id],write:(x,r)=>{records[x.listingId]=r},submit:async x=>{sent.push(x.listingId);if(response instanceof Error)throw response;return response},update:()=>{},delay:async()=>delays.push(1)};
}
const plan=()=>['1','2'].map(listingId=>({listingId,oldBuyerCents:1000,newBuyerCents:900}));
test('reprice sequential success, pending confirmation and same price skip',async()=>{
  let io=ioFixture();await c.runReprice(plan(),io);assert.deepEqual(io.sent,['1','2']);assert.equal(io.delays.length,1);assert.equal(io.records['1'].status,'updated');
  io=ioFixture({eResult:1,eUpdateResult:1,bRequiresConfirmation:true});await c.runReprice(plan(),io);assert.equal(io.records['1'].status,'pending');
  io=ioFixture();await c.runReprice([{...plan()[0],newBuyerCents:1000}],io);assert.deepEqual(io.sent,[]);
});
test('ambiguous, rejected and timed out submissions stop without retry',async()=>{
  for(const result of [null,{}, {eResult:1,eUpdateResult:2},new Error('timeout')]){
    const io=ioFixture(result);await assert.rejects(()=>c.runReprice(plan(),io));assert.deepEqual(io.sent,['1']);assert.equal(io.records['1'].status,'unknown');
  }
});
test('journal failure, old records, duplicate plan and stale identity block submission',async()=>{
  for(const status of ['submitting','unknown','pending','updated']){const io=ioFixture();io.records['1']={status};await assert.rejects(()=>c.runReprice(plan(),io));assert.deepEqual(io.sent,[])}
  let io=ioFixture();io.write=()=>{throw Error('quota')};await assert.rejects(()=>c.runReprice(plan(),io));assert.deepEqual(io.sent,[]);
  io=ioFixture();io.validate=()=>{throw Error('price or account changed')};await assert.rejects(()=>c.runReprice(plan(),io));assert.deepEqual(io.sent,[]);
  io=ioFixture();await assert.rejects(()=>c.runReprice([plan()[0],plan()[0]],io));assert.deepEqual(io.sent,[]);
});
test('cancel exact listing IDs sequentially and stop after any uncertain response',async()=>{
  const io=ioFixture(1),cancelPlan=[{listingId:'1'},{listingId:'2'}];
  await c.runCancel(cancelPlan,io);
  assert.deepEqual(io.sent,['1','2']);assert.equal(io.delays.length,1);assert.equal(io.records['1'].status,'cancelled');
  for(const response of [0,null,new Error('timeout')]){
    const failed=ioFixture(response);await assert.rejects(()=>c.runCancel(cancelPlan,failed));
    assert.deepEqual(failed.sent,['1']);assert.equal(failed.records['1'].status,'unknown');
  }
});
test('cancel prevents duplicate plan, retries and requests after journal errors',async()=>{
  let io=ioFixture(1);await assert.rejects(()=>c.runCancel([{listingId:'1'},{listingId:'1'}],io));assert.deepEqual(io.sent,[]);
  io=ioFixture(1);io.records['1']={status:'submitting'};await assert.rejects(()=>c.runCancel([{listingId:'1'}],io));assert.deepEqual(io.sent,[]);
  io=ioFixture(1);io.write=()=>{throw Error('quota')};await assert.rejects(()=>c.runCancel([{listingId:'1'}],io));assert.deepEqual(io.sent,[]);
  io=ioFixture(1);io.validate=()=>{throw Error('listing changed')};await assert.rejects(()=>c.runCancel([{listingId:'1'}],io));assert.deepEqual(io.sent,[]);
});

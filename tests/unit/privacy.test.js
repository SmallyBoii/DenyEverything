'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const test = require('node:test');
const {outcome,watch} = require('../../src/content/tcf');
const data = { eventStatus:'useractioncomplete', cmpStatus:'loaded', gdprApplies:true,
  purpose:{consents:{1:false},legitimateInterests:{2:false}},
  vendor:{consents:{},legitimateInterests:{}},specialFeatureOptins:{1:false} };
test('TCF needs a completed decision and readable flags', () => {
  for (const change of [{eventStatus:'tcloaded'},{gdprApplies:false},{vendor:{}},{specialFeatureOptins:null},
    {purpose:{consents:{},legitimateInterests:{}}}, {vendor:{consents:{1:1},legitimateInterests:{}}}]) {
    assert.equal(outcome({...data,...change}), null);
  }
  assert.equal(outcome({...data,publisher:{consents:{1:true}}}).allowed,1);
  assert.deepEqual(outcome(data), {verification:'verified',allowed:0,vendors:0});
  assert.deepEqual(outcome({...data,vendor:{consents:{1:true},legitimateInterests:{1:true,2:false}}}),
    {verification:'partial',allowed:2,vendors:2});
});
test('TCF ignores stale, unrelated and premature data and removes its listener', () => {
  const calls = [];
  let receive;
  const win = { frames:{__tcfapiLocator:{}},document:{querySelector:()=>null},crypto,
    postMessage: m => calls.push(m.__tcfapiCall),
    addEventListener: (_,f)=>{receive=f;},removeEventListener:(_,f)=>{assert.equal(receive,f);receive=null;} };
  const w = watch(win);
  const post = (source,callId) => receive({source,data:{__tcfapiReturn:{callId,success:true,returnValue:{...data,listenerId:7}}}});
  post(win,calls[0].callId);
  assert.equal(w.result,undefined);
  w.arm();
  post({},calls[0].callId);
  post(win,'unknown');
  assert.equal(w.result,null);
  post(win,calls[0].callId);
  assert.equal(w.result.verification,'verified');
  w.close();
  assert.equal(receive,null);
  assert.equal(calls[1].command,'removeEventListener');
  assert.equal(calls[1].parameter,7);
});
function mock() {
  let receive, badge;
  const store = () => {
    const values = {};
    return {
      get: async k => structuredClone(typeof k === 'string' ? {[k]:values[k]} : {...k,...values}),
      set: async obj => Object.assign(values,structuredClone(obj)),
      remove: async k => {for(const key of [].concat(k)) delete values[key];}
    };
  };
  const local = store(), session = store();
  const url = 'https://news.example/a?example=1';
  const sender = {tab:{id:42,url},frameId:0};
  const popup = {url:'extension://src/popup/popup.html'};
  const browser = {storage:{local,session}, runtime:{getURL:name=>'extension://'+name,onMessage:{addListener:fn=>{receive=fn;}}},
    tabs:{onUpdated:{addListener(){}},onRemoved:{addListener(){}},query:async()=>[]},
    action:{setBadgeText:async opts=>{badge=opts.text;},setBadgeBackgroundColor:async()=>{}}};
  vm.runInNewContext(fs.readFileSync(require.resolve('../../src/background.js'),'utf8'),{browser,URL});
  return {send:(m,from=sender)=>receive(m,from),popup,sender,badge:()=>badge,
    get:()=>receive({type:'popup:get',tabId:42,url},popup),local,session};
}
const acceptedReport = {type:'report',kind:'denied',cmp:'Fixture',action:'save',toggles:2,verification:'verified',allowed:0};
test('concurrent frame reports survive and unresolved takes priority',async()=>{
  const b=mock();
  await Promise.all([b.send(acceptedReport),b.send(acceptedReport),b.send({type:'report',kind:'stuck',reason:'open'})]);
  const {stats,total}=await b.get();
  assert.equal(total,2);
  assert.equal(stats.toggles,4);
  assert.equal(stats.verified,2);
  assert.equal(stats.stuck,1);
  assert.equal(b.badge(),'!');
  assert.equal(JSON.stringify(await b.local.get()).includes('news.example'),false);
});
test('only the popup can opt into bounded history, no paths or private tabs',async()=>{
  const b=mock();
  await b.send({type:'popup:set',history:true});
  assert.equal((await b.get()).history,false);
  await b.send({type:'popup:set',history:true},b.popup);
  await b.send(acceptedReport,{tab:{...b.sender.tab,incognito:true}});
  assert.equal((await b.get()).records.length,0);
  for(let i=0;i<101;i++) await b.send(acceptedReport);
  const {records}=await b.get();
  assert.equal(records.length,100);
  assert.equal(records[0].host,'news.example');
  assert.equal(JSON.stringify(records).includes('example=1'),false);
  await b.send({type:'popup:set',history:false},b.popup);
  assert.equal((await b.get()).records.length,0);
});
test('reload verification stays in this tab, top frame and host only',async()=>{
  const b=mock();
  await b.send({type:'pending',id:'a',cmp:'Fixture',action:'save'});
  assert.equal((await b.send({type:'hello'})).pending.id,'a');
  assert.equal((await b.send({type:'hello'},{...b.sender,frameId:1})).pending,undefined);
  await b.send({...acceptedReport,id:'a',restored:true});
  await b.send({...acceptedReport,id:'a',restored:true});
  assert.equal((await b.get()).total,1);
  await b.send({type:'pending',id:'b'});
  assert.equal((await b.send({type:'hello'},{tab:{id:42,url:'https://other.example'},frameId:0})).pending,undefined);
});
test('an existing decision is a warning until a verified refusal',async()=>{
  const b=mock();
  const prior={type:'report',cmp:'TCF',kind:'stuck',reason:'existing',allowed:2};
  await b.send(prior);
  await b.send(prior);
  assert.equal((await b.get()).stats.stuck,1);
  await b.send(acceptedReport);
  assert.equal((await b.get()).stats.stuck,0);
  assert.equal(b.badge(),'1');
});
test('local fixture server accepts only the expected host and named fixture files', async () => {
  const http = require('node:http');
  const server = require('../e2e/server')();
  await new Promise(resolve => server.listen(0,'127.0.0.1',resolve));
  const port = server.address().port;
  const get = (path,host) => new Promise((resolve,reject) => {
    http.get({host:'127.0.0.1',port,path,headers:host?{Host:host}:{},timeout:2000}, res => {
      res.resume();
      resolve(res.statusCode);
    }).on('error',reject);
  });
  try {
    assert.equal(await get('/generic.html'),200);
    assert.equal(await get('/generic.html','other.example'),403);
    assert.equal(await get('/%ZZ'),404);
    assert.equal(await get('/../package.json'),404);
  } finally { server.close(); }
});

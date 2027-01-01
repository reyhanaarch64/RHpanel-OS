'use strict';
const test=require('node:test');const assert=require('node:assert/strict');

const vm=require('vm'),fs=require('fs');
const mk=()=>{const el={cls:new Set(),children:[],style:{setProperty(){},removeProperty(){}},dataset:{},attrs:{},
 classList:{add(c){el.cls.add(c)},remove(c){el.cls.delete(c)},toggle(c,f){(f===undefined?!el.cls.has(c):f)?el.cls.add(c):el.cls.delete(c)},contains:c=>el.cls.has(c)},
 append(...n){el.children.push(...n)},remove(){el.removed=true},setAttribute(k,v){el.attrs[k]=v},addEventListener(){},querySelector(){return null},querySelectorAll(){return []},scrollTo(){},scrollLeft:0,clientWidth:360,value:'',placeholder:'',set textContent(v){if(v==='')el.children.length=0},get textContent(){return ''},
 contentWindow:{postMessage(m){el.posted=(el.posted||[]).concat(m)}}, set src(v){el._src=v},get src(){return el._src}};return el};
const els={};const $=s=>els[s]||(els[s]=mk());
const posts=[];
const ctx={toast(){},console,setTimeout,clearTimeout,setInterval:()=>0,navigator:{deviceMemory:4},performance:{},document:{addEventListener(){},createElement:()=>mk(),hidden:false,documentElement:mk()},
 caches:null,window:{},S:{view:'home',token:'t',selecting:false,sel:new Set()},ovs:[],closeAllOv(){this.ovs.length=0},$,h:(t,c,x)=>{const e=mk();if(c)e.cls.add(c);return e},ic:()=>mk(),
 tr:k=>k,run:async f=>f(),api:async()=>({url:'/app-content/x',bridgeKey:'k1'}),chrome(){},setView(v){ctx.S.view=v},
 LS:{get:()=>'[]',set(){}},load(){},renderRecentApps(){},requestAnimationFrame:f=>f(),sheet(){},I18N:{current:()=>'id_ID',onChange(){},list:()=>[{code:'id_ID',name:'Bahasa Indonesia'},{code:'en_US',name:'English'}],setLanguage:async()=>{},errText:e=>e.message},osAppById:null,fetch:async()=>({ok:false}),URL:{createObjectURL:()=>'blob:x'}};
ctx.window=ctx;ctx.addEventListener=()=>{};
vm.createContext(ctx);
vm.runInContext(fs.readFileSync(require('path').join(__dirname,'tasks-core.js'),'utf8'),ctx);
vm.runInContext(fs.readFileSync(require('path').join(__dirname,'layout-core.js'),'utf8'),ctx);
let os=fs.readFileSync(require('path').join(__dirname,'os.js'),'utf8');
vm.runInContext(os,ctx);
vm.runInContext(fs.readFileSync(require('path').join(__dirname,'tasks.js'),'utf8'),ctx);
vm.runInContext(fs.readFileSync(require('path').join(__dirname,'launcher.js'),'utf8'),ctx);
ctx.enc=encodeURIComponent;ctx.fmtSize=n=>n+'B';ctx.promptD=async()=>null;ctx.confirmD=async()=>false;ctx.doLogout=()=>{};ctx.themeName=()=>'Auto';ctx.themeIcon=()=>'x';ctx.themeSheet=()=>{};
vm.runInContext(fs.readFileSync(require('path').join(__dirname,'apps.js'),'utf8'),ctx);
vm.runInContext(fs.readFileSync(require('path').join(__dirname,'settings.js'),'utf8'),ctx);
vm.runInContext(fs.readFileSync(require('path').join(__dirname,'..','terminal','sessions.js'),'utf8'),ctx);
vm.runInContext(fs.readFileSync(require('path').join(__dirname,'..','files','actions.js'),'utf8'),ctx);
vm.runInContext(`installedOSApps=[1,2,3,4,5,6].map(n=>({id:'app'+n,name:'App'+n}));`,ctx);

test('terminal cd command safely quotes paths with spaces and apostrophes', () => {
 const command=vm.runInContext(`terminalCdCommand("/srv/files/Dean's folder")`,ctx);
 assert.equal(command,"cd -- '/srv/files/Dean'\\''s folder'\r");
});

test('openOSApp forwards terminal handoff options to the view', () => {
 const previousView=ctx.S.view, previousSetView=ctx.setView;
 let opened;
 ctx.S.view='files';
 ctx.setView=(...args)=>{opened=args};
 const initialCmd=ctx.terminalCdCommand('/srv/files');
 ctx.openOSApp(ctx.osAppById('terminal'),false,{newTerminal:true,initialCmd});
 assert.equal(opened[0],'terminal');
 assert.equal(opened[1].newTerminal,true);
 assert.equal(opened[1].initialCmd,initialCmd);
 ctx.setView=previousSetView;
 ctx.S.view=previousView;
});

test('settings: semua halaman render tanpa error, setSetting menerapkan perubahan', async () => {
 const run=s=>vm.runInContext(s,ctx);
 const calls=[];
 ctx.api=async(m,u,b)=>{calls.push(m+' '+u);
  if(u.startsWith('/wallpapers')&&m==='GET')return{items:[{id:'abcdef0123456789.webp',size:10,mtime:1}],system:[{id:'system-galaxy',name:'wp_galaxy'}]};
  if(u.startsWith('/apps'))return{apps:[{id:'x',name:'X',version:'1.0.0',quotaMB:100,dataSize:2048,permissions:[],native:{arch:['x64']}}]};
  if(u==='/security')return{bans:[{ip:'1.2.3.4',attempts:2,bannedUntil:0}],audit:[{type:'auth.fail',at:1,ip:'1.2.3.4'}],sessions:{terminals:1},limits:{maxAuthFailures:5,banMinutes:15,trustProxy:0}};
  if(u==='/system')return{version:'0.2.0',hostname:'h',user:{name:'u',uid:1},mode:'user',isFull:false,scope:'/home/u',node:'v20',platform:'linux',arch:'x64',uptime:100000,confPath:null,dataDir:'/d',dataBytes:5,warnings:['w'],editable:['max_terminals'],conf:{max_terminals:8}};
  if(u==='/layout')return{layout:null};
  return{};};
 run(`S.sys={version:'0.2.0'};installEv=null;`);
 for (const page of ['root','appearance','wallpaper','language','home','apps','tools','security','system','developer','system-services','system-service','system-diagnostics','system-configuration','runtime-tasks','filesystem-access','firewall','backup','about']) {
   run(`settingsStack.length=0; pushSettings('${page}')`);
   await new Promise(r=>setTimeout(r,30));
 }
 run(`setSetting('fontScale',1.2); setSetting('accent','#ff453a'); setSetting('iconShape','circle'); setSetting('reduceMotion',true);`);
 assert.equal(run(`document.documentElement.dataset.iconShape`),'circle');
 assert.equal(run(`cfg().fontScale`),1.2);
 run(`renderPublicApp([{name:'a.txt',type:'file',active:true,exists:true,size:3,hits:1,path:'/a.txt',url:'u'}])`);
 assert.ok(calls.some(c=>c==='GET /security'));
});

test('terminal keybar renders properties rows and sends keys, text, and macros', () => {
 const sent=[];
 const originalH=ctx.h, originalWebSocket=ctx.WebSocket;
 ctx.h=(tag,cls,text)=>{
  const element=mk();
  if(cls)element.cls.add(cls);
  if(typeof text==='string')element._label=text;
  return element;
 };
 ctx.WebSocket={OPEN:1};
 ctx.terminalWs={readyState:1,send:message=>sent.push(JSON.parse(message))};
 vm.runInContext(`terminalExtraKeysConfig={
  rows:[['F1','@ls'],['@slash']],
  buttons:{ls:{label:'ls',action:'macro',macro:'ls'},slash:{label:'/',action:'text',value:'/'}},
  macros:{ls:'ls\\r'}
 }; terminalExtraKeysLoaded=true; terminalExtraKeysLoadError='';`,ctx);
 try {
  vm.runInContext('renderTerminalKeybar()',ctx);
  const rows=ctx.$('#termKeys').children;
  assert.equal(rows.length,2);
  assert.equal(rows[0].children[0].dataset.key,'F1');
  assert.equal(rows[0].children[1].dataset.action,'macro');
  assert.equal(rows[1].children[0].dataset.action,'text');
  vm.runInContext(`webTerminals.splice(0); webTerminals.push({localId:'keybar-test',ws:terminalWs,ready:true,term:{focus(){}}}); activeWebTerminalId='keybar-test'; termModifiers={ctrl:false,alt:false};`,ctx);
  vm.runInContext(`sendTerminalKeybarButton({dataset:{action:'key',value:'F1'}})`,ctx);
  vm.runInContext(`sendTerminalKeybarButton({dataset:{action:'text',value:'/'}})`,ctx);
  vm.runInContext(`sendTerminalKeybarButton({dataset:{action:'macro',id:'ls'}})`,ctx);
  assert.deepEqual(sent.map(message=>message.data),['\u001bOP','/','ls\r']);
 } finally {
  vm.runInContext('webTerminals.splice(0); activeWebTerminalId=null;',ctx);
  ctx.h=originalH;
  ctx.WebSocket=originalWebSocket;
  delete ctx.terminalWs;
  vm.runInContext('terminalExtraKeysConfig=null; terminalExtraKeysLoaded=false;',ctx);
 }
});

test('terminal settings expose GUI and raw modes with the default keybar', async () => {
 const rows=[];
 const originalRow=ctx.stRow;
 ctx.stRow=row=>{rows.push(row);return mk()};
 try {
  vm.runInContext(`terminalExtraKeysLoaded=true; terminalExtraKeysConfig=JSON.parse(JSON.stringify(TERMINAL_KEYBAR_FALLBACK)); terminalExtraKeysLoadError=''; terminalKeybarEditorMode='gui';`,ctx);
  await vm.runInContext(`SETTINGS_PAGES.tools.render(document.createElement('div'))`,ctx);
  assert.ok(rows.some(row=>row.label==='esc'));
  assert.ok(rows.some(row=>row.label==='pgdn'));
  assert.equal(rows.filter(row=>row.label==='settings.terminal_keybar_add').length,2);
  assert.ok(rows.some(row=>row.label==='settings.terminal_keybar_reset'));
 } finally {
  ctx.stRow=originalRow;
 }
});

test('terminal touch selection starts at the touched cell and holds the viewport during output scroll', async () => {
 const handlers={};
 const scrolls=[];
 const selections=[];
 const screen={getBoundingClientRect:()=>({left:0,top:0,width:800,height:240})};
 const host={
  children:[],
  querySelector:()=>screen,
  getBoundingClientRect:()=>({left:0,top:0,width:800,height:240}),
  append(...nodes){this.children.push(...nodes)},
  addEventListener:(name,fn)=>{handlers[name]=fn}
 };
 const originalCreateElement=ctx.document.createElement;
 const originalSetTimeout=ctx.setTimeout;
 const originalClearTimeout=ctx.clearTimeout;
 const originalClipboard=ctx.navigator.clipboard;
 const originalSecureContext=ctx.isSecureContext;
 const copied=[];
 let beginLongPress=null;
 ctx.setTimeout=(fn,delay,...args)=>delay===400?(beginLongPress=fn,1):originalSetTimeout(fn,delay,...args);
 ctx.clearTimeout=id=>id===1?undefined:originalClearTimeout(id);
 ctx.navigator.clipboard={writeText:text=>{copied.push(text);return Promise.resolve()}};
 ctx.isSecureContext=true;
 ctx.document.createElement=tag=>{
  const element=mk();
  element.tagName=tag;
  element.listeners={};
  element.addEventListener=(name,fn)=>{element.listeners[name]=fn};
  return element;
 };
 let selectionChange=()=>{};
 let scrollChange=()=>{};
 let selected=false;
 const term={
  cols:80,rows:24,
  buffer:{active:{viewportY:3,baseY:20}},
  onSelectionChange:fn=>{selectionChange=fn},
  onScroll:fn=>{scrollChange=fn},
  select:(col,row,length)=>{selections.push([col,row,length]);selected=true;selectionChange()},
  hasSelection:()=>selected,
  getSelection:()=>selected?'selected text':'',
  scrollToLine:line=>{scrolls.push(line);term.buffer.active.viewportY=line},
  scrollToBottom:()=>{term.buffer.active.viewportY=term.buffer.active.baseY},
  clearSelection:()=>{selected=false;selectionChange()},
  focus:()=>{}
 };
 const terminal={localId:'selection-test',host,term,selectionHoldY:null,selectedText:'',selectionAnchor:null,selectionFocus:null};
 ctx.selectionHost=host;
 ctx.selectionTerm=term;
 ctx.selectionTerminal=terminal;
 try {
  vm.runInContext('activeWebTerminalId="selection-test"; bindTerminalTouchSelection(selectionHost,selectionTerm,selectionTerminal)',ctx);
  const target={closest:selector=>selector==='.xterm-screen'};
  handlers.touchstart({touches:[{clientX:15,clientY:15}],target});
  assert.equal(typeof beginLongPress,'function');
  beginLongPress();
  assert.deepEqual(selections[0],[1,1,1]);
  assert.ok(terminal.selectionHandles);
  assert.equal(terminal.selectionHandles.classList.contains('hidden'),false);
  assert.equal(terminal.selectionCopyButton.style.top,'4px');
  await terminal.selectionCopyButton.listeners.click({stopPropagation(){}});
  assert.deepEqual(copied,['selected text']);
  handlers.touchmove({
   touches:[{clientX:45,clientY:25}],
   preventDefault(){this.prevented=true}
  });
  assert.deepEqual(selections.at(-1),[1,1,84]);
  assert.equal(terminal.selectedText,'selected text');
  terminal.selectionStartHandle.listeners.touchstart({
   touches:[{clientX:15,clientY:15}],
   preventDefault(){},
   stopPropagation(){}
  });
  handlers.touchmove({
   touches:[{clientX:5,clientY:5}],
   preventDefault(){}
  });
  assert.deepEqual(selections.at(-1),[0,0,165]);
  handlers.touchend();
  term.buffer.active.viewportY=7;
  scrollChange();
  assert.equal(term.buffer.active.viewportY,3);
  selected=false;
  selectionChange();
  assert.equal(terminal.selectedText,'selected text');
  term.buffer.active.viewportY=7;
  vm.runInContext('retainTerminalSelection(selectionTerminal)',ctx);
  assert.equal(term.buffer.active.viewportY,3);
  assert.equal(selected,true);
  assert.deepEqual(selections.at(-1),[0,0,165]);
  vm.runInContext('clearTerminalSelection(selectionTerminal); activeWebTerminalId=null',ctx);
  assert.equal(term.buffer.active.viewportY,term.buffer.active.baseY);
  assert.equal(terminal.selectionHandles.classList.contains('hidden'),true);
 } finally {
  delete ctx.selectionHost;
  delete ctx.selectionTerm;
  delete ctx.selectionTerminal;
  ctx.document.createElement=originalCreateElement;
  ctx.setTimeout=originalSetTimeout;
  ctx.clearTimeout=originalClearTimeout;
  ctx.navigator.clipboard=originalClipboard;
  if(originalSecureContext===undefined)delete ctx.isSecureContext;
  else ctx.isSecureContext=originalSecureContext;
  vm.runInContext('activeWebTerminalId=null',ctx);
 }
});

test('runtime tasks page renders masked environment values and scheduled tasks', async () => {
 const rendered=[];
 const rows=[],inputs=[],tags=[];
 const originalH=ctx.h, originalApi=ctx.api, originalRow=ctx.stRow;
 const originalCreateElement=ctx.document.createElement;
 ctx.h=(tag,cls,text)=>{tags.push(tag);if(typeof text==='string')rendered.push(text);return mk()};
 ctx.stRow=row=>{rows.push(row);return mk()};
 ctx.document.createElement=tag=>{
  const element=originalCreateElement(tag);
  if(tag==='input')inputs.push(element);
  return element;
 };
 ctx.api=async(m,u)=>{
  assert.equal(m,'GET');
  assert.equal(u,'/developer/runtime');
  return {
   available:true,
   environment:{items:[
    {name:'API_TOKEN',value:'[REDACTED]'},
    {name:'SAFE_SETTING',value:'visible-value'}
   ],truncated:false},
   path:{items:[{path:'/usr/bin',directory:true}]},
   runtimes:[{name:'node',available:true,version:'v22.1.0'}],
   libraries:{available:true,items:[{name:'libc.so.6',abi:'libc6',path:'/lib/libc.so.6'}]},
   scheduledTasks:{
    cron:{available:true,user:'paneluser',items:[{id:'id',schedule:'0 * * * *',command:'echo safe',valid:true}],unparsedCount:0},
    systemdTimers:{available:true,items:[{unit:'demo.timer',activates:'demo.service',timeInfo:'next in 1h'}]}
   }
  };
 };
 try {
  await vm.runInContext(`SETTINGS_PAGES['runtime-tasks'].render(document.createElement('div'))`,ctx);
  assert.ok(rows.some(row=>row.label==='API_TOKEN'&&row.sub==='[REDACTED]'));
  assert.ok(rows.some(row=>row.label==='SAFE_SETTING'&&row.sub==='visible-value'));
  assert.ok(rows.some(row=>row.label==='/usr/bin'&&row.value==='settings.runtime_available'));
  assert.ok(rows.some(row=>row.label==='libc.so.6'&&row.value==='libc6'&&row.sub==='/lib/libc.so.6'));
  assert.equal(inputs.length,3);
  assert.ok(inputs.every(input=>input.type==='search'));
  assert.equal(tags.includes('pre'),false);
  assert.ok(rendered.includes('settings.runtime_cron'));
  assert.ok(rows.some(row=>row.label==='settings.runtime_tool_node'));
  assert.ok(rendered.includes('settings.runtime_systemd_timers'));
  rows.length=0;
  inputs[0].value='SAFE_SETTING';
  inputs[0].oninput();
  assert.deepEqual(rows.map(row=>row.label),['SAFE_SETTING']);
 } finally {
  ctx.h=originalH;
  ctx.api=originalApi;
  ctx.stRow=originalRow;
  ctx.document.createElement=originalCreateElement;
 }
});

test('filesystem access page renders mounts, accounts, quota, and gated permission actions', async () => {
 const rendered=[];
 const rows=[];
 const originalH=ctx.h, originalApi=ctx.api, originalRow=ctx.stRow, originalTr=ctx.tr;
 ctx.h=(tag,cls,text)=>{if(typeof text==='string')rendered.push(text);return mk()};
 ctx.stRow=row=>{rows.push(row);return mk()};
 ctx.tr=(key,params)=>{rendered.push(key);return key+(params?' '+JSON.stringify(params):'')};
 ctx.api=async(m,u)=>{
  if(m==='GET'&&u==='/developer/filesystem/status')return{
   available:true,writable:true,features:{acl:true,mount:true,quota:true}
  };
  if(m==='GET'&&u==='/developer/filesystem')return{
   available:true,sections:{
    mounts:{available:true,total:1,truncated:false,items:[{
     target:'/mnt/archive',source:'/dev/vdb1',type:'ext4',mounted:true,
     fstabConfigured:true,manageable:true,
     capacity:{usedBytes:1024,totalBytes:4096},
     inodes:{used:4,total:10,usedPercent:40}
    }]},
    accounts:{available:true,users:[{
     name:'paneluser',uid:1000,gid:1000,home:'/home/paneluser',shell:'/bin/sh'
    }],groups:[{name:'paneluser',gid:1000,members:['paneluser']}],usersTotal:1,
    groupsTotal:1,usersTruncated:false,groupsTruncated:false},
    quotas:{available:true,user:'paneluser',items:[]}
   }
  };
  if(m==='GET'&&u==='/developer/filesystem/backups')return{items:[]};
  throw new Error('unexpected API: '+m+' '+u);
 };
 try {
  await vm.runInContext(`SETTINGS_PAGES['filesystem-access'].render(document.createElement('div'))`,ctx);
  assert.ok(rendered.includes('settings.filesystem_mounts'));
  assert.ok(rendered.includes('settings.filesystem_accounts'));
  assert.ok(rendered.includes('settings.filesystem_quotas'));
  assert.ok(rows.some(row=>row.label==='/mnt/archive'));
  assert.ok(rows.some(row=>row.label==='paneluser'));
  assert.ok(rows.some(row=>row.label==='settings.filesystem_permission_inspect'));
  assert.ok(rows.some(row=>row.label==='settings.filesystem_action_unmount'&&typeof row.fn==='function'));
  assert.ok(rows.some(row=>row.label==='settings.filesystem_refresh'));
 } finally {
  ctx.h=originalH;
  ctx.api=originalApi;
  ctx.stRow=originalRow;
  ctx.tr=originalTr;
 }
});

test('developer options requires seven hostname taps before contacting backend', async () => {
 const calls=[];
 ctx.api=async(m,u,b)=>{calls.push([m,u,b]);return m==='PUT'?null:{privilege:{status:'root'}}};
 const run=s=>vm.runInContext(s,ctx);
 run(`resetDeveloperTaps(); for(let i=0;i<6;i++) tapDeveloperHostname();`);
 await new Promise(r=>setTimeout(r,5));
 assert.equal(calls.length,0);
 run(`tapDeveloperHostname();`);
 await new Promise(r=>setTimeout(r,10));
 assert.deepEqual(calls.map(call=>call.slice(0,2)),[
   ['GET','/developer/status'],['PUT','/developer/status']
 ]);
 run(`resetDeveloperTaps();`);
});

test('developer options page renders its menus when enabled', async () => {
 const rows=[];
 const originalApi=ctx.api, originalRow=ctx.stRow;
 ctx.api=async(m,u)=>{
  assert.equal(m,'GET');
  assert.equal(u,'/developer/status');
  return {enabled:true,features:{firewall:{available:false,reason:'permission_denied'}}};
 };
 ctx.stRow=row=>{rows.push(row);return mk()};
 try {
  await vm.runInContext(`SETTINGS_PAGES.developer.render(document.createElement('div'))`,ctx);
  assert.ok(rows.some(row=>row.label==='settings.firewall'));
  assert.ok(rows.some(row=>row.label==='settings.system_services'));
  assert.ok(rows.some(row=>row.label==='settings.filesystem_access'));
  assert.ok(!rows.some(row=>row.label==='settings.filesystem_refresh'));
 } finally {
  ctx.api=originalApi;
  ctx.stRow=originalRow;
 }
});

test('developer options can be enabled by root with restricted capabilities', async () => {
 const calls=[];
 const originalApi=ctx.api, originalRender=ctx.renderSettings;
 ctx.api=async(m,u,b)=>{
  calls.push([m,u,b]);
  return m==='GET'
   ? {privilege:{status:'restricted_root',euid:0}}
   : {enabled:true};
 };
 ctx.renderSettings=()=>{};
 try {
  await vm.runInContext(`activateDeveloperOptions()`,ctx);
  assert.deepEqual(calls.map(call=>call.slice(0,2)),[
   ['GET','/developer/status'],['PUT','/developer/status']
  ]);
  assert.equal(calls[1][2].enabled,true);
 } finally {
  ctx.api=originalApi;
  ctx.renderSettings=originalRender;
 }
});

test('system settings falls back to the existing hostname when system-info endpoint is unavailable', async () => {
 const rows=[];
 const originalRow=ctx.stRow, originalApi=ctx.api;
 ctx.stRow=o=>{rows.push(o);return mk()};
 ctx.api=async(m,u)=>{
  if(u==='/system')return{version:'0.3.0',hostname:'panel-host',user:{name:'u',uid:1},mode:'user',isFull:false,scope:'/home/u',node:'v20',platform:'linux',arch:'x64',uptime:60,confPath:null,dataDir:'/data',dataBytes:0,warnings:[],editable:[],conf:{}};
  throw new Error('endpoint not available');
 };
 try {
  vm.runInContext(`settingsStack.length=0; settingsStack.push({id:'system'}); renderSettings();`,ctx);
  await new Promise(resolve=>setTimeout(resolve,10));
  assert.equal(rows.find(row=>row.label==='files.hostname').value,'panel-host');
 } finally {
  ctx.stRow=originalRow;
  ctx.api=originalApi;
 }
});

test('firewall direction tabs reload rules without rerendering status or audit', async () => {
 const calls=[];
 let changeDirection;
 const originalSeg=ctx.stSeg, originalApi=ctx.api;
 ctx.stSeg=(options,value,onChange)=>{changeDirection=onChange;return mk()};
 ctx.api=async(m,u)=>{
  calls.push(u);
  if(u==='/developer/firewall/status')return{available:true,enabled:false,version:'nftables'};
  if(u.startsWith('/developer/firewall/rules?'))return{rules:[]};
  if(u==='/developer/firewall/audit')return{items:[]};
  throw new Error('unexpected API: '+u);
 };
 try {
  vm.runInContext(`settingsStack.length=0; settingsStack.push({id:'firewall',params:{direction:'inbound'}});`,ctx);
  await vm.runInContext(`SETTINGS_PAGES.firewall.render(document.createElement('div'),{direction:'inbound'})`,ctx);
  changeDirection('outbound');
  await new Promise(resolve=>setTimeout(resolve,10));
  assert.ok(calls.includes('/developer/firewall/rules?direction=outbound'));
  assert.equal(calls.filter(url=>url==='/developer/firewall/status').length,1);
  assert.equal(calls.filter(url=>url==='/developer/firewall/audit').length,1);
 } finally {
  ctx.stSeg=originalSeg;
  ctx.api=originalApi;
 }
});

test('firewall page links to the dedicated guide without expanding the rules screen', async () => {
 const rendered=[];
 const originalH=ctx.h, originalApi=ctx.api;
 ctx.h=(tag,cls,text)=>{if(typeof text==='string')rendered.push(text);return mk()};
 ctx.api=async(m,u)=>{
  if(u==='/developer/firewall/status')return{available:true,enabled:false,version:'nftables'};
  if(u.startsWith('/developer/firewall/rules?'))return{rules:[]};
  if(u==='/developer/firewall/audit')return{items:[]};
  throw new Error('unexpected API: '+u);
 };
 try {
  vm.runInContext(`settingsStack.length=0; settingsStack.push({id:'firewall',params:{direction:'inbound'}});`,ctx);
  await vm.runInContext(`SETTINGS_PAGES.firewall.render(document.createElement('div'),{direction:'inbound'})`,ctx);
  assert.ok(rendered.includes('settings.firewall_guide_button'));
  assert.ok(!rendered.includes('settings.firewall_guide_tcp_detail'));
 } finally {
  ctx.h=originalH;
  ctx.api=originalApi;
 }
});

test('dedicated firewall guide explains TCP, UDP, ICMP, ICMPv6, and examples', () => {
 const rendered=[];
 const originalH=ctx.h;
 ctx.h=(tag,cls,text)=>{if(typeof text==='string')rendered.push(text);return mk()};
 try {
  vm.runInContext(`SETTINGS_PAGES['firewall-guide'].render(document.createElement('div'))`,ctx);
  for(const key of [
   'settings.firewall_guide_tcp_detail','settings.firewall_guide_udp_detail',
   'settings.firewall_guide_icmp_detail','settings.firewall_guide_icmpv6_detail',
   'settings.firewall_guide_example_tcp_detail'
  ])assert.ok(rendered.includes(key),key+' should be visible');
 } finally {
  ctx.h=originalH;
 }
});

test('system services page reports unsupported systemd with a localized reason key', async () => {
 const rendered=[];
 const translations=[];
 const originalH=ctx.h, originalApi=ctx.api, originalTr=ctx.tr;
 ctx.h=(tag,cls,text)=>{if(typeof text==='string')rendered.push(text);return mk()};
 ctx.tr=(key,params)=>{translations.push([key,params]);return key};
 ctx.api=async(m,u)=>{
  if(u==='/developer/services/status')return{available:false,reason:'systemctl_missing'};
  throw new Error('unexpected API: '+u);
 };
 try {
  await vm.runInContext(`SETTINGS_PAGES['system-services'].render(document.createElement('div'))`,ctx);
  assert.ok(rendered.includes('settings.system_services_unavailable'));
  assert.ok(translations.some(([key])=>key==='settings.system_services_reason_systemctl_missing'));
 } finally {
  ctx.h=originalH;
  ctx.api=originalApi;
  ctx.tr=originalTr;
 }
});

test('system diagnostics renders bounded polling snapshots and does not claim real-time events', async () => {
 const rendered=[];
 const calls=[];
 const translations=[];
 let segments;
 const originalH=ctx.h, originalApi=ctx.api, originalTr=ctx.tr, originalSeg=ctx.stSeg;
 const originalView=ctx.S.view;
 ctx.h=(tag,cls,text)=>{if(typeof text==='string')rendered.push(text);return mk()};
 ctx.tr=(key,params)=>{translations.push([key,params]);if(params)rendered.push(key+' '+JSON.stringify(params));return key};
 ctx.stSeg=(options,value,onChange)=>{segments={options,value,onChange};return mk()};
 ctx.api=async(m,u)=>{
  calls.push(u);
  if(u==='/developer/diagnostics/status')return{available:true,refreshIntervalSeconds:15};
  if(u==='/developer/diagnostics')return{
   available:true,sampledAt:'2026-12-27T00:00:00.000Z',mode:'snapshot',
   sections:{
    cpu:{available:true,usagePercent:10,cores:2,source:'/proc/stat'},
    memory:{available:true,totalBytes:1024,availableBytes:512,usedBytes:512,usedPercent:50,source:'/proc/meminfo'},
    swap:{available:true,totalBytes:0,freeBytes:0,usedBytes:0,usedPercent:0,source:'/proc/meminfo'},
    loadAverage:{available:true,one:0.1,five:0.2,fifteen:0.3,source:'os.loadavg()'},
    storage:{available:true,items:[{mountPoint:'/',usedPercent:50,usedBytes:512,totalBytes:1024,inodeUsedPercent:50}]},
    diskIo:{available:true,items:[]},network:{available:true,items:[]},
    listeningPorts:{available:true,items:[]}
   },
   failedServices:{available:true,items:[]},health:{state:'healthy',issues:[]}
  };
  if(u==='/developer/diagnostics/logs?source=events&lines=100')return{
   available:true,source:'events',sampledAt:'2026-12-27T00:00:00.000Z',range:'1h',mode:'snapshot',
   items:[{timestamp:'2026-12-27T00:00:00.000Z',unit:'demo.service',message:'event'}]
  };
  throw new Error('unexpected API: '+u);
 };
 try {
  ctx.S.view='settings';
  vm.runInContext(`settingsStack.length=0; settingsStack.push({id:'system-diagnostics'});`,ctx);
  await vm.runInContext(`SETTINGS_PAGES['system-diagnostics'].render($('#osSettingsBody'))`,ctx);
  assert.ok(calls.includes('/developer/diagnostics'));
  assert.ok(calls.includes('/developer/diagnostics/logs?source=events&lines=100'));
  assert.ok(segments.options.some(([value])=>value==='events'));
  assert.ok(translations.some(([key])=>key==='settings.system_diagnostics_mode_snapshot'));
  assert.ok(rendered.includes('settings.system_diagnostics_snapshot_note {"seconds":15}'));
 } finally {
  ctx.h=originalH;
  ctx.api=originalApi;
  ctx.tr=originalTr;
  ctx.stSeg=originalSeg;
  ctx.S.view=originalView;
 }
});

test('system configuration page displays read-only kernel and managed settings data', async () => {
 const rendered=[];
 const calls=[];
 const originalH=ctx.h, originalApi=ctx.api, originalTr=ctx.tr;
 ctx.h=(tag,cls,text)=>{if(typeof text==='string')rendered.push(text);return mk()};
 ctx.tr=(key)=>{rendered.push(key);return key};
 ctx.api=async(m,u)=>{
  calls.push(u);
  if(u==='/developer/configuration/status')return{available:true,writable:false};
  if(u==='/developer/configuration')return{
   available:true,backups:[],sections:{
    kernel:{available:true,type:'Linux',release:'6.1.0-test',architecture:'x64'},
    sysctl:{available:true,items:[{
     key:'vm.swappiness',available:true,activeValue:60,persistentValue:null,min:0,max:200
    }]},
    host:{available:true,active:'test-host',configured:'test-host'},
    time:{available:true,timezone:'UTC',ntp:true,ntpSynchronized:true},
    limits:{available:true,process:[{name:'Max open files',soft:'1024',hard:'4096',units:'files'}],managed:[],managedFile:'/etc/security/limits.d/99-rhpanel.conf'},
    swap:{available:true,totalBytes:0,freeBytes:0,availableMemoryBytes:1024,items:[]},
    modules:{available:true,items:[],truncated:false}
   }
  };
  throw new Error('unexpected API: '+u);
 };
 try {
  await vm.runInContext(`SETTINGS_PAGES['system-configuration'].render(document.createElement('div'))`,ctx);
  assert.ok(calls.includes('/developer/configuration/status'));
  assert.ok(calls.includes('/developer/configuration'));
  for(const key of [
   'settings.system_configuration_kernel','settings.system_configuration_sysctl',
   'settings.system_configuration_hostname','settings.system_configuration_timezone',
   'settings.system_configuration_limits','settings.system_configuration_swap',
   'settings.system_configuration_modules'
  ])assert.ok(rendered.includes(key),key+' should be visible');
 } finally {
  ctx.h=originalH;
  ctx.api=originalApi;
  ctx.tr=originalTr;
 }
});

test('critical service restart requires typing the exact unit and sends confirmation to the backend', async () => {
 const rows=[];
 const calls=[];
 const originalRow=ctx.stRow, originalApi=ctx.api, originalPrompt=ctx.promptD, originalRender=ctx.renderSettings;
 const detail={
  unit:'ssh.service',description:'SSH',state:'active',subState:'running',
  unitFileState:'enabled',enabled:true,type:'simple',mainPid:12,
  fragmentPath:'/etc/systemd/system/ssh.service',protected:true,currentUnit:false,
  dependencies:{requires:[],wants:[],after:[],before:[],conflicts:[],requisite:[],partOf:[]}
 };
 ctx.stRow=options=>{rows.push(options);return mk()};
 ctx.promptD=async()=> 'ssh.service';
 ctx.api=async(m,u,body)=>{
  calls.push({m,u,body});
  if(m==='GET'&&u==='/developer/services/ssh.service')return detail;
  if(m==='POST')return{action:body.action,service:detail};
  throw new Error('unexpected API: '+u);
 };
 ctx.renderSettings=()=>{};
 try {
  await vm.runInContext(`SETTINGS_PAGES['system-service'].render(document.createElement('div'),{unit:'ssh.service'})`,ctx);
  await rows.find(row=>row.label==='settings.system_service_action_restart').fn();
  const action=calls.find(call=>call.m==='POST');
  assert.equal(action.body.action,'restart');
  assert.equal(action.body.confirmation,'ssh.service');
 } finally {
  ctx.stRow=originalRow;
  ctx.api=originalApi;
  ctx.promptD=originalPrompt;
  ctx.renderSettings=originalRender;
 }
});

test('launcher: render, hide/show, drop folder, dock penuh', async () => {
 const run=s=>vm.runInContext(s,ctx);
 run(`homeState.appsLoaded=true; renderLauncher();`);
 const L=run(`JSON.parse(JSON.stringify(currentLayout()))`);
 assert.equal(L.dock.length,4);
 assert.ok(L.pages[0].items.length>=3);
 run(`applyDrop({desc:{kind:'app',id:'app2'}}, {kind:'onto', targetId:'app3', el:null})`);
 const L2=run(`JSON.parse(JSON.stringify(homeState.layout))`);
 assert.ok(L2.pages[0].items.some(i=>i.t==='folder'&&i.apps.join()==='app3,app2'));
 run(`applyDrop({desc:{kind:'app',id:'app4'}}, {kind:'zone', zone:'hide'})`);
 assert.ok(run(`homeState.layout.hidden.includes('app4')`));
 run(`applyDrop({desc:{kind:'app',id:'app5'}}, {kind:'dock', index:0})`);
 assert.ok(!run(`homeState.layout.dock.includes('app5')`), 'dock penuh ditolak');
 run(`openDrawer(); renderDrawer('app'); closeDrawer();`);
});

test('home closes clean overlays and routes dirty overlays through back confirmation', () => {
 const run=s=>vm.runInContext(s,ctx);
 const originalCloseAll=ctx.closeAllOv;
 const originalBack=ctx.osBack;
 const originalView=ctx.S.view;
 let closed=0, backed=0;
 ctx.closeAllOv=()=>{closed++;ctx.ovs.length=0;};
 ctx.ovs=[{dirty:()=>false}];
 try {
  run(`goOSHome()`);
  assert.equal(closed,1);
  assert.equal(ctx.S.view,'home');
  ctx.S.view='files';
  ctx.ovs=[{dirty:()=>true}];
  ctx.osBack=()=>{backed++;};
  run(`goOSHome()`);
  assert.equal(backed,1);
  assert.equal(closed,1);
  assert.equal(ctx.S.view,'files');
 } finally {
  ctx.ovs.length=0;
  ctx.closeAllOv=originalCloseAll;
  ctx.osBack=originalBack;
  ctx.S.view=originalView;
 }
});

test('task manager: app tetap hidup, resume, evict LRU, kill dari recent', async () => {
 const run=s=>vm.runInContext(s,ctx);
 await run(`openOSApp(osAppById('app1'))`);
 assert.equal(run(`taskInstances.size`),1);
 run(`goOSHome()`);
 assert.ok(run(`taskInstances.has('app1')`), 'tidak dihancurkan saat ke home');
 await run(`openOSApp(osAppById('app1'))`);
 assert.equal(run(`taskInstances.size`),1, 'instance dipakai ulang');
 const names=run(`taskInstances.get('app1').frame.posted`).map(m=>m.name);
 assert.deepEqual(names,['pause','resume']);
 run(`window.RH_SETTINGS={apps:{maxLive:2}}`);
 for(const n of [2,3,4]) await run(`openOSApp(osAppById('app${n}'))`);
 await new Promise(r=>setTimeout(r,50));
 const alive=run(`[...taskInstances.keys()]`);
 assert.equal(alive.length,2);
 assert.ok(alive.includes('app4'), 'app aktif tidak boleh di-evict');
 assert.ok(run(`recentOSApps.includes('app1')`), 'evict tidak menghapus dari recent');
 run(`removeRecentOSApp('app4')`);
 await new Promise(r=>setTimeout(r,300));
 assert.ok(!run(`taskInstances.has('app4')`));
 assert.ok(!run(`recentOSApps.includes('app4')`));
});

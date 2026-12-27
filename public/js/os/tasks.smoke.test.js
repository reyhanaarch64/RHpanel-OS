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
 caches:null,window:{},S:{view:'home',token:'t',selecting:false,sel:new Set()},$,h:(t,c,x)=>{const e=mk();if(c)e.cls.add(c);return e},ic:()=>mk(),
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
vm.runInContext(fs.readFileSync(require('path').join(__dirname,'..','files','actions.js'),'utf8'),ctx);
vm.runInContext(`installedOSApps=[1,2,3,4,5,6].map(n=>({id:'app'+n,name:'App'+n}));`,ctx);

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
 for (const page of ['root','appearance','wallpaper','language','home','apps','tools','security','system','backup','about']) {
   run(`settingsStack.length=0; pushSettings('${page}')`);
   await new Promise(r=>setTimeout(r,30));
 }
 run(`setSetting('fontScale',1.2); setSetting('accent','#ff453a'); setSetting('iconShape','circle'); setSetting('reduceMotion',true);`);
 assert.equal(run(`document.documentElement.dataset.iconShape`),'circle');
 assert.equal(run(`cfg().fontScale`),1.2);
 run(`renderPublicApp([{name:'a.txt',type:'file',active:true,exists:true,size:3,hits:1,path:'/a.txt',url:'u'}])`);
 assert.ok(calls.some(c=>c==='GET /security'));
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

import {createServer,createConnection} from 'node:net';
import {chmodSync,lstatSync,unlinkSync,writeFileSync,readFileSync,readdirSync,existsSync} from 'node:fs';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {agyExecutable,privateDir,root,prepareGeneration,recordStatus,errorNotifier,isolationBinding,readPrivate,publish,settings,command,startStamp,keyNames,readKeychainKey,sameMinor} from './config.mjs';
import {targets,attach,verify} from './desktop.mjs';
import {characters,pairing,stopInbox,history,turnSkip,userDigest} from './turns.mjs';
import {allowFallback,rest,acpOptions,openACP,allowedTools} from './providers.mjs';

// 两轮实测冷启动加首轮约 10 秒，热会话最慢约 10 秒。
export function predictionWindow(cancelSignal){
  const total=14000,limit=AbortSignal.timeout(12000);
  const signal=AbortSignal.any([cancelSignal,AbortSignal.timeout(total)]);
  return {end:Date.now()+total,signal,limit,budget:AbortSignal.any([signal,limit])};
}
export function predictionSkip(page,signal){
  if(signal?.aborted)return 'cancelled';
  if(page.phase!=='final'&&page.phase!=='draft')return page.phase==='busy'?'not_idle':'stale';
  return turnSkip(page.user);
}
export async function predictionCurrent(doc,p,signal){
  const v=await doc.page.poll();
  return v?.key===p.key&&v.id===p.id&&(v.phase==='final'||v.phase==='draft')&&!signal.aborted;
}

export async function predictACP(item,request,{open,signal,current,verified,onRequest,onOutput}){
  try{
    if(request.reset||!item.session){
      item.session?.close();
      item.session=await open();
    }
    if(!await current())return {kind:'skip',reason:'stale'};
    if(!verified())throw Error('isolation');
    onRequest(request.prompt);
    const result=await item.session.predict(request.prompt,signal,onOutput);
    signal.throwIfAborted();
    if(!verified())throw Error('isolation');
    request.commit();
    item.time=Date.now();
    return result;
  }catch(e){
    item.session?.close();
    item.session=null;
    throw e;
  }
}
const delay=ms=>new Promise(r=>setTimeout(r,ms));
async function endpoint(name,handler,timeoutMs=250){
  const path=join(root,name);
  if(existsSync(path)){
    const st=lstatSync(path);
    if(!st.isSocket()||st.uid!==process.getuid()||(st.mode&0o077))throw Error('socket');
    const stale=await new Promise(resolve=>{
      const c=createConnection(path),finish=result=>{c.destroy();resolve(result)};
      c.setTimeout(200,()=>finish(false));c.once('connect',()=>finish(false));c.once('error',e=>finish(e.code==='ECONNREFUSED'));
    });
    if(!stale||lstatSync(path).ino!==st.ino)throw Error('active');
    unlinkSync(path);
  }
  const server=createServer({allowHalfOpen:true},socket=>{
    let buffer='',done=false;
    socket.setEncoding('utf8').setTimeout(timeoutMs,()=>socket.destroy());
    socket.on('error',()=>socket.destroy()).on('data',s=>{
      buffer+=s;
      if(buffer.length>16384)return socket.destroy();
      if(!done&&buffer.includes('\n')){
        done=true;
        try{socket.end(handler(JSON.parse(buffer))?'ok\n':'no\n')}catch{socket.destroy()}
      }
    }).on('end',()=>socket.end());
  });
  await new Promise((ok,no)=>{server.once('error',no);server.listen(path,ok)});
  chmodSync(path,0o600);return server;
}

export const agentSpec='---\nname: next-prompt\ndescription: 预测一条用户消息\nmainAgent: true\nsubagent: false\nexcludeDefaultComponents: true\ntools: []\ninheritMcp: false\ninheritCustomizations: false\n---\n只预测用户下一句话。\n';
export function prepareRunner(runner=join(root,'runner')){
  privateDir(runner);
  for(const part of ['work','gemini','gemini/config','gemini/config/agents'])privateDir(join(runner,part));
  if(readdirSync(join(runner,'work')).length)throw Error('isolation');
  const spec=join(runner,'gemini/config/agents/next-prompt.md');
  try{writeFileSync(spec,agentSpec,{mode:0o600,flag:'wx'})}catch(e){if(e.code!=='EEXIST')throw e}
  if(!lstatSync(spec).isFile()||readFileSync(spec,'utf8')!==agentSpec)throw Error('isolation');
  return runner;
}
export function buildIdentity({requireCli=true}={}){
  const app=command('/usr/libexec/PlistBuddy',['-c','Print CFBundleShortVersionString','/Applications/Antigravity.app/Contents/Info.plist']);
  let cli;
  try{cli=command(agyExecutable(),['--version'])}catch(e){if(requireCli)throw e}
  return {app,cli,adapter:1};
}
export {allowedTools};
export function isolationValid(evidence,builds,proof){
  if(!proof?.isolated||!proof.zeroTools||!proof.cleanSidebar)return false;
  return allowedTools(evidence?.effectiveTools)&&
    evidence.accountVerified===true&&evidence.policy===agentSpec&&sameMinor(evidence.app,builds.app)&&
    sameMinor(evidence.cli,builds.cli)&&evidence.adapter===builds.adapter&&evidence.binding===isolationBinding();
}
export function effectiveConfig(config,instance){
  return instance.eligible?config:{...config,fallbackMode:'manual',fallbackProvider:null};
}
export function apiKey(name,keys,keychainMisses,readKey=readKeychainKey){
  const supplied=keys.get(name);
  if(supplied)return supplied;
  if(keychainMisses.has(name))return null;
  const key=readKey(name);
  if(key)keys.set(name,key);
  else keychainMisses.add(name);
  return key;
}
export async function predictLive(provider,{eligible,proof,acp,api,signal,cancelSignal,event}){
  if(provider==='acp')return acp();
  if(!eligible||!['openai','gemini'].includes(provider)||proof[provider]!==true)return null;
  const name=provider==='openai'?keyNames[0]:keyNames[1];
  try{
    const result=await api(provider,name);
    if(result)event('rest_ok',undefined,provider);
    return result;
  }catch(e){
    const failure=e?.message;
    const reason=cancelSignal.aborted?'cancelled':signal.aborted?'timeout':
      ['auth','rate_limit','unavailable','protocol','config','context'].includes(failure)?failure:'offline';
    event('rest_err',reason,provider);
  }
}
export function canAttach(config,builds){
  const proof=config?.proof;
  if(!proof||!sameMinor(proof.app,builds.app)||proof.adapter!==builds.adapter)return false;
  if(!['openai','gemini'].includes(config.primary)&&!sameMinor(proof.cli,builds.cli))return false;
  if(config.mode==='fixed')return typeof config.testConversation==='string'&&config.testConversation.trim()!=='';
  return config.mode==='live'&&!!proof.transaction&&!!proof.finalState;
}
export function rememberSuggestion(cache,p,text){
  if(!p.source||p.ignored)return;
  cache.delete(p.id);
  cache.set(p.id,{source:p.source,userDigest:userDigest(p.user),assistantDigest:userDigest(p.assistant),text});
  if(cache.size>20)cache.delete(cache.keys().next().value);
}
export async function offerSuggestion(doc,key,text,end){
  // 草稿里暂存的建议也算已交给页面，实际显示由页面事件计数。
  doc.offeredKey=key;
  return await doc.page.offer(key,text,end)===true;
}
function cancel(doc){doc.prediction?.ctrl.abort();doc.prediction=null;doc.latest=null}
export async function trackPrediction(doc,p,catchUp,predict){
  const ctrl=new AbortController(),job={ctrl,page:p,retrySignal:null};
  doc.prediction=job;
  try{
    return await predict(ctrl,async (signal,request)=>{
      if(!catchUp)job.retrySignal=signal;
      try{return await request()}finally{job.retrySignal=null}
    });
  }finally{if(doc.prediction===job)doc.prediction=null}
}
export function changeActiveChat(doc,id,catchUps,now=Date.now){
  doc.activeId=id;
  const job=doc.prediction,p=job?.page;
  if(!p?.active||p.id===id)return;
  // 只有切走时仍在等待的前台预测，才可以在同一轮补跑。
  if(p.source&&job.retrySignal&&!job.retrySignal.aborted){
    catchUps.delete(p.id);
    catchUps.set(p.id,{source:p.source,userDigest:userDigest(p.user),assistantDigest:userDigest(p.assistant),expiresAt:now()+30_000});
    if(catchUps.size>20)catchUps.delete(catchUps.keys().next().value);
  }
  cancel(doc);
}
export async function pollPage(doc,cache,onPaired,{catchUps,ready=()=>true,now=Date.now}={}){
  const p=await doc.page.poll();
  if(catchUps&&typeof p?.active==='boolean')changeActiveChat(doc,p.active?p.id:null,catchUps,now);
  if(p?.key!==doc.latest?.key||(p?.phase==='busy'&&doc.prediction)){cancel(doc);doc.latest=p}
  const digest=p&&userDigest(p.user);
  doc.pair.page(p?{...p,user:digest}:null);
  const paired=doc.pair.take();
  const saved=p&&cache.get(p.id);
  const sameSource=saved&&saved.source===p.source;
  let pending=p&&catchUps?.get(p.id);
  if(pending&&(pending.expiresAt<=now()||p.ignored||
      (p.source&&pending.source!==p.source)||pending.userDigest!==digest||
      (p.phase==='final'&&pending.assistantDigest!==userDigest(p.assistant)))){
    catchUps.delete(p.id);pending=null;
  }
  if(p?.ignored){if(sameSource)cache.delete(p.id);return}
  if(!p||p.key===doc.offeredKey||(p.phase!=='final'&&!(p.phase==='draft'&&paired)))return;
  if(sameSource&&saved.userDigest===digest&&saved.assistantDigest===userDigest(p.assistant)){
    // 重连后的页面用自己的轮次校验，已完成的建议不再沿用模型请求的截止时间。
    if(pending)catchUps.delete(p.id);
    if(p.phase==='final')await offerSuggestion(doc,p.key,saved.text,Number.MAX_SAFE_INTEGER);
  }else if(p.phase==='draft'){
    if(pending)catchUps.delete(p.id);
    onPaired(p);
  }else if(pending&&p.active&&pending.source===p.source){
    // 上一次 ACP 取消还在清理时，等会话释放后再消费。
    if(!ready(p))return;
    catchUps.delete(p.id);onPaired(p,true);
  }else if(paired)onPaired(p);
}
export async function run(){
  process.umask(0o077);privateDir();
  const builds=buildIdentity({requireCli:false}), docs=new Map(),pool=new Map(),keys=new Map(),tasks=new Map(),catchUps=new Map();
  const keychainMisses=new Set();
  const notifier=errorNotifier();
  let active=true,instance,config,configKey,ls,eligible=false,lastDiscovery=0;
  const stats={requests:0,deltaChars:0,shown:0,usage:null};
  let suggestions=new Map();
  function discard(k){const item=pool.get(k);item?.session?.close();pool.delete(k)}
  async function detach(id){
    const doc=docs.get(id);if(!doc)return;docs.delete(id);cancel(doc);
    try{await doc.page.close()}catch{}
  }
  function revoke(){eligible=false;keys.clear();keychainMisses.clear();catchUps.clear();for(const d of docs.values())cancel(d);for(const k of pool.keys())discard(k)}
  const routeFor=id=>JSON.stringify([instance.generation,id,config.acpModel,configKey]);
  function status(stage,fields){
    try{recordStatus(stage,{mode:config?.mode,...fields})}
    catch{console.error('无法写入预测诊断文件')}
    notifier.observe(stage,fields);
  }
  let inbox=stopInbox(Date.now,status);
  const stop=await endpoint('stop.sock',e=>{
    const id=e?.id;
    status('hook_received',{id});
    if(e?.v!==1||typeof id!=='string'||!id||typeof e.user!=='string'||!/^[a-f0-9]{64}$/.test(e.user)||
       !Number.isSafeInteger(e.time)||e.time>Date.now()){
      status('hook_dropped',{id,reason:e?.drop==='not_idle'?'not_idle':'invalid'});return false;
    }
    const front=[...docs.values()].find(doc=>doc.activeId===id);
    inbox.stop(e,front?.id);
    return true;
  },500);
  let keyServer;
  try{
    keyServer=await endpoint('keys.sock',e=>{
      if(!eligible||e.generation!==instance?.generation||readPrivate('instance.json').generation!==e.generation)return false;
      verify(instance);
      if(!ls||startStamp(Number(ls.split('/')[0]))!==ls.slice(ls.indexOf('/')+1)) {revoke();return false}
      for(const k of keyNames)if(typeof e.keys?.[k]==='string'&&e.keys[k])keys.set(k,e.keys[k]);
      return keys.size>0;
    });
    const shutdown=()=>{active=false;revoke();stop.close();keyServer.close()};
    process.once('SIGTERM',shutdown);process.once('SIGINT',shutdown);
    async function predict(doc,p,cache,ctrl,recoverWhile){
      const {end,signal,limit,budget}=predictionWindow(ctrl.signal);
      const current=async()=>{
        if(signal.aborted||!active||!canAttach(config,builds)||JSON.stringify(settings())!==configKey)return false;
        return predictionCurrent(doc,p,signal);
      };
      const c=effectiveConfig(config,instance),started=Date.now();
      function event(stage,reason,provider=c.primary){
        status(stage,{id:p.id,mode:c.mode,provider,reason,elapsedMs:Date.now()-started});
      }
      const pairs=p.pairs;
      const skip=predictionSkip(p,signal);
      if(skip||!pairs.length||!await current()){event('predict_skip',skip??(pairs.length?'stale':'empty'));return}
      let providerUsed=c.primary;
      async function api(provider,name,canRecover=false){
        providerUsed=provider;
        if(!await current())return null;
        const discovered=await targets(instance);
        if(!eligible||!discovered.some(t=>t.id===doc.id&&t.ls===ls)){revoke();return null}
        if(!await current()||!eligible)return null;
        const key=apiKey(name,keys,keychainMisses);
        if(!key)return null;
        const request=()=>rest({provider,...c[provider],key,pairs,firstUser:p.firstUser,signal});
        return canRecover?recoverWhile(signal,request):request();
      }
      const live={eligible,proof:c.proof,signal,cancelSignal:ctrl.signal,event};
      async function acp(){
        const verified=()=>{
          try{return isolationValid(readPrivate('acp-validation.json'),builds,c.proof)}
          catch{return false}
        };
        if(!verified()){event('predict_skip','isolation');return}
        const route=routeFor(p.id);
        if(tasks.has(route)){event('predict_skip','busy');return}tasks.set(route,ctrl);
        try{
          let item=pool.get(route);
          if(!item){item={history:history(),time:Date.now()};pool.set(route,item)}
          const req=item.history.prepare(route,pairs,p.lineage,characters,p.firstUser);
          if(!req.prompt){event('predict_skip','empty');return}
          event('acp_start');
          const open=()=>{
            const runner=prepareRunner();
            privateDir(join(runner,'gemini/app'));
            return openACP(acpOptions(runner,{agent:'next-prompt'},c.proof),budget,c.acpModel);
          };
          const candidate=await recoverWhile(budget,()=>predictACP(item,req,{open,signal:budget,current,verified,onRequest(prompt){
            stats.requests++;stats.deltaChars+=characters(prompt);
          }}));
          if(candidate.kind==='skip'){event('predict_skip',candidate.reason);return}
          event(candidate.kind==='suggestion'?'acp_ok':'acp_'+candidate.kind);
          if(candidate.kind==='suggestion')return candidate;
        }catch(e){
          discard(route);
          const reason=ctrl.signal.aborted?'cancelled':limit.aborted?'timeout':e.message;
          event('acp_err',reason);
          if(allowFallback({...c,eligible,isolated:c.proof.isolated,valid:!signal.aborted&&verified(),remaining:end-Date.now()},reason))
            return await predictLive(c.fallbackProvider,{...live,eligible,api});
        }finally{tasks.delete(route)}
      }
      let candidate;
      if(c.mode==='fixed'&&p.id===c.testConversation)candidate={kind:'suggestion',text:'把这两种方案的成本列一下'};
      else if(c.mode==='live')candidate=await predictLive(c.primary,{...live,acp,api:(provider,name)=>api(provider,name,true)});
      else candidate=null;
      if(candidate===undefined)return;
      if(!candidate){event('predict_skip','empty',providerUsed);return}
      if(candidate.kind!=='suggestion'){event('predict_skip',candidate.kind,providerUsed);return}
      if(p.phase==='final')rememberSuggestion(cache,p,candidate.text);
      if(!await current()){event('predict_skip','stale');return}
      if(p.phase==='draft')rememberSuggestion(cache,p,candidate.text);
      if(doc.offeredKey===p.key)return;
      event('offered',undefined,providerUsed);
      if(!await offerSuggestion(doc,p.key,candidate.text,end))event('hidden','not_visible',providerUsed);
    }
    while(active){
      try{
        const next=readPrivate('instance.json');
        let cfg;
        try{cfg=settings()}catch{throw Error('config')}
        const key=JSON.stringify(cfg);
        if(instance?.generation!==next.generation||configKey!==key){
          const changed=instance?.generation!==next.generation;
          suggestions=new Map();catchUps.clear();
          if(instance)inbox=stopInbox(Date.now,status);
          if(changed){revoke();ls=null;verify(next);prepareGeneration(instance?.generation,next)}
          for(const id of docs.keys())await detach(id);
          for(const k of pool.keys())discard(k);
          instance=next;config=cfg;configKey=key;lastDiscovery=0;
        }
        if(Date.now()-lastDiscovery>=900){
          const found=await targets(instance);lastDiscovery=Date.now();
          const currentLs=found[0]?.ls;
          if(ls&&ls!==currentLs)revoke();
          if(!ls&&currentLs&&instance.eligible){
            const claim=join(root,'claim-'+instance.generation);
            try{
              let ancestor=process.ppid;
              for(let depth=0;depth<10&&ancestor>1&&ancestor!==Number(currentLs.split('/')[0]);depth++){
                ancestor=Number(command('/bin/ps',['-p',String(ancestor),'-o','ppid=']));
              }
              if(ancestor!==Number(currentLs.split('/')[0]))throw Object.assign(Error('sidecar-owner'),{code:'EEXIST'});
              writeFileSync(claim,'',{flag:'wx',mode:0o600});eligible=true;
              publish('peer.json',{generation:instance.generation,pid:process.pid,stamp:startStamp(process.pid)});
            }catch(e){if(e.code!=='EEXIST')throw e}
          }
          ls=currentLs;
          for(const id of docs.keys())if(!found.some(t=>t.id===id&&t.ls===docs.get(id).ls))await detach(id);
          if(canAttach(config,builds)){
            for(const t of found)if(!docs.has(t.id)){
              const doc={id:t.id,pair:pairing(Date.now,inbox,t.id),ls:t.ls,activeId:null};
              doc.page=await attach(t,config.mode==='fixed'?config.testConversation:null,(stage,id)=>{
                if(stage==='shown')stats.shown++;
                status(stage,{id});
              },id=>changeActiveChat(doc,id,catchUps));
              docs.set(t.id,doc);
            }
          }else status('error',{reason:'ineligible'});
        }
        for(const [id,doc] of docs){
          try{
            await pollPage(doc,suggestions,(p,catchUp)=>{
              status('paired',{id:p.id,reason:catchUp?'catch_up':undefined});
              const cache=suggestions;
              void trackPrediction(doc,p,catchUp,(ctrl,recoverWhile)=>predict(doc,p,cache,ctrl,recoverWhile))
                .catch(()=>status('error',{id:p.id,reason:'prediction'}));
            },{catchUps,ready:p=>!tasks.has(routeFor(p.id))});
          }catch{status('error',{reason:'page'});await detach(id)}
        }
        for(const [k,item] of pool)if(!tasks.has(k)&&(Date.now()-item.time>600000||pool.size>8))discard(k);
      }catch(e){status('error',{reason:['isolation','config'].includes(e.message)?e.message:'discovery'});revoke();for(const id of docs.keys())await detach(id)}
      inbox.expire();
      await delay(120);
    }
  }finally{for(const id of docs.keys())await detach(id);revoke();stop.close();keyServer?.close()}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  if(process.argv[2]==='--validation-info'){
    privateDir();prepareRunner();
    console.log(JSON.stringify({versions:buildIdentity(),binding:isolationBinding(),policy:agentSpec},null,2));
  }else run().catch(()=>{console.error('预测服务未就绪');process.exitCode=1});
}

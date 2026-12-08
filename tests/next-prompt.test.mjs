import test from 'node:test';
import assert from 'node:assert/strict';
import fs, { existsSync } from 'node:fs';
import {tmpdir,homedir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import childProcess, { spawnSync } from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import {EventEmitter} from 'node:events';

const sentence = '把这两种方案的成本列一下';
const promptData = prompt => JSON.parse(prompt.slice(prompt.lastIndexOf('\n')+1));
async function moduleFor(name) {
  const path = new URL('../sidecars/predictor/' + name + '.mjs', import.meta.url);
  assert.ok(existsSync(path), '需要实现 ' + name);
  return import(path);
}

async function editor() {
  const { composer } = await moduleFor('composer');
  let draft = '', focused = true, blocked = false, owner = 'A', visible = '', edits = 0;
  const frames = [], undo = [], redo = [];
  const state = composer({
    read: () => ({owner, focused, blocked, draft}),
    render: text => {visible = text},
    insert(text) { undo.push(draft); draft = text; edits++; return true },
    frame: callback => frames.push(callback)
  });
  const lease = state.lease();
  state.offer(lease, sentence);
  return { state, lease, key: (extra = {}) => state.key({key:'Tab', isTrusted:true, ...extra}),
    visible: () => visible, edits: () => edits, draft: () => draft,
    undo() { redo.push(draft); draft = undo.pop() }, redo() { draft = redo.pop() },
    draftTo(text) { draft = text }, block() { blocked = true }, blur() {focused = false},
    switch() {owner = 'B'}, frames };
}
test('T1 一次接受只改草稿，可撤销、重做', async () => {
  const e = await editor();
  assert.equal(e.draft(), ''); assert.equal(e.visible(), sentence);
  assert.equal(e.key(), true); assert.equal(e.edits(), 1);
  assert.equal(e.draft(), sentence); e.undo(); assert.equal(e.draft(), '');
  e.state.input('historyUndo'); assert.equal(e.visible(), sentence);
  e.redo(); e.state.input('historyRedo'); assert.equal(e.draft(), sentence); assert.equal(e.visible(),'');
});
test('T2 草稿、附件、菜单和原生按键', async () => {
  for (const text of [' ', '粘贴', '听写']) {
    const e = await editor(); e.draftTo(text); e.state.input(); assert.equal(e.visible(),''); assert.equal(e.key(),false);
    e.draftTo(''); e.state.input(); assert.equal(e.visible(),sentence); assert.equal(e.key(),true); assert.equal(e.draft(),sentence);
  }
  const e = await editor();
  assert.equal(e.key({shiftKey:true}), false); assert.equal(e.key({key:'ArrowRight'}), false);
  assert.equal(e.key({key:'Escape'}), false); assert.equal(e.key(), false);
  const b = await editor(); b.block(); assert.equal(b.key(), false);
});
test('Esc 在草稿非空时也作废本轮建议',async()=>{
  const e=await editor();e.draftTo('草稿');e.state.input();e.key({key:'Escape'});
  e.draftTo('');e.state.input();assert.equal(e.visible(),'');assert.equal(e.key(),false);
});
test('Tab 读取最新草稿，删空后恢复原建议',async()=>{
  const {composer}=await moduleFor('composer');
  let draft='',visible='',inserted=0,reads=0;
  const state=composer({
    read(){reads++;return {owner:'A',focused:true,draft}},
    render(text){visible=text;return true},
    insert(){inserted++;return true}
  });
  const tab={key:'Tab',isTrusted:true};
  state.offer(state.lease(),sentence);
  assert.equal(visible,sentence);
  draft='刚输入';
  reads=0;
  assert.equal(state.key(tab),false);
  assert.equal(reads,1);
  assert.equal(draft,'刚输入');
  assert.equal(inserted,0);
  assert.equal(visible,'');
  draft='';
  state.input('deleteContentBackward');
  assert.equal(visible,sentence);
  assert.equal(state.key(tab),true);
  assert.equal(inserted,1);
});
test('T3 组合输入保护到下一帧，旧帧不能恢复', async () => {
  const e = await editor();
  assert.equal(e.key({isComposing:true}), false); assert.equal(e.key({keyCode:229}), false);
  e.state.start(); e.draftTo('ni');
  for (let i=0;i<2;i++) e.state.input('insertCompositionText');
  assert.equal(e.visible(), ''); assert.equal(e.key({key:'Escape'}), false);
  e.draftTo(''); e.state.end(); assert.equal(e.key(), false);
  e.state.start(); e.frames.shift()(); assert.equal(e.key(), false);
  e.state.end(); e.frames.shift()(); assert.equal(e.visible(), sentence);
  e.state.start(); e.draftTo('你'); e.state.end(); e.frames.shift()(); e.draftTo('');
  e.state.input();assert.equal(e.visible(),sentence);assert.equal(e.key(),true);
});
test('T4 不同窗口与编辑器租约独立，重挂和迟到失效', async () => {
  const a=await editor(), b=await editor();
  a.switch(); assert.equal(a.key(), false); a.state.offer(a.lease,sentence);
  assert.equal(a.visible(),''); assert.equal(b.visible(),sentence);
  b.blur(); b.state.refresh(); assert.equal(b.key(),false);
});
test('T5 单轮无导航，编辑重发相同正文；仅最终配对一次',async()=>{
  const { generations, pairing } = await moduleFor('turns');
  const id=generations(), reply={}, body={};
  const original=id('A',reply,body,['1','2'],'相同');
  assert.equal(original,id('A',reply,body,['1','2'],'相同'));
  assert.equal(id('A',null,null,[],''),null);
  const next=id('A',{},{},['1','2'],'相同'); assert.notEqual(next,original);
  for(const order of ['page-first','hook-first']) {
    let now=0; const match=pairing(()=>now);
    match.page({key:original,id:'A',user:'abc',phase:'busy'}); match.stop({id:'A',user:'abc',time:now});
    now=5000; assert.equal(match.take(),null);
    match.page(null); match.page({key:next,id:'A',user:'abc',phase:'busy'});
    const final=()=>match.page({key:next,id:'A',user:'abc',phase:'final'});
    const stop=()=>match.stop({id:'A',user:'abc',time:now});
    if(order==='page-first'){final();stop()} else {stop();final()}
    assert.equal(match.take(),next); stop(); assert.equal(match.take(),null);
  }
  for(const terminationReason of ['NO_TOOL_CALL','ERROR','USER_CANCELED','MAX_INVOCATIONS']){
    const run=spawnSync(process.execPath,['hooks/stop.mjs'],{input:JSON.stringify({hookEventName:'Stop',terminationReason,conversationId:'test',fullyIdle:true,lastUserInput:'测试',continuationActive:true}),encoding:'utf8',env:{...process.env,HOME:'/uninstalled-next-prompt-fixture'},timeout:1000});
    assert.equal(run.status,0); assert.deepEqual(JSON.parse(run.stdout),{decision:''});
  }
});
test('T6 增量仅提交正常终态，改写、分支和虚拟列表重建',async()=>{
  const {history}=await moduleFor('turns'); const h=history();
  const a={key:'1',user:'U1',assistant:'A1'},b={key:'2',user:'U2',assistant:'A2'};
  let req=h.prepare('A',[a]); assert.equal(req.reset,true); req.commit();
  req=h.prepare('A',[a,b]); assert.deepEqual(promptData(req.prompt),[{user:'U2',assistant:'A2'}]); req.commit();
  assert.equal(h.prepare('A',[a,b]).prompt,'');
  assert.equal(h.prepare('A',[{...a,user:'edit'},b]).reset,true);
  assert.equal(h.prepare('A',[b]).reset,true); assert.equal(h.prepare('B',[a,b]).reset,true);
});
test('T7 ACP 逐行乱序、错误会话、取消及退出',async()=>{
  const {rpc}=await moduleFor('providers'); const sent=[], peer=rpc(x=>sent.push(x));
  const a=peer.prompt('P1','one'), b=peer.prompt('P2','two');
  await assert.rejects(peer.prompt('P1','overlap'));
  function chunk(sessionId,text,sessionUpdate='agent_message_chunk'){peer.line(JSON.stringify({jsonrpc:'2.0',method:'session/update',params:{sessionId,update:{sessionUpdate,content:{type:'text',text}}}}))}
  chunk(undefined,'bad'); chunk('other','bad');chunk('P1','bad','agent_thought_chunk'); chunk('P2','two');
  peer.line(JSON.stringify({id:sent[1].id,result:{stopReason:'end_turn'}})); assert.equal(await b,'two');
  peer.cancel('P1'); chunk('P1','late'); peer.line(JSON.stringify({id:sent[0].id,result:{stopReason:'end_turn'}}));
  assert.equal(await a,null); await assert.rejects(peer.prompt('P1','again'));
  const lost=peer.prompt('P3','lost'); peer.close(); await assert.rejects(lost);
});
test('T8 REST 严格检查终止原因，仅接受完整单行正文',async()=>{
  const {resultText}=await moduleFor('providers');
  for(const finish_reason of ['stop','length',undefined]){
    for(const content of ['下一句','两行\n文字','']) {
      const response={choices:[{finish_reason,message:{content}}]};
      if(finish_reason!=='stop')assert.throws(()=>resultText('openai',response),/protocol/);
      else assert.deepEqual(resultText('openai',response),content==='下一句'?{kind:'suggestion',text:content}:{kind:'filtered'});
    }
  }
  assert.throws(()=>resultText('openai',{choices:[{finish_reason:'stop',message:{content:'x',refusal:'no'}}]}),/protocol/);
  for(const finishReason of ['STOP','MAX_TOKENS',undefined]){
    const response={candidates:[{finishReason,content:{parts:[{thought:true,text:'私有'},{text:'下一句'}]}}]};
    if(finishReason==='STOP')assert.deepEqual(resultText('gemini',response),{kind:'suggestion',text:'下一句'});
    else assert.throws(()=>resultText('gemini',response),/protocol/);
  }
});
for(const [name,results,decision,expected] of [
  ['8a',['timeout','NEXT_PROMPT_OPENAI_KEY'],true,'block'],
  ['8b',['timeout','clean'],true,'acp-only'],
  ['8c',['unknown','clean'],false,'exit'],
  ['8c-close',['timeout'],undefined,'exit'],
  ['8-clean',['clean','clean'],false,'eligible']
])test('T'+name+' 冷启动决定',async()=>{
  const {coldPolicy}=await moduleFor('config'); assert.equal(coldPolicy(results,decision),expected);
});
test('T9 自动回退须已授权、短暂失败且仍有资格',async()=>{
  const {allowFallback}=await moduleFor('providers');
  const ok={primary:'acp',fallbackMode:'auto',fallbackProvider:'openai',eligible:true,isolated:true,valid:true,remaining:500};
  for(const reason of ['timeout','rate_limit','unavailable','none','filtered','auth','cancelled','isolation'])
    assert.equal(allowFallback(ok,reason),['timeout','rate_limit','unavailable'].includes(reason));
  for(const patch of [{eligible:false},{valid:false},{isolated:false},{remaining:0},{fallbackMode:'manual'},{fallbackProvider:null}])
    assert.equal(allowFallback({...ok,...patch},'timeout'),false);
});
function withDesktop(t,fixture,check){
  const instance={pid:11,stamp:'this launch',started:1700000000000};
  const stats={uid:process.getuid(),mode:0o100600,size:5,isFile:()=>true,
    birthtimeMs:instance.started-3*86400000,mtimeMs:instance.started+1,...fixture.stats};
  const mocks=[
    t.mock.method(fs,'openSync',()=>{
      if(fixture.openError)throw Object.assign(Error('秘密路径'),{code:fixture.openError});
      return 71;
    }),
    t.mock.method(fs,'fstatSync',()=>stats),
    t.mock.method(fs,'readFileSync',()=>fixture.port??'1234\n'),
    t.mock.method(fs,'closeSync',()=>{}),
    t.mock.method(childProcess,'spawnSync',(bin,args)=>{
      const stdout=bin==='/usr/sbin/lsof'?fixture.listeners??'p11\nn127.0.0.1:1234\n':{
        'lstart=':fixture.stamp??instance.stamp,
        'comm=':'/Applications/Antigravity.app/Contents/MacOS/Antigravity',
        'uid=':String(process.getuid())
      }[args.at(-1)];
      return {status:0,stdout};
    })
  ];
  syncBuiltinESMExports();
  try{check(instance)}finally{
    for(const method of mocks)method.mock.restore();
    syncBuiltinESMExports();
  }
}
test('T10 发现文件、监听者与顶层页面必须属于本次实例',async t=>{
  const {verify,validTarget}=await moduleFor('desktop');
  const invalid=[
    [{stats:{isFile:()=>false}},'端口文件不是常规文件或过大'],
    [{stats:{uid:-1}},'端口文件权限或属主不符'],
    [{stats:{mode:0o100644}},'端口文件权限或属主不符'],
    [{openError:'ENOENT'},'端口文件不存在'],
    [{port:'65536\n'},'端口文件中的端口无效'],
    [{stamp:'other launch'},'桌面进程身份或启动时间不匹配']
  ];
  for(const [fixture,message] of invalid)withDesktop(t,fixture,instance=>assert.throws(()=>verify(instance),{message}));
  const target={type:'page',url:'https://127.0.0.1:5555/'};
  assert.ok(validTarget(target,5555)); assert.equal(validTarget(target,4444),false);assert.equal(validTarget({...target,type:'webview'},5555),false);
});
test('T10 创建于三天前的端口文件在本次启动后被覆写时通过',async t=>{
  const {verify}=await moduleFor('desktop');
  withDesktop(t,{},instance=>assert.equal(verify(instance),1234));
});
test('T10 端口文件修改时间早于本次启动时报告具体原因',async t=>{
  const {verify}=await moduleFor('desktop');
  withDesktop(t,{stats:{mtimeMs:1699999999999,birthtimeMs:1700000000001}},instance=>
    assert.throws(()=>verify(instance),{message:'端口文件未在本次启动后更新'}));
});
test('T10 非环回监听或监听 PID 不符时报告具体原因',async t=>{
  const {verify}=await moduleFor('desktop');
  for(const listeners of ['p11\nn*:1234\n','p22\nn127.0.0.1:1234\n']){
    withDesktop(t,{listeners},instance=>
      assert.throws(()=>verify(instance),{message:'监听地址或进程 PID 不匹配'}));
  }
});
test('同次版本匹配允许省略补丁号，拒绝不同次版本及非法格式',async()=>{
  const {sameMinor}=await moduleFor('config');
  assert.equal(sameMinor('1.5.25','1.5.26'),true);
  assert.equal(sameMinor('2.38','2.38.1'),true);
  assert.equal(sameMinor('1.5.25','1.6.0'),false);
  assert.equal(sameMinor('2.38.0','2.39.0'),false);
  assert.equal(sameMinor('1.5.25','2.5.25'),false);
  for(const invalid of [undefined,1.5,'1','v1.5.25','1.5.25-beta','1.5.25.0','1.5.25\n']){
    assert.equal(sameMinor(invalid,'1.5.25'),false);
    assert.equal(sameMinor(invalid,invalid),false);
  }
});
test('固定灰字只需要匹配版本和指定会话，live 仍要求交互与终态证明',async()=>{
  const {canAttach}=await moduleFor('main');
  const builds={app:'2.38.0',cli:'1.5.25',adapter:1};
  const config={mode:'fixed',testConversation:'synthetic-only',proof:builds};
  assert.equal(canAttach(config,builds),true);
  assert.equal(canAttach({...config,testConversation:undefined},builds),false);
  assert.equal(canAttach({...config,testConversation:42},builds),false);
  assert.equal(canAttach(config,{...builds,cli:'other'}),false);
  assert.equal(canAttach({...config,mode:'live'},builds),false);
  assert.equal(canAttach({...config,mode:'live',proof:{...builds,transaction:true,finalState:true}},builds),true);
});
test('ACP 兼容补丁升级，外部主通道只检查桌面版本及接入证明',async()=>{
  const {canAttach}=await moduleFor('main');
  const proof={app:'2.38.0',cli:'1.5.25',adapter:1,transaction:true,finalState:true};
  const builds={app:'2.38.1',cli:'1.5.26',adapter:1};
  const acp={mode:'live',primary:'acp',proof};
  assert.equal(canAttach(acp,builds),true);
  assert.equal(canAttach(acp,{...builds,app:'2.39.0'}),false);
  assert.equal(canAttach(acp,{...builds,cli:'1.6.0'}),false);
  assert.equal(canAttach(acp,{...builds,cli:undefined}),false);
  for(const primary of ['openai','gemini']){
    const external={...acp,primary,proof:{...proof,cli:undefined}};
    assert.equal(canAttach(external,{...builds,cli:'1.6.0'}),true);
    assert.equal(canAttach(external,{...builds,cli:undefined}),true);
    assert.equal(canAttach(external,{...builds,app:'2.39.0'}),false);
    assert.equal(canAttach(external,{...builds,adapter:2}),false);
    for(const field of ['transaction','finalState'])
      assert.equal(canAttach({...external,proof:{...external.proof,[field]:false}},builds),false);
  }
});
test('T11 ACP 身份与零工具证明，拒绝外来能力请求',async()=>{
  const {rpc,acpOptions}=await moduleFor('providers');
  assert.throws(()=>acpOptions('/private/test',{},null));
  const sent=[], p=rpc(x=>sent.push(x));
  for(const method of ['fs/read_text_file','terminal/create','session/request_permission','tools/call']){
    p.line(JSON.stringify({id:method,method,params:{}}));
    assert.ok(sent.at(-1).error||sent.at(-1).result?.outcome?.outcome==='cancelled');
  }
});
test('隔离清单只接受空数组或唯一的 manage_task',async()=>{
  const {allowedTools}=await moduleFor('main');
  for(const [tools,ok] of [[[],true],[['manage_task'],true],[['manage_task','run_command'],false],
    [['read_file'],false],[['manage_task','manage_task'],false],[null,false],[undefined,false]]){
    assert.equal(allowedTools(tools),ok);
  }
});
test('钥匙串替换和默认缓存不改变绑定，策略或工具配置变化会失效',async t=>{
  const {isolationBinding}=await moduleFor('config');
  const runner='/synthetic/runner',gemini=runner+'/gemini',config=gemini+'/config';
  const entries=new Map([[runner,['gemini']],[gemini,['config']],[config,['agents']],[config+'/agents',[]]]);
  const keychain=join(homedir(),'Library/Keychains/login.keychain-db');
  const files=new Map([[config+'/agents/next-prompt.md','合成策略'],[keychain,'旧钥匙串']]);
  let keychainIno=41;
  const mocks=[
    t.mock.method(fs,'readdirSync',path=>[...entries.get(path)]),
    t.mock.method(fs,'readFileSync',path=>files.get(path)),
    t.mock.method(fs,'lstatSync',(path,options)=>{
      if(!entries.has(path)&&!files.has(path)){
        if(options?.throwIfNoEntry===false)return;
        throw Object.assign(Error('missing'),{code:'ENOENT'});
      }
      return {uid:process.getuid(),mode:entries.has(path)?0o700:0o600,dev:1,ino:path===keychain?keychainIno:path.length,
        ctimeNs:entries.get(path)?.length??1,size:files.get(path)?.length,
        isDirectory:()=>entries.has(path),isFile:()=>files.has(path)};
    })
  ];
  syncBuiltinESMExports();
  try{
    const before=isolationBinding(runner);
    keychainIno++;
    files.set(keychain,'新钥匙串');files.set(keychain+'-wal','事务');
    assert.equal(isolationBinding(runner),before);
    entries.get(gemini).push('app');entries.set(gemini+'/app',[]);
    entries.get(config).push('.migrated','mcp_config.json','config.json','projects');
    files.set(config+'/.migrated','');files.set(config+'/mcp_config.json','');
    files.set(config+'/config.json',JSON.stringify({plugins:{swarm:{enabled:true}}},null,2));
    entries.set(config+'/projects',[]);assert.equal(isolationBinding(runner),before);
    files.set(config+'/mcp_config.json','{"servers":["extra"]}');assert.notEqual(isolationBinding(runner),before);
    files.set(config+'/mcp_config.json','');files.set(gemini+'/app/settings.json','{}');
    assert.notEqual(isolationBinding(runner),before);
    files.delete(gemini+'/app/settings.json');files.set(config+'/agents/next-prompt.md','变更策略');
    assert.notEqual(isolationBinding(runner),before);
  }finally{for(const mock of mocks)mock.mock.restore();syncBuiltinESMExports()}
});
test('ACP 工具事件和权限请求立即取消，忽略迟到的正文、成功或错误',async()=>{
  const {rpc}=await moduleFor('providers');
  for(const event of ['tool_call','tool_call_update','session/request_permission','fs/read_text_file']){
    const sent=[],peer=rpc(message=>sent.push(message));
    const prediction=peer.prompt('s','合成数据');
    const request=event.includes('/');
    peer.line(JSON.stringify(request?{id:99,method:event,params:{sessionId:'s'}}:
      {method:'session/update',params:{sessionId:'s',update:{sessionUpdate:event,title:'manage_task'}}}));
    assert.equal(sent.at(-1).method,'session/cancel');
    if(event==='session/request_permission')assert.equal(sent[1].result.outcome.outcome,'cancelled');
    assert.equal(await prediction,null);
    peer.line(JSON.stringify({method:'session/update',params:{sessionId:'s',update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'迟到'}}}}));
    peer.line(JSON.stringify({id:sent[0].id,result:{stopReason:'end_turn'}}));
    peer.line(JSON.stringify({id:sent[0].id,error:{code:503}}));
    await assert.rejects(peer.prompt('s','再试'),/session/);
  }
});
test('建会话期间遇到权限请求立即作废，后续预测不会发出',async()=>{
  const {rpc}=await moduleFor('providers'),sent=[],p=rpc(message=>sent.push(message));
  const setup=p.call('session/new',{});
  p.line(JSON.stringify({id:8,method:'session/request_permission',params:{}}));
  await assert.rejects(setup,/isolation/);await assert.rejects(p.prompt('s','数据'),/offline/);
  assert.equal(sent.length,2);assert.equal(sent[1].result.outcome.outcome,'cancelled');
});
test('openACP 优先切到完整模型 ID，兼容旧配置选项，拒绝未公布的 ID',async()=>{
  const {openACP}=await moduleFor('providers'),model='gemini-4-hydrogen-low';
  const {history}=await moduleFor('turns');
  const {prompt}=history().prepare('model',[{user:'查询模型',assistant:'已查询'}]);
  function server(){
    const {session,unsupported}=JSON.parse(process.argv[1]);
    const send=v=>console.log(JSON.stringify(v));
    let selected='';
    require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
      const {id,method,params}=JSON.parse(line);
      switch(method){
        case 'initialize':return send({id,result:{protocolVersion:1}});
        case 'session/new':return send({id,result:{sessionId:'s',...session}});
        case 'session/set_model':
          if(unsupported)return send({id,error:{code:-32601}});
          selected=method+' '+params.modelId;break;
        case 'session/set_config_option':selected=method+' '+params.configId+' '+params.value;break;
        case 'session/prompt':
          send({method:'session/update',params:{sessionId:'s',update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:selected}}}});
          return send({id,result:{stopReason:'end_turn'}});
      }
      send({id,result:{}});
    });
  }
  const models={availableModels:[{modelId:model}]},configOptions=[{id:'model',category:'model',options:[{value:model}]}];
  const open=(session,id,unsupported=false)=>openACP({exe:process.execPath,args:['-e','('+server+')()',JSON.stringify({session,unsupported})],
    opts:{cwd:process.cwd(),stdio:['pipe','pipe','ignore']}},AbortSignal.timeout(3000),id);
  for(const [session,unsupported,expected] of [[{models,configOptions},false,'session/set_model'],
    [{...models,effectiveTools:['manage_task']},false,'session/set_model'],[{configOptions},false,'session/set_config_option model'],
    [{models,configOptions},true,'session/set_config_option model']]){
    const p=await open(session,model,unsupported);
    try{assert.deepEqual(await p.predict(prompt,AbortSignal.timeout(1000)),{kind:'suggestion',text:expected+' '+model})}finally{p.close()}
  }
  await assert.rejects(open({models,configOptions},'gemini-4-hydrogen-typo'),/config/);
  await assert.rejects(open({models,effectiveTools:['manage_task','read_file']},model).then(p=>p.close()),/isolation/);
});
test('T12 重复按键、断开及 REST 重定向',async()=>{
  const e=await editor(); assert.equal(e.key({repeat:true}),false); e.state.drop();
  e.state.offer(e.lease,sentence); assert.equal(e.key(),false);
  const {rest}=await moduleFor('providers'); let calls=0;
  for(const provider of ['openai','gemini']){
    await assert.rejects(rest({provider,base:'https://example.test',model:'fake',key:'test',pairs:[{user:'a',assistant:'b'}],signal:AbortSignal.timeout(500),fetcher:async(url,opts)=>{
      calls++;assert.equal(opts.redirect,'error');throw new Error('redirect');
    }}));
  }
  assert.equal(calls,2);
});
test('T5 最后一帧落后于 Stop，同次生成保留通知；旧代次的通知不跨代', async () => {
  const {pairing}=await moduleFor('turns');
  let time=53;const match=pairing(()=>time);
  const page={id:'A',user:'abc',generation:'document/reply/3',started:50,phase:'busy',key:'stream'};
  match.page(page);match.stop({id:'A',user:'abc',time});
  time++;match.page({...page,phase:'final',key:'final'});
  assert.equal(match.take(),'final');
  match.page({...page,generation:'document/reply/5',started:54,key:'new',phase:'busy'});
  match.page({...page,generation:'document/reply/5',started:54,key:'new',phase:'final'});
  assert.equal(match.take(),null);
});
test('T6 页面只剩一对时不把无证据的前缀当命中；有可见前缀才复用',async()=>{
  const {history}=await moduleFor('turns'), h=history();
  const a={key:'first',user:'一',assistant:'甲'},b={key:'next',user:'二',assistant:'乙'};
  h.prepare('local',[a]).commit();
  assert.deepEqual(promptData(h.prepare('local',[a,b]).prompt),[{user:b.user,assistant:b.assistant}]);
  assert.equal(h.prepare('local',[b]).reset,true);
});
test('T8 两家真实 HTTP 接收器仅收到选定的文字字段和专用假 Key',async()=>{
  const {createServer}=await import('node:http'), {rest}=await moduleFor('providers');
  const captured=[];
  const server=createServer(async(req,res)=>{
    let raw='';for await(const chunk of req)raw+=chunk;
    captured.push({url:req.url,headers:req.headers,raw});
    res.setHeader('content-type','application/json');
    res.end(JSON.stringify(req.url.includes('generateContent')?
      {candidates:[{finishReason:'STOP',content:{parts:[{text:'下一句'}]}}]}:
      {choices:[{finish_reason:'stop',message:{content:'下一句'}}]}));
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  try{
    for(const provider of ['openai','gemini']){
      assert.deepEqual(await rest({provider,base:'http://127.0.0.1:'+server.address().port,model:'fake',key:provider,
        pairs:[{user:'正文',assistant:'回答',id:'private-id',tool:'private-tool'}],signal:AbortSignal.timeout(1000)}),{kind:'suggestion',text:'下一句'});
      assert.doesNotMatch(captured.at(-1).raw,/private-/);
    }
    assert.deepEqual(captured.map(c=>c.url),['/v1/chat/completions','/v1beta/models/fake:generateContent']);
    assert.equal(captured[0].headers.authorization,'Bearer openai');
    assert.equal(captured[1].headers['x-goog-api-key'],'gemini');
  }finally{server.closeAllConnections();await new Promise(resolve=>server.close(resolve))}
});
test('T8b 实例未获外部权限时保留主通道并禁用自动回退',async()=>{
  const {effectiveConfig}=await moduleFor('main');
  for(const primary of ['openai','gemini','acp']){
    const c=effectiveConfig({primary,fallbackProvider:'openai',fallbackMode:'auto'},{eligible:false});
    assert.equal(c.primary,primary);assert.equal(c.fallbackProvider,null);assert.equal(c.fallbackMode,'manual');
  }
});
test('钥匙串仅在 macOS 查询专用账号，缺失或空白时返回 null',async t=>{
  const {keyNames,readKeychainKey}=await moduleFor('config');
  const [account]=keyNames;
  const run=t.mock.fn(()=>({status:0,stdout:' fixture-key\n'}));
  assert.equal(readKeychainKey(account,{platform:'darwin',run}),'fixture-key');
  assert.deepEqual(run.mock.calls[0].arguments,[
    '/usr/bin/security',['find-generic-password','-s','antigravity-next-prompt','-a',account,'-w'],
    {encoding:'utf8',stdio:['ignore','pipe','ignore'],timeout:1800}
  ]);
  assert.equal(readKeychainKey(account,{platform:'linux',run}),null);
  assert.equal(readKeychainKey('OTHER_KEY',{platform:'darwin',run}),null);
  assert.equal(run.mock.callCount(),1);
  for(const result of [{status:44,stdout:''},{status:0,stdout:' \n'},{status:null,stdout:null}])
    assert.equal(readKeychainKey(account,{platform:'darwin',run:()=>result}),null);
});
test('外部 API 缺内存 Key 时查钥匙串，缓存命中或缺失，手工交接优先',async t=>{
  const {apiKey}=await moduleFor('main'),{keyNames}=await moduleFor('config');
  const [openai,gemini]=keyNames,keys=new Map(),misses=new Set();
  const readKey=t.mock.fn(name=>name===openai?'keychain-key':null);
  assert.equal(apiKey(openai,keys,misses,readKey),'keychain-key');
  assert.equal(keys.get(openai),'keychain-key');
  assert.equal(apiKey(openai,keys,misses,readKey),'keychain-key');
  assert.equal(apiKey(gemini,keys,misses,readKey),null);
  assert.equal(apiKey(gemini,keys,misses,readKey),null);
  assert.deepEqual([...keys.keys()],[openai]);
  keys.set(openai,'manual-openai');
  keys.set(gemini,'manual-gemini');
  assert.equal(apiKey(openai,keys,misses,readKey),'manual-openai');
  assert.equal(apiKey(gemini,keys,misses,readKey),'manual-gemini');
  assert.deepEqual(readKey.mock.calls.map(call=>call.arguments),[[openai],[gemini]]);
});
test('外部主通道仅在具备 Key 和验证时使用 REST，跳过或失败均不调用 ACP',async()=>{
  const {apiKey,effectiveConfig,predictLive}=await moduleFor('main'),{rest}=await moduleFor('providers');
  const {keyNames}=await moduleFor('config');
  const signal=new AbortController().signal;
  for(const provider of ['openai','gemini']){
    const keyName=keyNames[provider==='openai'?0:1];
    for(const scenario of ['ineligible','missing-key','missing-proof','auth','unavailable','offline','success']){
      const eligible=scenario!=='ineligible';
      const proof=scenario==='missing-proof'?{}:{[provider]:true};
      const keys=new Map(scenario==='missing-key'?[]:[[keyName,'fixture-key']]);
      const config=effectiveConfig({primary:provider,proof,fallbackMode:'auto',fallbackProvider:'acp'},{eligible});
      let acpCalls=0,restCalls=0,keychainCalls=0;
      const events=[];
      const result=await predictLive(config.primary,{eligible,proof:config.proof,signal,cancelSignal:signal,
        event:(...args)=>events.push(args),
        acp:()=>{acpCalls++},
        api:(selected,name)=>{
          assert.equal(selected,provider);
          assert.equal(name,keyName);
          const key=apiKey(name,keys,new Set(),()=>{keychainCalls++;return null});
          if(!key)return null;
          restCalls++;
          return rest({provider:selected,base:'https://example.test',model:'gpt-6-luna',key,
            reasoningEffort:provider==='openai'?'low':undefined,pairs:[{user:'问题',assistant:'答复'}],
            fetcher:async(_,options)=>{
              if(provider==='openai')assert.equal(JSON.parse(options.body).reasoning_effort,'low');
              if(scenario==='auth')return new Response(null,{status:401});
              if(scenario==='unavailable')return new Response(null,{status:503});
              if(scenario==='offline')throw Error('fixture network failure');
              return Response.json(provider==='openai'?{choices:[{finish_reason:'stop',message:{content:'下一句'}}]}:
                {candidates:[{finishReason:'STOP',content:{parts:[{text:'下一句'}]}}]});
            }});
        }});
      assert.equal(acpCalls,0,scenario);
      assert.equal(keychainCalls,scenario==='missing-key'?1:0,scenario);
      if(scenario==='success'){
        assert.equal(restCalls,1);
        assert.deepEqual(result,{kind:'suggestion',text:'下一句'});
        assert.deepEqual(events,[['rest_ok',undefined,provider]]);
      }else if(['auth','unavailable','offline'].includes(scenario)){
        assert.equal(restCalls,1);
        assert.equal(result,undefined);
        assert.deepEqual(events,[['rest_err',scenario,provider]]);
      }else{
        assert.equal(restCalls,0);
        assert.equal(result,null);
        assert.deepEqual(events,[]);
      }
    }
  }
});
test('T1/T4/T5/T6 已安装页面处理器在单轮接受、同文重发和第二轮之间切换',async t=>{
  const {installPage,pageDOM}=await moduleFor('desktop'),{generations}=await moduleFor('turns'),{composer}=await moduleFor('composer');
  const {runInNewContext}=await import('node:vm');
  const make=(props={})=>Object.assign({querySelectorAll:()=>[],querySelector:()=>null,checkVisibility:()=>true,isConnected:true,getBoundingClientRect:()=>({width:30,height:16}),getClientRects:()=>[{}],closest:()=>null,matches:()=>false,getAttribute:()=>null,dataset:{},style:{},remove(){}},props);
  const visibility=[],routes=[];let turns=[],running=true,focused=true,overlay=null,observe,hasHint=true,tick,now=Date.now();
  const shownSince=start=>visibility.slice(start).filter(([stage])=>stage==='shown').length;
  const emptyList=make({getAttribute:n=>n==='role'?'listbox':null,getBoundingClientRect:()=>({width:0,height:0})});
  const editorParent=make({style:{minHeight:''},
    getBoundingClientRect(){return {top:760,height:Math.max(40,parseFloat(this.style.minHeight)||0)}}});
  const keys={},ed=make({parentElement:editorParent,textContent:'',getAttribute:n=>n==='role'?'combobox':null,closest:()=>box,contains:()=>false});
  const hint=make({parentElement:editorParent,style:{opacity:''},after:e=>{overlay=e;e.parentElement=editorParent}});
  let ghostLines=1,lineHeight='24px';
  let hintColor='rgb(36, 34, 31)',hintOpacity='0.6';
  const box=make({querySelector:s=>s==='p[data-lexical-placeholder]'&&hasHint?hint:null,querySelectorAll:s=>{
    if(ed.textContent)return s==='button[data-testid="send-button"]'?[make()]:[];
    if(s.includes('input-cancel-button'))return running?[make()]:[];
    return s.includes('voice-start-button')&&!running?[make()]:[];
  }});
  const view=make({dataset:{cascadeId:'A'},querySelectorAll:s=>{
    if(s.includes('contenteditable'))return [ed];
    if(s==='[data-turn-content]')return turns;
    if(s.includes('user-message')&&s.includes('agent-response'))return turns.flatMap(t=>[t.user,t.reply]);
    if(s.includes('agent-response'))return turns.map(t=>t.reply);
    return [];
  }});
  function turn(user,assistant,planner=false){
    const bubble=make({innerText:user}),body=make({innerText:assistant}),t=make();
    const reply=make({closest:()=>t,querySelectorAll:s=>(planner?s.includes('planner-response-text'):s.includes('data-markdown-root'))?[body]:s.includes('step-index')?[{dataset:{stepIndex:'1'}}]:[]});
    t.user=make({matches:s=>s.includes('user-message'),querySelectorAll:s=>s.includes('user-message-content')?[bubble]:[]});
    reply.parentElement=t;t.contains=n=>n===t.user;t.reply=reply;t.querySelectorAll=s=>s.includes('user-message')&&s.includes('agent-response')?[t.user,reply]:s.includes('user-message-content')?[bubble]:s.includes('agent-response')?[reply]:s.includes('step-index')?[{dataset:{stepIndex:'1'}}]:[];
    return t;
  }
  const doc=make({activeElement:ed,hasFocus:()=>focused,getSelection:()=>({isCollapsed:true}),documentElement:make(),
    querySelectorAll:s=>s.includes('conversation-view')?[view]:s.includes('listbox')?[emptyList]:[],
    createElement:()=>make({remove(){this.isConnected=false},
      getBoundingClientRect(){return {top:768,height:Math.min(ghostLines*24,parseFloat(this.style.maxHeight))}}}),
    execCommand(cmd,_,text){assert.equal(cmd,'insertText');keys.beforeinput?.({target:ed,inputType:'insertText'});
      ed.textContent=text;keys.input({target:ed,inputType:'insertText'});return true},
    addEventListener(name,fn){keys[name]=fn}});
  const sandbox={document:doc,pageOptions:{only:'A'},location:{origin:'https://localhost:1234'},top:{},crypto:globalThis.crypto,AbortController,
    getComputedStyle:e=>e===hint?{color:hintColor,opacity:hint.style.opacity||hintOpacity,insetInlineStart:'8px',top:'8px',lineHeight}:
      {display:e.display??'block',paddingBottom:e===ed?'8px':undefined},
    requestAnimationFrame:()=>{},setInterval:fn=>{tick=fn;return 1},clearInterval:()=>{},Date:{now:()=>now},
    MutationObserver:class{constructor(fn){observe=fn}observe(){}disconnect(){}},makeComposer:composer,makeIds:generations,visibility:(stage,id)=>visibility.push([stage,id]),route:id=>routes.push(id)};
  sandbox.window=sandbox.top; sandbox.window.addEventListener=(name,fn)=>{keys['window-'+name]=fn};
  const mount=()=>runInNewContext('('+installPage+')(makeComposer,makeIds,location.origin,pageOptions,'+pageDOM+',visibility,route)',sandbox);
  const agent=mount();
  await t.test('截图和文字通过真实 Stop 入口配对并提供预测，纯图片跳过',async()=>{
    const {pairing,userDigest}=await moduleFor('turns');
    const message='Compare the two charts.';
    const row=turn(message,'Here are the differences.');
    const bubble=row.user.querySelectorAll('[data-testid="user-message-content"]')[0];
    const media=make({tagName:'IMG',alt:'chart.png',innerText:'chart.png'});
    row.user.querySelector=selector=>selector.includes('img')?media:null;
    turns=[row];observe();running=false;observe();
    const notice=hookNotice('A',message);
    const page=agent.poll();assert.ok(page,'带附件的文字必须有可配对的页面快照');
    now=notice.time;
    const pair=pairing(()=>now);pair.page({...page,user:userDigest(page.user)});pair.stop(notice);
    const key=pair.take();assert.equal(key,page.key);
    assert.equal(pair.take(),null);
    assert.equal(agent.offer(key,sentence,now+2000),true);
    assert.equal(overlay.textContent,sentence);
    bubble.innerText='';observe();assert.equal(agent.poll(),null);
    turns=[];running=true;observe();overlay=null;visibility.length=0;
  });
  await t.test('同一容器的 464 到 472 保留开始时间和 busy，替换容器立即作废',async()=>{
    const {pairing}=await moduleFor('turns'),pair=pairing(()=>now);
    const row=turn('同一条请求','进度');
    let step=464,body=make({innerText:'进度'});
    row.reply.querySelectorAll=s=>s.includes('data-markdown-root')?[body]:
      s.includes('step-index')?[{dataset:{stepIndex:String(step)}}]:[];
    turns=[row];running=true;observe();
    const progress=agent.poll();pair.page(progress);
    assert.equal(pair.take(),null);
    running=false;observe();pair.page(agent.poll());assert.equal(pair.take(),null);
    pair.stop({id:'A',user:progress.user,time:++now});
    step=472;body=make({innerText:'最终答复'});now++;observe();
    const final=agent.poll();pair.page(final);
    assert.equal(final.step,472);assert.equal(final.seenBusy,true);
    assert.equal(final.started,progress.started);assert.notEqual(final.key,progress.key);
    assert.equal(agent.offer(progress.key,sentence,now+2000),false);
    assert.equal(pair.take(),final.key);
    pair.stop({id:'A',user:final.user,time:now});assert.equal(pair.take(),null);
    now++;turns=[turn('同一条请求','最终答复')];observe();
    const edited=agent.poll();pair.page(edited);
    assert.ok(edited.started>final.started);assert.equal(edited.seenBusy,false);
    assert.equal(pair.take(),null);assert.equal(agent.offer(final.key,sentence,now+2000),false);
    turns=[];running=true;observe();
  });
  await t.test('切回后台会话时从页面路由到最终建议只执行一次',async()=>{
    const {stopInbox,pairing,userDigest}=await moduleFor('turns');
    const inbox=stopInbox(()=>now),pair=pairing(()=>now,inbox,'window');
    const poll=()=>{
      const page=agent.poll(true);
      pair.page(page&&{...page,user:userDigest(page.user)});
      const key=pair.take();
      if(key)assert.ok(agent.offer(key,sentence,now+2000));
      return key;
    };
    sandbox.pageOptions.only=null;
    const stopTime=now,notice={id:'A',time:stopTime,user:userDigest('后台问题')};
    view.dataset.cascadeId='B';observe();poll();assert.equal(routes.at(-1),'B');
    inbox.stop(notice,routes.at(-1)==='A'?'window':null);
    // 心跳继续运行，模拟用户在另一个会话停留一分钟。
    for(let n=0;n<60;n++){now+=1000;poll()}
    view.dataset.cascadeId='A';turns=[turn('后台问题','已答完')];running=false;observe();
    assert.equal(routes.at(-1),'A');assert.equal(agent.poll().seenBusy,false);
    assert.ok(poll());assert.equal(overlay.textContent,sentence);
    view.dataset.cascadeId='B';observe();poll();
    view.dataset.cascadeId='A';observe();assert.equal(poll(),null);
    sandbox.pageOptions.only='A';now=stopTime;turns=[];running=true;observe();agent.poll();overlay=null;visibility.length=0;
  });
  turns=[turn('一','甲')];observe();running=false;observe();
  const first=agent.poll();assert.ok(first,'零尺寸列表框与缺少 planner 节点时仍能配对');assert.equal(first.assistant,'甲');assert.equal(first.phase,'final');assert.ok(first.seenBusy);
  await t.test('空框未聚焦直接显示，窗口失焦保留灰字，只有编辑器聚焦后才接受 Tab',async()=>{
    doc.activeElement=box;keys.blur?.({target:ed});
    assert.equal(hint.style.opacity,'');assert.equal(overlay,null);
    const pending=agent.poll();assert.equal(pending?.key,first.key);
    const {pairing}=await moduleFor('turns'),pair=pairing(()=>now);
    pair.page(pending);pair.stop({id:'A',user:pending.user,time:now});assert.equal(pair.take(),first.key);
    const {offerSuggestion}=await moduleFor('main'),start=visibility.length;
    await offerSuggestion({page:agent},pending.key,sentence,now+2000);
    assert.equal(shownSince(start),1);assert.equal(hint.style.opacity,'0');assert.equal(overlay.textContent,sentence);
    const tab=target=>{let accepted=false;keys.keydown({target,key:'Tab',isTrusted:true,preventDefault(){accepted=true},stopImmediatePropagation(){}});return accepted};
    assert.equal(tab(box),false);assert.equal(tab(ed),false);assert.equal(ed.textContent,'');
    doc.activeElement=ed;focused=false;keys['window-blur']();
    assert.ok(overlay.isConnected);assert.equal(tab(ed),false);
    focused=true;keys.focus({target:ed});
    doc.activeElement=box;keys.blur?.({target:ed});assert.ok(overlay.isConnected);
    doc.activeElement=ed;keys.focus({target:ed});
    assert.equal(tab(ed),true);assert.equal(ed.textContent,sentence);
    ed.textContent='';keys.input({target:ed,inputType:'historyUndo'});
    assert.deepEqual(visibility.slice(0,3),[['shown','A'],['hidden','A'],['shown','A']]);
  });
  assert.equal(agent.offer(first.key,sentence,Date.now()+2000),true);
  await t.test('建议浮层保留占位符的淡色，主题给出不透明前景色时仍与输入区分',()=>{
    for(const [color,opacity,expected] of [
      ['rgb(0, 0, 0)','1','0.45'],['rgb(0, 0, 0)','0.4','0.4'],
      ['rgb(255, 255, 255)','1','0.45'],['rgba(0, 0, 0, 0.4)','1','1'],
      ['rgb(36, 34, 31)','0.6','0.6']
    ]){
      hintColor=color;hintOpacity=opacity;
      agent.offer(first.key,color+opacity,Date.now()+2000);
      assert.equal(overlay.style.color,color);assert.equal(overlay.style.opacity,expected);
      assert.equal(hint.style.opacity,'0');
    }
    const style=overlay.style;
    assert.deepEqual([style.position,style.insetInlineStart,style.top],['absolute','8px','8px']);
    assert.deepEqual([style.whiteSpace,style.overflow,style.overflowWrap,style.wordBreak,style.pointerEvents],
      ['pre-wrap','hidden','anywhere','break-word','none']);
    assert.deepEqual([style.display,style.webkitBoxOrient,style.webkitLineClamp,style.maxHeight],
      ['-webkit-box','vertical','3','72px']);
    agent.offer(first.key,'',Date.now()+2000);assert.equal(hint.style.opacity,'');
    agent.offer(first.key,sentence,Date.now()+2000);
  });
  const press=()=>{let consumed=false;keys.keydown({target:ed,key:'Tab',isTrusted:true,preventDefault(){consumed=true},stopImmediatePropagation(){}});return consumed};
  hasHint=false;observe();assert.equal(press(),false);hasHint=true;observe();
  running=true;assert.equal(press(),false);
  turns=[];observe();turns=[turn('一','甲')];observe();running=false;observe();
  const resent=agent.poll();assert.notEqual(resent.key,first.key);agent.offer(first.key,sentence,Date.now()+2000);assert.equal(press(),false);
  running=true;turns.push(turn('二','乙',true));observe();running=false;observe();
  const next=agent.poll();assert.equal(next.pairs.length,2);assert.equal(next.pairs[0].key,resent.pairs[0].key);
  agent.offer(next.key,sentence,Date.now()+2000);assert.equal(press(),true);assert.equal(ed.textContent,sentence);
  for(let i=0;i<17;i++){now+=1000;assert.equal(agent.poll()?.key,next.key);assert.equal(press(),false)}
  ed.textContent='';keys.input({target:ed,inputType:'historyUndo'});assert.equal(press(),true);
  keys.keydown({target:ed,key:'Escape'});ed.textContent='';keys.input({target:ed,inputType:'deleteContentBackward'});
  assert.equal(press(),false);
  turns.push(turn('三','丙'));ed.textContent='';observe();const pending=agent.poll();
  ed.textContent='草稿';keys.input({target:ed,inputType:'insertText'});assert.equal(agent.poll()?.key,pending.key);
  assert.equal(agent.offer(pending.key,sentence,now+2000),false);assert.equal(press(),false);
  ed.textContent='';keys.input({target:ed,inputType:'deleteContentBackward'});assert.equal(hint.style.opacity,'0');
  view.dataset.cascadeId='B';observe();view.dataset.cascadeId='A';observe();assert.equal(press(),false);
  assert.equal(agent.offer(pending.key,sentence,now+2000),false);
  focused=false;assert.equal(press(),false);
  now+=14999;tick();assert.ok(agent.poll());
  now+=15001;tick();assert.throws(()=>agent.poll(),/已过期/);agent.close();
  await t.test('断线重挂和切回会话自动补回，Esc 后轮询不补发，同一轮只预测一次',async()=>{
    const {rememberSuggestion,offerSuggestion,pollPage}=await moduleFor('main');
    const {pairing,userDigest}=await moduleFor('turns');
    const cache=new Map();
    let requests=0,offers=0;
    const attach=()=>{
      const page=mount();
      return {pair:pairing(()=>now),page:{...page,poll:()=>page.poll(true),
        offer(...args){offers++;return page.offer(...args)}}};
    };
    let doc=attach();
    const poll=()=>pollPage(doc,cache,p=>{
      requests++;rememberSuggestion(cache,p,sentence);
      void offerSuggestion(doc,p.key,sentence,now+2000);
    });
    const row=turn('问题','答复');
    sandbox.pageOptions.only=null;focused=true;turns=[row];running=true;await poll();
    doc.pair.stop({id:'A',user:userDigest('问题'),time:now});running=false;await poll();
    assert.equal(requests,1);assert.equal(offers,1);assert.equal(overlay.textContent,sentence);
    doc.page.close();assert.equal(overlay.isConnected,false);
    doc=attach();await poll();
    assert.deepEqual([offers,requests,overlay.isConnected,overlay.textContent],[2,1,true,sentence]);
    view.dataset.cascadeId='B';await poll();assert.equal(overlay.isConnected,false);
    view.dataset.cascadeId='A';turns=[turn('问题','答复已改')];await poll();
    turns=[turn('新问题','答复')];await poll();assert.equal(offers,2);
    turns=[row];running=true;await poll();assert.equal(offers,2);
    doc.pair.stop({id:'A',user:userDigest('问题'),time:++now});running=false;
    await poll();assert.equal(offers,3);assert.ok(overlay.isConnected);
    await poll();assert.equal(offers,3);
    keys.keydown({target:ed,key:'Escape'});
    for(let i=0;i<5;i++){now+=120;await poll()}
    assert.deepEqual([offers,requests,overlay.isConnected,hint.style.opacity],[3,1,false,'']);
    doc.page.close();
  });
  await t.test('同文同序号的新轮不能复用旧建议，Esc 后立即重连也不恢复',async()=>{
    const {rememberSuggestion,pollPage}=await moduleFor('main');
    const {pairing,userDigest}=await moduleFor('turns');
    const cache=new Map(),requests=[],start=visibility.length;
    const attach=()=>{
      const page=mount();
      return {page:{...page,poll:()=>page.poll(true)},pair:pairing(()=>now)};
    };
    const poll=()=>pollPage(doc,cache,p=>requests.push(p));
    const original=turn('相同问题','相同答复'),resent=turn('相同问题','相同答复');
    let doc=attach();
    try{
      const earlier=Array.from({length:19},(_,i)=>'第 '+(i+2)+' 轮');
      turns=[turn('第一次的目标','已知'),...earlier.map(user=>turn(user,'已答')),original];
      view.dataset.cascadeId='A';running=false;ed.textContent='';focused=true;
      const first=doc.page.poll();
      assert.equal(first.firstUser,'第一次的目标');
      assert.equal(first.pairs.length,20);
      assert.deepEqual(Array.from(first.pairs,p=>p.user),[...earlier,'相同问题']);
      rememberSuggestion(cache,first,sentence);
      await poll();
      assert.equal(shownSince(start),1);
      turns[20]=resent;running=true;await poll();
      const stop={id:'A',user:userDigest('相同问题'),time:++now};
      doc.pair.stop(stop);running=false;await poll();
      assert.equal(requests.length,1);
      assert.equal(requests[0].step,first.step);
      assert.notEqual(requests[0].source,first.source);
      assert.equal(shownSince(start),1);
      assert.equal(overlay.isConnected,false);

      turns[20]=original;await poll();
      assert.equal(shownSince(start),2);
      keys.keydown({target:ed,key:'Escape'});
      doc.page.close();
      doc=attach();
      await poll();
      assert.equal(doc.page.poll().ignored,true);
      assert.equal(shownSince(start),2);
      assert.equal(cache.has('A'),false);
      assert.equal(overlay.isConnected,false);
    }finally{doc.page.close()}
  });
  await t.test('真实命令标签经 Stop 严格配对，超长终态完整，纯命令不请求预测',async()=>{
    const {predictionSkip,pollPage}=await moduleFor('main');
    const {pairing,userDigest}=await moduleFor('turns');
    const selector='bdi.context-scope-mention[data-quotable-inline="true"] > span.inline-pill[data-uri^="slashCommand:"]';
    const text=data=>({nodeType:3,data});
    function commandTurn(body,answer,uri='slashCommand:compact'){
      const row=turn('compact'+body,answer);
      const chip=make({nodeType:1,tagName:'SPAN',innerText:'compact',className:'inline-pill inline-pill-wrap',
        getAttribute:name=>name==='data-uri'?uri:null,
        matches:s=>s.split(',').includes(selector)&&uri.startsWith('slashCommand:')});
      const mention=make({nodeType:1,tagName:'BDI',display:'inline',className:'context-scope-mention',
        getAttribute:name=>name==='data-quotable-inline'?'true':null,childNodes:[chip],
        querySelector:s=>chip.matches(s)?chip:null});
      const bubble=row.user.querySelectorAll('[data-testid="user-message-content"]')[0];
      bubble.childNodes=[mention,text(body)];
      bubble.querySelector=mention.querySelector;
      return row;
    }
    const body='  请排查漏发\n然后列  两个选择',input='/compact'+body;
    const tail='最后选 A 自动验证，或 B 手工检查。';
    const full='结论：已找到原因。'+'长'.repeat(4001-Array.from('结论：已找到原因。'+tail).length)+tail;
    now=Date.now();focused=true;view.dataset.cascadeId='A';sandbox.pageOptions.only=null;
    const page=mount(),doc={page,pair:pairing(()=>now)},requests=[],skips=[];
    const poll=()=>pollPage(doc,new Map(),p=>{
      const reason=predictionSkip(p);
      if(reason)skips.push(reason);else requests.push(p);
    });
    try{
      turns=[commandTurn(body,'正在查后台任务')];running=true;
      await poll();
      assert.equal(page.poll().user,input);
      assert.equal(predictionSkip(page.poll()),'not_idle');
      const busy=hookNotice('A',input,false);
      assert.deepEqual(busy,{v:1,id:'A',drop:'not_idle'});
      assert.equal(requests.length,0);
      const notice=hookNotice('A',input);now=notice.time;
      const row=turns[0],reply=row.reply,originalQuery=reply.querySelectorAll;
      const final=make({innerText:full});
      reply.querySelectorAll=s=>s.includes('data-markdown-root')?[final]:originalQuery(s);
      running=false;
      doc.pair.stop({...notice,id:'other'});await poll();assert.equal(requests.length,0);
      doc.pair.stop(notice);await poll();
      assert.equal(requests.length,1);
      assert.equal(requests[0].assistant,full);
      assert.equal(requests[0].pairs.at(-1).assistant,full);
      assert.equal(userDigest(requests[0].user),notice.user);

      now++;turns=[commandTurn(body,full)];running=true;await poll();
      doc.pair.stop(notice);running=false;await poll();assert.equal(requests.length,1);
      const resent=hookNotice('A',input);now=resent.time;
      doc.pair.stop(resent);await poll();assert.equal(requests.length,2);
      assert.notEqual(requests[1].lineage.at(-1),requests[0].lineage.at(-1));

      now++;turns=[turn('compact'+body,'普通文本')];running=true;await poll();
      assert.equal(page.poll().user,'compact'+body);
      const plainMismatch=hookNotice('A',input);now=plainMismatch.time;
      doc.pair.stop(plainMismatch);running=false;await poll();
      assert.equal(requests.length,2);

      now++;turns=[commandTurn('','已经压缩。')];running=true;await poll();
      const control=hookNotice('A','/compact');now=control.time;
      doc.pair.stop(control);running=false;await poll();
      assert.deepEqual(skips,['control_command']);
      assert.equal(requests.length,2);
    }finally{page.close()}
  });
  async function startDraftPrediction(){
    const {offerSuggestion,pollPage,predictACP,predictionCurrent,predictionSkip,rememberSuggestion,trackPrediction}=await moduleFor('main');
    const {pairing}=await moduleFor('turns');
    const cache=new Map(),output=Promise.withResolvers(),requested=Promise.withResolvers();
    const input='请比较两种方案',start=visibility.length;
    now=Date.now();turns=[turn(input,'两种方案各有取舍')];running=true;focused=true;ed.textContent='';
    view.dataset.cascadeId='A';
    const page=mount(),doc={pair:pairing(()=>now),page:{...page,poll:()=>page.poll(true),
      offer(...args){offers++;return page.offer(...args)}}};
    let paired=0,requests=0,offers=0,job;
    const poll=()=>pollPage(doc,cache,p=>{
      paired++;
      job=trackPrediction(doc,p,false,async ctrl=>{
        const current=()=>predictionCurrent(doc,p,ctrl.signal);
        assert.equal(predictionSkip(p,ctrl.signal),null);
        const result=await predictACP({}, {prompt:p.assistant,commit(){}}, {
          open:()=>({predict(){requested.resolve();return output.promise},close(){}}),
          verified:()=>true,signal:ctrl.signal,current,onRequest(){requests++}
        });
        if(result.kind!=='suggestion'||!await current())return false;
        rememberSuggestion(cache,p,result.text);
        return offerSuggestion(doc,p.key,result.text,now+14_000);
      });
    });
    const edit=(text,inputType)=>{ed.textContent=text;keys.input({target:ed,inputType})};
    assert.equal(page.poll().phase,'busy');await poll();
    edit('我还在写草稿','insertText');
    assert.equal(page.poll().phase,'draft');await poll();
    return {page,doc,cache,input,poll,edit,counts:()=>[paired,requests,offers,shownSince(start)],
      async stop(){
        running=false;
        const notice=hookNotice('A',input);now=notice.time;
        doc.pair.stop(notice);await poll();
        assert.ok(job,'权威 Stop 必须与草稿态配对');
        await Promise.race([requested.promise,job]);
        assert.equal(requests,1);
      },
      finish(){output.resolve({kind:'suggestion',text:sentence});return job}
    };
  }
  await t.test('有草稿时完成只请求一次，15 秒后清空立即显示暂存建议',async()=>{
    const s=await startDraftPrediction();
    try{
      await s.stop();const draft=s.page.poll();
      assert.equal(draft.phase,'draft');
      assert.equal(await s.finish(),false);
      assert.equal(s.doc.offeredKey,draft.key);
      assert.equal(s.cache.get('A').text,sentence);
      assert.deepEqual(s.counts(),[1,1,1,0]);
      assert.ok(!overlay?.isConnected);
      for(let i=0;i<15;i++){now+=1000;await s.poll()}
      s.edit('','deleteContentBackward');
      assert.ok(overlay?.isConnected);assert.equal(overlay.textContent,sentence);
      assert.deepEqual(s.counts(),[1,1,1,1]);
      await s.poll();await s.poll();
      assert.deepEqual(s.counts(),[1,1,1,1]);
    }finally{s.page.close()}
  });
  await t.test('运行中发送按钮替换停止按钮，无权威 Stop 时没有配对或请求',async()=>{
    const s=await startDraftPrediction();
    try{
      assert.deepEqual(hookNotice('A',s.input,false),{v:1,id:'A',drop:'not_idle'});
      for(let i=0;i<5;i++){now+=1000;await s.poll()}
      assert.equal(s.page.poll().phase,'draft');
      assert.deepEqual(s.counts(),[0,0,0,0]);
      assert.equal(s.cache.size,0);
    }finally{s.page.close()}
  });
  await t.test('草稿预测途中发送，新轮或 busy 会拒绝迟到的建议',async()=>{
    for(const newTurn of [false,true]){
      const s=await startDraftPrediction();
      try{
        await s.stop();const key=s.page.poll().key;
        running=true;
        if(newTurn)turns.push(turn('发送刚才的草稿','开始处理'));
        s.edit('','deleteContentBackward');
        const sent=s.page.poll();
        assert.equal(sent.phase,'busy');assert.equal(sent.key===key,!newTurn);
        assert.equal(await s.finish(),false);
        await s.poll();running=false;await s.poll();
        assert.deepEqual(s.counts(),[1,1,0,0]);
        assert.equal(s.cache.size,0);assert.ok(!overlay?.isConnected);
      }finally{s.page.close()}
    }
  });
  await t.test('窄窗口灰字最多三行，推开工具栏并在隐藏后恢复编辑器外层高度',()=>{
    let resized;
    sandbox.ResizeObserver=class{
      constructor(fn){resized=fn}
      observe(node){assert.equal(node,overlay)}
      disconnect(){}
    };
    turns=[turn('问题','答复')];running=false;focused=true;ed.textContent='';
    const page=mount(),text=sentence.repeat(8);
    const offer=(value=text)=>assert.ok(page.offer(page.poll().key,value,now+2000));
    const keydown=key=>keys.keydown({target:ed,key,isTrusted:true,preventDefault(){},stopImmediatePropagation(){}});
    const fit=(lines,minHeight,toolbarTop,resize)=>{
      ghostLines=lines;resize();
      assert.equal(editorParent.style.minHeight,minHeight);
      const editorRect=editorParent.getBoundingClientRect(),ghostRect=overlay.getBoundingClientRect();
      assert.equal(editorRect.top+editorRect.height,toolbarTop);
      assert.equal(ghostRect.top+ghostRect.height+8,toolbarTop);
      assert.equal(ed.style.minHeight,undefined);
    };
    try{
      lineHeight='normal';ghostLines=2;offer();
      assert.equal(overlay.style.lineHeight,'24px');
      fit(2,'64px',824,()=>{});
      fit(5,'88px',848,resized);
      fit(1,'',800,keys['window-resize']);
      fit(3,'88px',848,resized);

      ed.textContent='草稿';keys.input({target:ed,inputType:'insertText'});
      assert.equal(editorParent.style.minHeight,'');
      ed.textContent='';keys.input({target:ed,inputType:'deleteContentBackward'});
      assert.equal(editorParent.style.minHeight,'88px');
      keydown('Tab');assert.equal(ed.textContent,text);assert.equal(editorParent.style.minHeight,'');
      ed.textContent='';keys.input({target:ed,inputType:'historyUndo'});
      assert.equal(editorParent.style.minHeight,'88px');
      assert.equal(page.offer(page.poll().key,'',now+2000),false);
      assert.equal(editorParent.style.minHeight,'');

      offer();view.dataset.cascadeId='B';observe();assert.equal(editorParent.style.minHeight,'');
      view.dataset.cascadeId='A';observe();offer();keydown('Escape');
      assert.equal(editorParent.style.minHeight,'');assert.equal(page.poll(true).ignored,true);

      turns=[turn('新问题','新答复')];observe();editorParent.style.minHeight='44px';offer();
      assert.equal(editorParent.style.minHeight,'88px');
      page.close();assert.equal(editorParent.style.minHeight,'44px');
    }finally{page.close()}
  });
});
test('第 21 轮起以完整已证实前缀检查最近 20 对，早期编辑和虚拟卸载均重建',async()=>{
  const {history}=await moduleFor('turns'),h=history(),pairs=[];
  for(let i=0;i<23;i++){
    pairs.push({key:'turn'+i,user:'U'+i,assistant:'A'+i});
    const req=h.prepare('A',pairs.slice(-20),pairs.map(p=>p.key));
    assert.equal(req.reset,i===0);
    assert.deepEqual(promptData(req.prompt),[{user:'U'+i,assistant:'A'+i}]);req.commit();
  }
  const keys=pairs.map(p=>p.key); keys[0]='edited';
  assert.equal(h.prepare('A',pairs.slice(-20),keys).reset,true);
  assert.equal(h.prepare('A',pairs.slice(-20),keys.slice(1)).reset,true);
});

test('预算内最近 20 轮原样保留，最早目标只在缺失时补入',async()=>{
  const {characters,history,instruction,promptBudget}=await moduleFor('turns');
  const pairs=Array.from({length:20},(_,i)=>({user:'原话'+(i+1),assistant:('答复'+(i+1)+' "引号" 😀\n').repeat(54)}));
  const original='最早的目标是保留灰度验证。'+'🧪'.repeat(180);
  const excerpt=Array.from(original).slice(0,160).join('');
  assert.equal(promptBudget,30000);
  for(const count of [2,3,6,20]){
    const turns=pairs.slice(0,count);
    const prompt=history().prepare('A',turns,undefined,characters,original).prompt;
    assert.ok(characters(prompt)<=promptBudget);
    assert.ok(prompt.startsWith(instruction+'\n最早可见的用户目标：'+JSON.stringify(excerpt)+'\n'));
    assert.deepEqual(promptData(prompt),turns);
  }
  const {prompt}=history().prepare('A',pairs,undefined,characters,pairs[0].user);
  assert.doesNotMatch(prompt,/最早可见的用户目标/);
  assert.deepEqual(promptData(prompt),pairs);
  const twentyOne=[...pairs,{user:'原话21',assistant:'答复21'}];
  const latest=history().prepare('A',twentyOne,undefined,characters,pairs[0].user).prompt;
  assert.ok(characters(latest)<=promptBudget);
  assert.ok(latest.startsWith(instruction+'\n最早可见的用户目标：'+JSON.stringify(pairs[0].user)+'\n'));
  assert.deepEqual(promptData(latest),twentyOne.slice(1));
  const older={...pairs[0],assistant:'老回复'.repeat(10500)};
  const trimmed=history().prepare('A',[older,...pairs.slice(1)]).prompt;
  assert.ok(trimmed.includes(older.user));
  assert.deepEqual(promptData(trimmed),pairs.slice(1));
});

test('4,001 字表格完整保留，35,000 字以上单轮截掉中间并保留首尾',async()=>{
  const {characters,history,promptBudget}=await moduleFor('turns');
  const opening='结论：预发布检查已通过。\n';
  const ending='\n下一步选 A 灰度，或 B 上生产？';
  const user='帮我核对发布检查，优先灰度。😀';
  const older={user:'发布前保留审计日志。',assistant:'老回复'.repeat(1000)};
  for(const length of [4001,35001,37001]){
    const row=Array.from('| "Check" | Passed 🧪 |\n');
    const middle=Array.from({length:length-characters(opening+ending)},(_,i)=>row[i%row.length]).join('');
    const assistant=opening+middle+ending;
    assert.equal(characters(assistant),length);
    const {prompt}=history().prepare('A',[older,{user,assistant}]);
    assert.ok(characters(prompt)<=promptBudget);
    assert.ok(prompt.includes(older.user));
    const data=promptData(prompt);
    if(length===4001){
      assert.deepEqual(data,[older,{user,assistant}]);
      continue;
    }
    assert.equal(data.length,1);
    assert.equal(data[0].user,user);
    assert.ok(data[0].assistant.startsWith(opening));
    assert.ok(data[0].assistant.endsWith(ending));
    assert.ok(data[0].assistant.includes('\n[中间较长内容省略]\n'));
  }
});

test('用户和助手都超长时保留双方首尾，Unicode 按字符计入预算',async()=>{
  const {characters,history,promptBudget}=await moduleFor('turns');
  const opening='结论：已找到原因。', ending='建议先验证灰度。';
  const user='帮我核对发布。'+'😀'.repeat(32000)+'最后保留自动验证。';
  const {prompt}=history().prepare('A',[{user,assistant:opening+'\u0001'.repeat(5000)+ending}]);
  assert.ok(characters(prompt)<=promptBudget);
  const [turn]=promptData(prompt);
  assert.ok(turn.user.startsWith('帮我核对发布。😀'));
  assert.ok(turn.user.endsWith('😀最后保留自动验证。'));
  assert.equal(turn.user.isWellFormed(),true);
  assert.ok(turn.assistant.startsWith(opening));
  assert.ok(turn.assistant.endsWith(ending));
});

test('前置跳过只匹配结构化状态、控制命令和空正文',async()=>{
  const {predictionSkip}=await moduleFor('main');
  const skip=(user,phase='final',signal)=>predictionSkip({user,phase},signal);
  for(const input of ['/compact\n','/clear','/reset','/new','/help','/exit','/QUIT'])
    assert.equal(skip(input),'control_command');
  assert.equal(skip('  '),'empty');
  assert.equal(skip('继续','busy'),'not_idle');
  assert.equal(skip('继续','unknown'),'stale');
  assert.equal(skip('选A','final',AbortSignal.abort()),'cancelled');
  for(const text of ['compact','/compact 帮我列 A/B','修','好','选A','完成'])
    assert.equal(skip(text),null,text);
});

test('中英文叫停原样交给模型判断',async()=>{
  const {predictionSkip}=await moduleFor('main');
  const {history}=await moduleFor('turns');
  const assistant='当前内容已保存。';
  for(const user of ['停一下','先停下','到此为止','先这样不用继续','Stop here','停一下，先给我结果']){
    assert.equal(predictionSkip({user,assistant,phase:'final'}),null);
    assert.deepEqual(promptData(history().prepare('A',[{user,assistant}]).prompt),[{user,assistant}]);
  }
});

test('B 版后置过滤允许单行一至四句，拦截套话和超长输出',async()=>{
  const {classifySuggestion}=await moduleFor('providers');
  const english='Please run all the targeted tests and send me the full results today';
  const englishTwo=english+'. Include any failures and the commands you ran so I can reproduce the results locally';
  const englishAtLimit=englishTwo+'. If the results differ between runs, include the inputs and note which exact command produced each result';
  const chineseParts=[
    '先在窄窗口里打开同一个会话，等灰字折到第二行再记录输入框和底部按钮的位置，同时看一下光标是否还停在原处',
    '然后把窗口缩得更窄，确认第三行还能完整显示，并且工具栏随输入框一起下移，底部的发送按钮也能照常点击',
    '接着拉宽窗口，分别用键盘录入和清空草稿，核对灰字恢复时的高度是否与当前宽度一致，并试一下撤销后会不会重复插入',
    '最后切换到另一个会话再切回来，比较补跑前后的灰字内容和按钮位置，顺便确认按下退出键之后同一轮建议不会重新出现'
  ];
  const chineseThree=[chineseParts[0],chineseParts[1]+'，'+chineseParts[2],chineseParts[3]].join('。').slice(0,179)+'。';
  const chineseFour=chineseParts.join('。').slice(0,199)+'。';
  assert.equal(englishAtLimit.split(' ').length,45);
  assert.equal(chineseThree.length,180);assert.equal(chineseFour.length,200);
  for(const [raw,text=raw] of [['修'],['好'],['选A'],['验证结果呢？'],['我选 A'],['让我看看差异'],['让我来看看差异'],['我会不会误触发？'],
    ['\n验证结果呢？\n','验证结果呢？'],['\r\n验证结果呢？\r\n','验证结果呢？'],
    ['建议：“验证结果呢？”','验证结果呢？'],['<suggestion>选A</suggestion>','选A'],
    ['[reply]「先跑回归」','先跑回归'],['3.14 这个值怎么来的？'],['Please check the two results first.'],
    ['好。继续'],['先跑回归。再上线'],['回归通过吗？耗时呢？'],[english],[englishTwo+'.'],[englishAtLimit+'.'],
    ['先跑回归。再上线。最后确认日志。'],['回归通过吗？耗时呢？有报错吗？'],[chineseThree],[chineseFour],
    ['查'.repeat(59)+'😀'],['查'.repeat(60)+'😀'],['查'.repeat(119)+'😀'],['A'.repeat(60)+'查'.repeat(60)],
    ['查'.repeat(199)+'😀'],['A'.repeat(100)+'查'.repeat(100)]])
    assert.deepEqual(classifySuggestion(raw),{kind:'suggestion',text});
  for(const raw of [null,42,'', ' ', 'NONE。','没有合适建议','完成','谢谢','好的，谢谢','看起来不错','looks good','looks good to me','thanks',
    '让我来帮你','我来为你验证','我会验证','我将验证','接下来我将出报告','先跑回归。再上线。查看日志。记录耗时。核对结果。',
    '回归通过吗？耗时呢？有报错吗？结果一致吗？有日志吗？','- 先跑回归','1.先跑回归','A. 等验证','\x60\x60\x60选 A\x60\x60\x60','修\n好','\r\n修\r\n好\r\n',
    '先跑回归。谢谢','先跑回归。我会帮你验证','先跑回归。 HTTP 503 unavailable',
    '先跑回归。核对日志。记录耗时。谢谢。','先跑回归。核对日志。我会帮你验证。',
    '修\u2028好','查'.repeat(200)+'😀','A'.repeat(100)+'查'.repeat(101),englishAtLimit+' today.',
    'APIError: unavailable','Error: 429','HTTP 503 unavailable','错误：请求失败'])
    assert.deepEqual(classifySuggestion(raw),{kind:'filtered'},raw);
  assert.deepEqual(classifySuggestion('输出： “NONE”'),{kind:'none'});
});

test('ACP 正常沉默后复用同一会话和增量，取消与协议失败销毁会话',async()=>{
  const {openACP}=await moduleFor('providers');
  const {predictACP}=await moduleFor('main');
  const {characters,history,promptBudget}=await moduleFor('turns');
  function server(){
    const output=process.argv[1];
    let calls=0;
    const send=v=>console.log(JSON.stringify(v));
    require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
      const {id,method}=JSON.parse(line);
      if(method==='initialize')return send({id,result:{protocolVersion:1}});
      if(method==='session/new')return send({id,result:{sessionId:'synthetic'}});
      if(method!=='session/prompt')return;
      const text=calls++?'验证结果呢？':output;
      if(text==='cancel')return;
      if(text==='bad_frame')return console.log('null');
      const update=(sessionUpdate,content)=>send({method:'session/update',params:{sessionId:'synthetic',update:{sessionUpdate,content}}});
      if(text==='tool')update('tool_call');
      else if(text!=='no_frame')update('agent_message_chunk',{type:'text',text:text==='overflow'?'字'.repeat(1025):text});
      send({id,result:{stopReason:text==='bad_end'?'max_tokens':'end_turn'}});
    });
  }
  const first={key:'first',user:'对比两个方案',assistant:'结论：A 更快。'+'😀"\n'.repeat(12000)+'下一步选 A 回归或 B 实测。'};
  const second={key:'second',user:'A',assistant:'回归已启动。'};
  for(const [output,expected] of [['NONE','none'],['谢谢','filtered'],['   ','filtered'],['tool','protocol'],
    ['bad_end','protocol'],['bad_frame','protocol'],['no_frame','protocol'],['','protocol'],['overflow','protocol'],['cancel','cancelled']]){
    const h=history(),item={},captured=[];
    let opened=0,session;
    const ctrl=new AbortController(),signal=AbortSignal.any([ctrl.signal,AbortSignal.timeout(3000)]);
    const execute=pairs=>predictACP(item,h.prepare('A',pairs),{signal,current:()=>true,verified:()=>true,
      open:async()=>{
        opened++;
        session=await openACP({exe:process.execPath,args:['-e','('+server+')()',output],
          opts:{cwd:process.cwd(),stdio:['pipe','pipe','ignore']}},signal);
        return session;
      },onRequest(prompt){
        captured.push(prompt);
        if(output==='cancel')setTimeout(()=>ctrl.abort(Error('cancelled')),20);
      }});
    try{
      if(expected==='none'||expected==='filtered'){
        assert.deepEqual(await execute([first]),{kind:expected});
        assert.equal(item.session,session);
        assert.deepEqual(await execute([first,second]),{kind:'suggestion',text:'验证结果呢？'});
        assert.equal(opened,1);
        assert.equal(captured.length,2);
        assert.ok(captured.every(prompt=>characters(prompt)<=promptBudget));
        assert.ok(promptData(captured[0])[0].assistant.startsWith('结论：A 更快。'));
        assert.ok(promptData(captured[0])[0].assistant.includes('\n[中间较长内容省略]\n'));
        assert.ok(promptData(captured[0])[0].assistant.endsWith('下一步选 A 回归或 B 实测。'));
        assert.deepEqual(promptData(captured[1]),[{user:second.user,assistant:second.assistant}]);
      }else{
        await assert.rejects(execute([first]),new RegExp(expected));
        assert.equal(item.session,null);
        assert.equal(h.prepare('A',[first,second]).reset,true);
        await assert.rejects(session.predict(captured[0],AbortSignal.timeout(1000)),/offline|session/);
      }
    }finally{session?.close()}
  }
});

test('REST 两条模型通道使用同一格式与预算，区分有效建议、正常沉默和质量过滤',async()=>{
  const {rest}=await moduleFor('providers');
  const {characters,instruction,promptBudget}=await moduleFor('turns');
  const pair={user:'/compact 按原计划验证😀',assistant:'结论：可以验证。'+'"😀\n'.repeat(12000)+'选 A 或 B？'};
  assert.ok(characters(pair.assistant)>35000);
  for(const provider of ['openai','gemini']){
    for(const [raw,expected] of [['修',{kind:'suggestion',text:'修'}],['NONE',{kind:'none'}],['看起来不错',{kind:'filtered'}]]){
      const result=await rest({provider,base:'https://example.test',model:'fake',key:'test',pairs:[pair],fetcher:async(_,options)=>{
        assert.ok(characters(options.body)<=promptBudget);
        const body=JSON.parse(options.body);
        const system=body.messages?.[0].content??body.systemInstruction.parts[0].text;
        const prompt=body.messages?.[1].content??body.contents[0].parts[0].text;
        assert.equal(system,instruction);
        if(provider==='openai'){
          assert.equal(body.max_completion_tokens,300);
          assert.equal(Object.hasOwn(body,'max_tokens'),false);
          assert.equal(Object.hasOwn(body,'reasoning_effort'),false);
        }else assert.equal(body.generationConfig.maxOutputTokens,224);
        const data=promptData(prompt);
        assert.equal(data.length,1);
        assert.equal(data[0].user,pair.user);
        assert.ok(data[0].assistant.startsWith('结论：可以验证。'));
        assert.ok(data[0].assistant.includes('\n[中间较长内容省略]\n'));
        assert.ok(data[0].assistant.endsWith('选 A 或 B？'));
        return Response.json(provider==='openai'?{choices:[{finish_reason:'stop',message:{content:raw}}]}:
          {candidates:[{finishReason:'STOP',content:{parts:[{text:raw}]}}]});
      }});
      assert.deepEqual(result,expected);
    }
  }
});

test('REST 接受 20 轮并在发送前拒绝第 21 轮',async()=>{
  const {rest}=await moduleFor('providers');
  const {characters,promptBudget}=await moduleFor('turns');
  const pairs=Array.from({length:20},(_,i)=>({user:'原话'+(i+1),assistant:'答复'+(i+1)}));
  for(const provider of ['openai','gemini']){
    const request={provider,base:'https://example.test',model:'fake',key:'test'};
    const result=await rest({...request,pairs,fetcher:async(_,options)=>{
      assert.ok(characters(options.body)<=promptBudget);
      const body=JSON.parse(options.body);
      const prompt=body.messages?.[1].content??body.contents[0].parts[0].text;
      assert.deepEqual(promptData(prompt),pairs);
      return Response.json(provider==='openai'?{choices:[{finish_reason:'stop',message:{content:'NONE'}}]}:
        {candidates:[{finishReason:'STOP',content:{parts:[{text:'NONE'}]}}]});
    }});
    assert.deepEqual(result,{kind:'none'});
    await assert.rejects(rest({...request,pairs:[...pairs,{user:'原话21',assistant:'答复21'}],
      fetcher:async()=>assert.fail('21 轮对话不能发出请求')}),{message:'context'});
  }
});

test('OpenAI REST 按思考深度设置输出上限，只发送显式配置的合法档位',async()=>{
  const {rest}=await moduleFor('providers');
  const request={provider:'openai',base:'https://api.openai.com/v1',model:'gpt-6-luna',
    key:'fixture-key',pairs:[{user:'问题',assistant:'答复'}]};
  for(const [reasoningEffort,limit] of [[undefined,300],['none',300],['low',1024],['medium',1024],['high',1024],['xhigh',1024]]){
    const result=await rest({...request,reasoningEffort,fetcher:async(url,{body:raw})=>{
      assert.equal(url.pathname,'/v1/chat/completions');
      const body=JSON.parse(raw);
      assert.equal(body.model,'gpt-6-luna');
      assert.equal(body.max_completion_tokens,limit);
      assert.equal(Object.hasOwn(body,'max_tokens'),false);
      assert.equal(Object.hasOwn(body,'reasoning_effort'),reasoningEffort!==undefined);
      assert.equal(body.reasoning_effort,reasoningEffort);
      return Response.json({choices:[{finish_reason:'stop',message:{content:'\r\n先跑回归\r\n'}}]});
    }});
    assert.deepEqual(result,{kind:'suggestion',text:'先跑回归'});
  }
  for(const reasoningEffort of ['minimal','',null,42]){
    await assert.rejects(rest({...request,reasoningEffort,
      fetcher:async()=>assert.fail('非法思考深度不能发出请求')}),{message:'config'});
  }
});

test('轮询仍在上一轮时收到下一轮 Stop',async()=>{
  const {pairing}=await moduleFor('turns');let now=10;const p=pairing(()=>now);
  p.page({id:'A',key:'prev',user:'U1',phase:'final',started:1});
  now=20;p.stop({id:'A',user:'U2',time:20});now++;
  p.page({id:'A',key:'next',user:'U2',phase:'final',seenBusy:true,started:19});
  assert.equal(p.take(),'next');
});
test('T5 新轮 Stop 早到，随后先观察到 busy 再看到 final',async()=>{
  const {pairing}=await moduleFor('turns');let time=10;const pair=pairing(()=>time);
  pair.page({id:'A',key:'old',user:'a',started:0,phase:'final'});
  time=20;pair.stop({id:'A',user:'b',time});
  const p={id:'A',key:'new',user:'b',started:15,generation:'new'};
  time=21;pair.page({...p,phase:'busy'});time=22;pair.page({...p,phase:'final'});
  assert.equal(pair.take(),'new');
});
test('T12 重复回滚，本机无安装痕迹时不调用系统进程',async()=>{
  const {readFileSync}=await import('node:fs');
  const source=readFileSync(new URL('../Start Antigravity.command',import.meta.url),'utf8');
  const program=source.split("<<'ROLLBACK'\n")[1].split('\nROLLBACK\n')[0];
  const result=spawnSync('/usr/bin/python3',['-B','-c',`
from unittest.mock import patch
from pathlib import Path
import sys
with patch("pathlib.Path.home",return_value=Path("/uninstalled-next-prompt-fixture")), patch("subprocess.run",side_effect=AssertionError("unexpected process operation")):
    exec(compile(sys.stdin.read(), "rollback", "exec"))
`],{input:program,encoding:'utf8'});
  assert.equal(result.status,0,result.stderr);
});

test('ACP 在真实 HOME 下使用独立 Gemini 目录、相对 app 目录和最小环境',async t=>{
  const {homedir}=await import('node:os'),{acpOptions}=await moduleFor('providers');
  const bin=fs.mkdtempSync(join(tmpdir(),'next-prompt-bin-'));
  fs.writeFileSync(join(bin,'agy'),'#!/bin/sh\n',{mode:0o700});
  const oldPath=process.env.PATH;process.env.PATH=bin;
  t.after(()=>{process.env.PATH=oldPath;fs.rmSync(bin,{recursive:true,force:true})});
  const root='/private/test-acp',o=acpOptions(root,{agent:'next-prompt'},{isolated:true,zeroTools:true});
  assert.deepEqual(o.args,['acp','--stdio','--sandbox','--disable-telemetry','--include-default-customizations=false',
    '--agent','next-prompt','--gemini-dir',root+'/gemini','--app-data-dir','app']);
  assert.deepEqual(o.opts.env,{HOME:homedir(),PATH:'/usr/bin:/bin',LANG:'en_US.UTF-8'});
  assert.equal(o.opts.cwd,root+'/work');
});

test('短回复凭同文档相邻轮次和 Stop 配对，重挂、重复和跨会话均无效',async()=>{
  const {pairing}=await moduleFor('turns');
  const old={epoch:'doc',id:'A',generation:'g1',key:'k1',step:2,user:'u1',started:10,phase:'final'};
  const next={...old,generation:'g2',key:'k2',previousStep:2,step:4,user:'u2',started:20};
  for(const [patch,ok] of [[{},true],[{step:2},false],[{previousStep:1},false],[{epoch:'other'},false],
    [{id:'B'},false],[{generation:'g1'},false],[{user:'u1'},false]]){
    const p=pairing(()=>25);
    p.page(old);p.page(null);p.stop({id:'A',user:'u2',time:22});
    p.page({...next,...patch});assert.equal(p.take(),ok?'k2':null);
    p.page(null);p.page({...next,...patch});p.stop({id:'A',user:'u2',time:24});assert.equal(p.take(),null);
  }
  for(const stop of [{id:'B',user:'u2',time:22},{id:'A',user:'u2',time:19},{id:'A',user:'u1',time:22}]){
    const p=pairing(()=>25);p.page(old);p.page(next);p.stop(stop);assert.equal(p.take(),null);
  }
});

test('Stop 与页面的用户输入共享 NFC、换行、首尾空白规则',async()=>{
  const {userDigest}=await moduleFor('turns'),{createHash}=await import('node:crypto');
  const expected=createHash('sha256').update('é\n甲\n乙  丙').digest('hex');
  assert.equal(userDigest(' e\u0301\r\n甲\r乙  丙\n'),expected);
  assert.equal(userDigest('é\n甲\n乙  丙'),expected);
  assert.equal(hookNotice('synthetic',' e\u0301\r\n甲\r乙  丙\n').user,expected);
});

function hookNotice(conversationId,lastUserInput,fullyIdle=true){
  const child=spawnSync(process.execPath,['--input-type=module','-e',`
    import net from 'node:net';import fs from 'node:fs';
    import {EventEmitter} from 'node:events';import {syncBuiltinESMExports} from 'node:module';
    fs.lstatSync=path=>({uid:process.getuid(),mode:0o700,isDirectory:()=>!path.endsWith('.sock'),isSocket:()=>path.endsWith('.sock')});
    net.connect=()=>{const socket=new EventEmitter();socket.destroy=()=>{};
      socket.end=(data,done)=>{process.stdout.write(data);done()};setTimeout(()=>socket.emit('connect'),120);return socket};
    syncBuiltinESMExports();await import('./hooks/stop.mjs');
  `],{encoding:'utf8',input:JSON.stringify({hookEventName:'Stop',terminationReason:'NO_TOOL_CALL',
    fullyIdle,conversationId,lastUserInput})});
  assert.equal(child.status,0);const [notice,decision]=child.stdout.trim().split('\n').map(s=>JSON.parse(s));
  assert.deepEqual(decision,{decision:''});return notice;
}

test('弹层必须有可见面积，真实的列表、菜单、提及和对话框继续拦截',async()=>{
  const {pageDOM}=await moduleFor('desktop'),{runInNewContext}=await import('node:vm');
  let globalLayers=[],mentions=[];
  const doc={getSelection:()=>null,querySelectorAll:()=>globalLayers};
  const d=runInNewContext('('+pageDOM+')()', {document:doc,getComputedStyle:e=>e.style});
  const box={querySelectorAll:s=>s.includes('data-mention-id')?mentions:[],querySelector:()=>null},ed={getAttribute:()=>null,querySelector:()=>null};
  const layer=(role,width,height,children,style={})=>({getAttribute:()=>role,childElementCount:children,
    getBoundingClientRect:()=>({width,height}),checkVisibility:()=>true,style});
  for(const [popup,blocked] of [
    [layer('listbox',0,0,0),false],[layer('listbox',10,0,2),false],[layer('listbox',10,20,0),false],
    [layer('listbox',10,20,2),true],[layer('menu',10,20,1),true],[layer('dialog',10,20,1),true],
    ...[{display:'none'},{visibility:'hidden'},{opacity:'0'}].map(style=>[layer('menu',10,20,1,style),false])
  ]){
    globalLayers=[popup];assert.equal(d.blocked(ed,box),blocked);
  }
  globalLayers=[];mentions=[layer('option',16,10,1)];assert.equal(d.blocked(ed,box),true);
  mentions=[layer('option',0,10,1)];assert.equal(d.blocked(ed,box),false);
});

test('正文缺少专用标记时保留可见段落和换行，过滤思考、样式和操作按钮',async()=>{
  const {pageDOM}=await moduleFor('desktop'),{runInNewContext}=await import('node:vm');
  const {content}=runInNewContext('('+pageDOM+')()', {getComputedStyle:e=>({display:e.display})});
  const item=(selector,text)=>({nodeType:1,tagName:selector.toUpperCase(),display:'block',innerText:text,
    checkVisibility:()=>true,getClientRects:()=>[{}],closest:s=>s.split(',').includes(selector)?{}:null,matches:s=>s.split(',').includes(selector),querySelector:()=>null});
  const button=item('button','操作'),body=item('div','');
  body.childNodes=[item('details','思考'),item('style','CSS'),item('p','第一段'),button,item('p','第 二 段')];
  body.querySelector=()=>button;
  assert.equal(content(body),'第一段\n第 二 段');
});

test('后台 Stop 切回后仅消费一次，过期、摘要变化及超出容量时丢弃',async()=>{
  const {stopInbox,pairing,userDigest}=await moduleFor('turns');
  let now=100;
  const events=[],inbox=stopInbox(()=>now,(stage,{id,reason})=>events.push([stage,id,reason]));
  const pair=pairing(()=>now,inbox,'window');
  const user=userDigest('后台输入'), page=(id,fields={})=>{
    pair.page({id,active:true,key:id,user,phase:'final',started:now,...fields});
    return pair.take();
  };
  const stop=(id,digest=user)=>inbox.stop({id,user:digest,time:now},null);
  page('B');stop('A');
  assert.deepEqual(events.at(-1),['stop_queued','A','background_chat']);
  now+=60000;assert.equal(page('A',{active:false}),null);assert.equal(page('B'),null);
  assert.equal(page('A'),'A');page('B');assert.equal(page('A'),null);
  page('B');stop('replay');const delivered=now;assert.equal(page('replay'),'replay');
  page('B');now++;inbox.stop({id:'replay',user,time:delivered},null);
  assert.equal(page('replay'),null);
  assert.deepEqual(events.at(-1),['pair_skip','replay','already_consumed']);
  page('B');stop('old');now+=900001;
  assert.equal(page('old'),null);
  assert.deepEqual(events.at(-1),['pair_skip','old','background_expired']);
  stop('edited');assert.equal(page('edited',{user:userDigest('新输入'),phase:'busy'}),null);
  assert.deepEqual(events.at(-1),['pair_skip','edited','user_mismatch']);
  assert.equal(page('edited'),null);
  stop('latest',userDigest('上一条'));now++;stop('latest');
  assert.equal(page('latest'),'latest');
  for(let n=0;n<=20;n++)stop(String(n));
  assert.equal(page('0'),null);assert.equal(page('1'),'1');assert.equal(page('20'),'20');
});

test('前台预测切走后只在原轮补跑一次',async t=>{
  const {changeActiveChat,pollPage,rememberSuggestion,trackPrediction}=await moduleFor('main');
  const {pairing,userDigest}=await moduleFor('turns');
  async function start(){
    let time=1000,ready=true;
    const now=()=>time,catchUps=new Map(),cache=new Map(),requests=[],offers=[];
    const original={id:'A',key:'A1',source:'turn1',user:'问题',assistant:'答复',active:true,phase:'final'};
    let page={...original,phase:'busy'};
    const doc={pair:pairing(now),page:{poll:async()=>page,offer(...args){offers.push(args);return true}}};
    const poll=()=>pollPage(doc,cache,(p,catchUp)=>{
      const call={catchUp,deadline:new AbortController()};requests.push(call);
      call.done=trackPrediction(doc,p,catchUp,(ctrl,recoverWhile)=>{
        call.signal=ctrl.signal;
        const signal=AbortSignal.any([ctrl.signal,call.deadline.signal]);
        return recoverWhile(signal,()=>new Promise(resolve=>{
          call.finish=resolve;
          signal.addEventListener('abort',()=>resolve('cancelled'),{once:true});
        }));
      });
    },{catchUps,ready:()=>ready,now});
    await poll();doc.pair.stop({id:'A',user:userDigest(original.user),time});
    page=original;await poll();assert.equal(requests.length,1);
    return {original,catchUps,cache,requests,offers,poll,advance:ms=>{time+=ms},ready:value=>{ready=value},
      async switchAway(){
        changeActiveChat(doc,'B',catchUps,now);
        page={...original,id:'B',key:'B1',source:'other'};await poll();
      },
      async blur(){page={...page,active:false};await poll()},
      async back(changes={}){page={...original,key:'A2',...changes};await poll()}
    };
  }
  await t.test('切走立即取消，30 秒内切回等上次清理结束再补跑，二次中断不再登记',async()=>{
    const s=await start();
    await s.switchAway();
    assert.equal(s.requests[0].signal.aborted,true);
    assert.equal(await s.requests[0].done,'cancelled');
    assert.deepEqual(s.catchUps.get('A'),{source:s.original.source,userDigest:userDigest(s.original.user),
      assistantDigest:userDigest(s.original.assistant),expiresAt:31_000});
    s.advance(29_999);await s.back({phase:'draft'});
    assert.equal(s.requests.length,1);assert.equal(s.catchUps.size,1);
    s.ready(false);await s.back();
    assert.equal(s.requests.length,1);assert.equal(s.catchUps.size,1);
    s.ready(true);await s.poll();
    assert.deepEqual(s.requests.map(r=>r.catchUp),[undefined,true]);assert.equal(s.catchUps.size,0);
    await s.blur();assert.equal(await s.requests[1].done,'cancelled');
    await s.back();await s.switchAway();await s.back();
    assert.equal(s.requests.length,2);assert.equal(s.catchUps.size,0);
  });
  await t.test('过期、源轮次或摘要变化、Esc 忽略均丢弃待补跑记录',async()=>{
    for(const [label,changes,elapsed] of [
      ['过期',{},30_001],['同文重发',{source:'turn2'},500],['用户正文变化',{user:'新问题'},500],
      ['助手正文变化',{assistant:'新答复'},500],['Esc',{ignored:true,phase:'unknown'},500]
    ]){
      const s=await start();
      await s.blur();assert.equal(await s.requests[0].done,'cancelled',label);
      assert.equal(s.catchUps.size,1,label);
      s.advance(elapsed);await s.back(changes);await s.back();
      assert.equal(s.requests.length,1,label);assert.equal(s.catchUps.size,0,label);
    }
  });
  await t.test('明确沉默、质量过滤或请求失败后切走不登记，已有缓存优先恢复',async()=>{
    for(const result of ['none','filtered','protocol','rate_limit','isolation','timeout']){
      const s=await start(),[request]=s.requests;
      if(result==='timeout')request.deadline.abort();
      else{request.finish(result);assert.equal(await request.done,result)}
      await s.switchAway();await s.back();
      assert.equal(s.requests.length,1,result);assert.equal(s.catchUps.size,0,result);
    }
    const s=await start();await s.switchAway();
    rememberSuggestion(s.cache,s.original,sentence);
    await s.back();
    assert.deepEqual(s.offers.map(args=>args.slice(0,2)),[['A2',sentence]]);
    assert.equal(s.requests.length,1);assert.equal(s.catchUps.size,0);
  });
});

test('前台 Stop 等待最后一帧，超时记录具体原因，同一个通知只配给一个窗口',async()=>{
  const {stopInbox,pairing}=await moduleFor('turns');
  let now=100;
  const events=[],inbox=stopInbox(()=>now,(stage,fields)=>events.push([stage,fields.reason]));
  const pair=pairing(()=>now,inbox,'front'),other=pairing(()=>now,inbox,'other');
  const page={id:'A',user:'u',active:true,phase:'final',key:'final',started:0};
  for(const [reason,fields] of [['no_busy',{}],['user_mismatch',{user:'new'}],
    ['started_after_stop',{seenBusy:true,started:now+100000}],['no_page',null],['expired',{phase:'busy'}]]){
    inbox.stop({id:'A',user:'u',time:now},'front');
    pair.page(fields&&{...page,key:reason,...fields});assert.equal(pair.take(),null);
    now+=4001;inbox.expire();assert.deepEqual(events.at(-1),['pair_skip',reason]);
  }
  inbox.stop({id:'A',user:'u',time:now},'front');
  other.page({...page,seenBusy:true});assert.equal(other.take(),null);
  pair.page({...page,seenBusy:true});assert.equal(pair.take(),'final');
  assert.equal(other.take(),null);
  inbox.stop({id:'A',user:'u',time:now},'front');assert.equal(pair.take(),null);
  now+=4001;inbox.expire();assert.deepEqual(events.at(-1),['pair_skip','already_consumed']);
});

test('同一回复的 busy 按钮重现后，重复 Stop 不能再次触发',async()=>{
  const {pairing}=await moduleFor('turns');const p=pairing(()=>10);
  const page={id:'A',key:'k',generation:'g',user:'u',started:5};
  const stop={id:'A',user:'u',time:10};
  for(const expected of ['k',null]){
    p.page({...page,phase:'busy'});p.page({...page,phase:'final'});p.stop(stop);assert.equal(p.take(),expected);
  }
});

test('预测给冷启动和增量留足时间，ACP 到点先取消，回合失效立即取消所有请求',async t=>{
  const {predictionWindow}=await moduleFor('main'),timers=new Map();
  t.mock.method(AbortSignal,'timeout',ms=>{
    const timer=new AbortController();timers.set(ms,timer);return timer.signal;
  });
  t.mock.method(Date,'now',()=>100);
  const first=predictionWindow(new AbortController().signal);
  assert.equal(first.end,14100);assert.deepEqual([...timers.keys()],[12000,14000]);
  timers.get(12000).abort();assert.equal(first.budget.aborted,true);assert.equal(first.signal.aborted,false);
  timers.get(14000).abort();assert.equal(first.signal.aborted,true);
  const typing=new AbortController(),second=predictionWindow(typing.signal);
  typing.abort();assert.equal(second.budget.aborted,true);assert.equal(second.signal.aborted,true);
  assert.equal(second.limit.aborted,false);
});

test('同文短回复需新的轮次、已消费的上一轮 Stop 和更晚的新 Stop',async()=>{
  const {pairing}=await moduleFor('turns'),p=pairing(()=>30);
  const first={epoch:'doc',id:'A',generation:'g1',key:'k1',step:1,user:'same',started:10,phase:'final'};
  p.page({...first,seenBusy:true});p.stop({id:'A',user:'same',time:15});assert.equal(p.take(),'k1');
  const second={...first,generation:'g2',key:'k2',previousStep:1,step:3,started:18};
  p.page(second);p.stop({id:'A',user:'same',time:15});assert.equal(p.take(),null);
  p.stop({id:'A',user:'same',time:20});assert.equal(p.take(),'k2');
  p.stop({id:'A',user:'same',time:21});assert.equal(p.take(),null);
});

function isolatedHome(t,program){
  const home=fs.mkdtempSync(join(tmpdir(),'next-prompt-test-'));
  t.after(()=>fs.rmSync(home,{recursive:true,force:true}));
  const run=spawnSync(process.execPath,['--input-type=module','-e',program],{env:{...process.env,HOME:home},encoding:'utf8'});
  assert.equal(run.status,0,run.stderr);
}

test('settings 保留 OpenAI 合法思考深度，忽略非法值和缺省值',t=>isolatedHome(t,`
  import assert from 'node:assert/strict';
  import {privateDir,publish,settings} from './sidecars/predictor/config.mjs';
  privateDir();
  for(const reasoningEffort of [undefined,'none','low','medium','high','xhigh','minimal','',null,42]){
    publish('settings.json',{primary:'openai',openai:{base:'https://api.openai.com/v1',model:'gpt-6-luna',reasoningEffort}});
    const config=settings();
    assert.equal(config.primary,'openai');
    assert.equal(config.openai.base,'https://api.openai.com/v1');
    assert.equal(config.openai.model,'gpt-6-luna');
    assert.equal(config.openai.reasoningEffort,['none','low','medium','high','xhigh'].includes(reasoningEffort)?reasoningEffort:undefined);
  }
`));

test('冷启动和代次变化只清理一次私有凭据，拒绝文件和父目录链接',t=>isolatedHome(t,`
  import fs from 'node:fs';import assert from 'node:assert/strict';import {join} from 'node:path';
  import {root,privateDir,clearPredictionLogin,prepareGeneration} from './sidecars/predictor/config.mjs';
  privateDir();const app=join(root,'runner/gemini/app'),token=join(app,'antigravity-oauth-token');
  clearPredictionLogin();fs.mkdirSync(app,{recursive:true,mode:0o700});
  const outside=join(process.env.HOME,'antigravity-oauth-token');fs.writeFileSync(outside,'外部');
  fs.writeFileSync(token,'旧号');clearPredictionLogin();assert.equal(fs.existsSync(token),false);
  fs.writeFileSync(token,'新号');prepareGeneration('a',{generation:'b',predictionCacheGeneration:'b'});
  prepareGeneration('b',{generation:'b'});assert.equal(fs.readFileSync(token,'utf8'),'新号');
  prepareGeneration('b',{generation:'c'});assert.equal(fs.existsSync(token),false);
  fs.symlinkSync(outside,token);assert.throws(clearPredictionLogin);assert.ok(fs.lstatSync(token).isSymbolicLink());
  fs.unlinkSync(token);fs.rmdirSync(app);fs.symlinkSync(process.env.HOME,app);
  assert.throws(clearPredictionLogin);assert.equal(fs.readFileSync(outside,'utf8'),'外部');
`));

test('诊断保留最近 20 条、权限 0600，拒绝正文及未知元数据',t=>isolatedHome(t,`
  import fs from 'node:fs';import assert from 'node:assert/strict';import {createHash} from 'node:crypto';
  import {root,privateDir,recordStatus} from './sidecars/predictor/config.mjs';
  privateDir();const id='synthetic-conversation',secret='secret-test-input',suggestion='secret-suggestion';
  const stages=['hook_received','hook_dropped','paired','pair_skip','predict_skip','acp_start','acp_ok','acp_err','offered','shown','hidden','error'];
  for(let i=0;i<32;i++)recordStatus(stages[i%stages.length],{id,elapsedMs:i,mode:'live',provider:'acp',reason:secret,user:secret,suggestion,token:'secret-token',apiKey:'secret-key',ws:'ws://secret'});
  recordStatus(secret,{reason:suggestion});
  const path=root+'/last-status.json',raw=fs.readFileSync(path,'utf8'),rows=JSON.parse(raw);
  assert.equal(fs.statSync(path).mode&0o777,0o600);assert.equal(rows.length,20);
  assert.deepEqual(rows.map(r=>r.elapsedMs),Array.from({length:20},(_,i)=>i+12));
  for(const r of rows){
    assert.ok(stages.includes(r.stage));assert.ok(r.time);
    assert.ok(Object.keys(r).every(k=>['time','stage','reason','convHash6','mode','elapsedMs','provider'].includes(k)));
    assert.equal(r.convHash6,createHash('sha256').update(id).digest('hex').slice(0,6));
  }
  assert.ok(!['secret',id,'ws://'].some(v=>raw.includes(v)));
  const predictionStages=[['acp_none',undefined],['acp_filtered',undefined],['predict_skip','control_command'],
    ['predict_skip','empty']];
  for(const [stage,reason] of predictionStages)recordStatus(stage,{id,reason,assistant:secret,user:secret,suggestion});
  const predictionRows=JSON.parse(fs.readFileSync(path,'utf8')).slice(-predictionStages.length);
  assert.deepEqual(predictionRows.map(({stage,reason})=>[stage,reason]),predictionStages);
  assert.ok(!JSON.stringify(predictionRows).includes('secret'));
  recordStatus('rest_err',{id,provider:'openai',reason:'auth',key:secret});
  const restError=JSON.parse(fs.readFileSync(path,'utf8')).at(-1);
  assert.deepEqual([restError.stage,restError.provider,restError.reason],['rest_err','openai','auth']);
  assert.ok(!JSON.stringify(restError).includes('secret'));
`));

test('正常沉默、跳过和日常交互均不发通知',async()=>{
  const {errorNotifier}=await moduleFor('config');
  const sent=[],notifier=errorNotifier({send:(...args)=>sent.push(args)});
  const events=[['acp_none'],['acp_filtered'],['hook_dropped','not_idle'],['hook_dropped','socket'],
    ['acp_err','cancelled'],['predict_skip','stale'],['predict_skip','control_command'],['predict_skip','empty'],
    ['stop_queued','background_chat'],['pair_skip','background_expired'],['pair_skip','expired'],
    ['hidden','not_visible'],['shown'],['paired'],['error','prediction'],['error','isolation']];
  for(const [stage,reason] of [...events,...events])notifier.observe(stage,{reason});
  assert.deepEqual(sent,[]);
});

test('模型两次失败才通知，正常响应清零，冷却后可再次通知',async()=>{
  const {errorNotifier}=await moduleFor('config');
  let time=0;
  const sent=[],notifier=errorNotifier({now:()=>time,send:(...args)=>sent.push(args)});
  const timeout=()=>notifier.observe('acp_err',{reason:'timeout'});
  timeout();assert.equal(sent.length,0);
  for(const stage of ['acp_ok','acp_none','acp_filtered']){
    notifier.observe(stage);timeout();assert.equal(sent.length,0);
  }
  timeout();assert.deepEqual(sent,[['下一步建议异常','预测模型连续请求失败，请查看 last-status.json。']]);
  time=599999;
  timeout();timeout();assert.equal(sent.length,1);
  time=600000;
  timeout();assert.equal(sent.length,1);
  timeout();assert.equal(sent.length,2);
});

test('只有指定的 ACP 请求失败计入两次通知阈值',async()=>{
  const {errorNotifier}=await moduleFor('config');
  for(const reason of ['timeout','rate_limit','unavailable','protocol','offline','empty']){
    const sent=[],notifier=errorNotifier({send:(...args)=>sent.push(args)});
    notifier.observe('acp_err',{reason});
    notifier.observe('predict_skip',{reason});
    notifier.observe('acp_err',{reason:'cancelled'});
    assert.equal(sent.length,0,reason);
    notifier.observe('acp_err',{reason:'timeout'});
    assert.equal(sent.length,1,reason);
  }
});

test('REST 鉴权失败立即通知，各通道的连续失败分别计数且正常响应清零',async()=>{
  const {errorNotifier}=await moduleFor('config');
  const sent=[],notifier=errorNotifier({send:(_title,message)=>sent.push(message)});
  const fail=(provider,reason='unavailable')=>notifier.observe('rest_err',{provider,reason});
  fail('openai','auth');
  assert.deepEqual(sent,['预测通道登录或隔离校验异常，请查看 last-status.json。']);
  fail('openai','auth');
  fail('openai');
  fail('gemini');
  notifier.observe('rest_ok',{provider:'openai'});
  fail('openai');
  assert.equal(sent.length,1);
  fail('openai');
  assert.deepEqual(sent.slice(1),['预测模型连续请求失败，请查看 last-status.json。']);
});

test('结构异常立即通知，各类别独立冷却且通知只含固定文案',async()=>{
  const {errorNotifier}=await moduleFor('config');
  let time=0;
  const sent=[],notifier=errorNotifier({now:()=>time,send:(...args)=>sent.push(args)});
  const observe=(stage,reason)=>notifier.observe(stage,{reason,id:'private-id',user:'private-input',
    token:'private-token',ws:'ws://private-path'});
  observe('error','ineligible');
  assert.equal(sent.length,1);
  observe('error','discovery');
  assert.equal(sent.length,2);
  observe('acp_err','auth');
  assert.deepEqual(sent,[
    ['下一步建议异常','Antigravity 版本或配置变化，下一步建议已暂停，请重新运行安装验证。'],
    ['下一步建议异常','未连上 Antigravity 调试端口，请用 Start Antigravity.command 启动。'],
    ['下一步建议异常','预测通道登录或隔离校验异常，请查看 last-status.json。']
  ]);
  time=599999;
  for(const [stage,reason] of [['error','config'],['error','page'],['error','socket'],
    ['predict_skip','auth'],['predict_skip','isolation'],['acp_err','isolation']])observe(stage,reason);
  assert.equal(sent.length,3);
  time=600001;
  observe('error','config');observe('error','socket');observe('predict_skip','isolation');
  assert.deepEqual(sent.slice(3),sent.slice(0,3));
});

test('macOS 通知使用独立参数和无等待的子进程，其他平台跳过',async()=>{
  const {notifyMacOS}=await moduleFor('config');
  const calls=[],child=new EventEmitter();
  let unrefs=0;
  child.unref=()=>unrefs++;
  const run=(...args)=>{calls.push(args);return child};
  const title='--标题 "引号"',message='正文\nend run';
  notifyMacOS(title,message,{platform:'linux',run});
  assert.deepEqual(calls,[]);
  notifyMacOS(title,message,{platform:'darwin',run});
  assert.deepEqual(calls,[['/usr/bin/osascript',[
    '-e','on run argv',
    '-e','display notification (item 2 of argv) with title (item 1 of argv)',
    '-e','end run','--',title,message
  ],{stdio:'ignore'}]]);
  assert.equal(unrefs,1);
  assert.equal(child.emit('error',Error('spawn failed')),true);
  assert.doesNotThrow(()=>notifyMacOS(title,message,{platform:'darwin',run(){throw Error('spawn failed')}}));
});

test('后台排队和配对原因写入诊断，所有阶段只含白名单元数据',t=>isolatedHome(t,`
  import assert from 'node:assert/strict';
  import {privateDir,readPrivate,recordStatus} from './sidecars/predictor/config.mjs';
  privateDir();
  const reasons=['background_chat','no_busy','started_after_stop','user_mismatch','already_consumed','expired','no_page','background_expired','background_evicted'];
  for(const reason of reasons)recordStatus(reason==='background_chat'?'stop_queued':'pair_skip',{
    reason,id:'private-id',assistant:'private-answer',user:'private-input',suggestion:'private-suggestion',token:'private-token',ws:'ws://private-path'});
  const rows=readPrivate('last-status.json');
  assert.equal(rows[0].stage,'stop_queued');assert.deepEqual(rows.map(r=>r.reason),reasons);
  for(const row of rows)assert.deepEqual(Object.keys(row).sort(),['convHash6','reason','stage','time']);
  assert.ok(!JSON.stringify(rows).includes('private'));
`));

test('Stop 无法连接时仍放行主聊，诊断只记录脱敏原因',t=>isolatedHome(t,`
  import assert from 'node:assert/strict';import {spawnSync} from 'node:child_process';
  import {privateDir,readPrivate} from './sidecars/predictor/config.mjs';
  privateDir();const r=spawnSync(process.execPath,['hooks/stop.mjs'],{encoding:'utf8',input:JSON.stringify({
    hookEventName:'Stop',fullyIdle:true,terminationReason:'NO_TOOL_CALL',conversationId:'private-conv',lastUserInput:'private-input'})});
  assert.equal(r.status,0);assert.deepEqual(JSON.parse(r.stdout),{decision:''});
  const rows=readPrivate('last-status.json');assert.equal(rows.length,1);assert.equal(rows[0].stage,'hook_dropped');
  assert.equal(rows[0].reason,'socket');assert.ok(!JSON.stringify(rows).includes('private'));
`));

test('正文中的附件名、缩略图、按钮和空白不参与配对',async()=>{
  const {pageDOM}=await moduleFor('desktop'),{runInNewContext}=await import('node:vm');
  const {userText}=runInNewContext('('+pageDOM+')()', {getComputedStyle:()=>({display:'block'})});
  const element=(selector,innerText)=>({nodeType:1,tagName:'DIV',innerText,closest:()=>null,
    checkVisibility:()=>true,getClientRects:()=>[{}],querySelector:()=>null,matches:s=>s.split(',').includes(selector)});
  const attachment=element('[data-testid="user-message-media-scroll"]','preview.png');
  const root=element('div','');
  root.querySelector=()=>attachment;
  root.childNodes=[attachment,element('img','preview.png'),element('button','Copy'),element('p','First'),element('p','Second')];
  assert.equal(userText(root),'First\nSecond');
  root.childNodes.splice(3,2,element('p','   '));assert.equal(userText(root),'');
});

test('安装、保留自定义配置、升级停用、显式刷新和两次回滚',t=>{
  const home=fs.mkdtempSync(join(tmpdir(),'next-prompt-install-'));
  t.after(()=>fs.rmSync(home,{recursive:true,force:true}));
  const bin=join(home,'bin');fs.mkdirSync(bin);
  const model='gemini-4-hydrogen-low';
  // 模拟 CLI 协议及版本，安装仍走完整的 shell 入口。
  function fakeCli(){
    const fs=require('node:fs'),args=process.argv.slice(2),home=process.env.HOME;
    if(args[0]==='--version'){
      if(!process.env.TEST_CLI){process.exitCode=1;return}
      console.log(process.env.TEST_CLI);return;
    }
    if(args[0]==='plugin'){fs.appendFileSync(home+'/actions',args.join(' ')+'\n');return}
    if(args[0]!=='acp')throw Error('unexpected agy command');
    fs.appendFileSync(home+'/actions','acp\n');
    const send=v=>console.log(JSON.stringify(v));
    require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
      const {id,method}=JSON.parse(line);
      if(method==='session/prompt')send({method:'session/update',params:{sessionId:'test',update:{
        sessionUpdate:'agent_message_chunk',content:{type:'text',text:'OK'}}}});
      const replies={initialize:{protocolVersion:1},'session/new':{sessionId:'test',effectiveTools:['manage_task'],
        models:{availableModels:[{modelId:'gemini-4-hydrogen-low'}]}},'session/prompt':{stopReason:'end_turn'},'session/set_model':{}};
      send({id,result:replies[method]});
    });
  }
  fs.writeFileSync(join(bin,'agy'),'#!'+process.execPath+'\n('+fakeCli+')();',{mode:0o700});
  fs.symlinkSync(process.execPath,join(bin,'node'));
  const preloader=join(home,'versions.mjs');
  fs.writeFileSync(preloader,`
    import cp from 'node:child_process';import {syncBuiltinESMExports} from 'node:module';
    const original=cp.spawnSync;
    cp.spawnSync=(file,...args)=>file==='/usr/libexec/PlistBuddy'?{status:0,stdout:process.env.TEST_APP}:original(file,...args);
    syncBuiltinESMExports();`);
  const env={...process.env,HOME:home,PATH:bin+':/usr/bin:/bin',TEST_APP:'2.38.0',TEST_CLI:'1.5.25',NODE_OPTIONS:'--import='+pathToFileURL(preloader).href};
  const install=(args=[],app=env.TEST_APP,cli=env.TEST_CLI)=>spawnSync('/bin/bash',['./install.sh',...args],
    {env:{...env,TEST_APP:app,TEST_CLI:cli},encoding:'utf8'});
  const link=join(home,'.gemini/config/plugins/antigravity-next-prompt'),root=join(home,'Library/Caches/antigravity-next-prompt');
  const settings=join(root,'settings.json'),validation=join(root,'acp-validation.json');
  let result=install();assert.equal(result.status,0,result.stderr);
  assert.equal(fs.realpathSync(link),fs.realpathSync('.'));
  for(const file of [settings,validation])assert.equal(fs.statSync(file).mode&0o777,0o600);
  const cfg=JSON.parse(fs.readFileSync(settings));
  assert.deepEqual([cfg.mode,cfg.primary,cfg.acpModel,cfg.fallbackMode],['live','acp',model,'manual']);
  const before=fs.statSync(validation).ino;
  result=install([],'2.38.1','1.5.26');assert.equal(result.status,0,result.stderr);
  assert.deepEqual(JSON.parse(fs.readFileSync(settings)).proof,{...cfg.proof,app:'2.38.1',cli:'1.5.26'});
  assert.equal(fs.statSync(validation).ino,before);
  cfg.primary='gemini';cfg.custom={keep:true};const custom=JSON.stringify(cfg,null,4);
  fs.writeFileSync(settings,custom);
  result=install();assert.equal(result.status,0,result.stderr);assert.equal(fs.readFileSync(settings,'utf8'),custom);
  assert.equal(fs.statSync(validation).ino,before);
  assert.equal(install(['--refresh'],'9.9.9').status,1);
  cfg.proof.app='older';fs.writeFileSync(settings,JSON.stringify(cfg));
  assert.equal(install().status,1);result=install(['--refresh']);assert.equal(result.status,0,result.stderr);
  assert.deepEqual(JSON.parse(fs.readFileSync(settings)),{...cfg,proof:{...cfg.proof,app:'2.38.0'}});
  const external={...cfg,primary:'openai',openai:{base:'https://example.test/v1',model:'gpt-6-luna',reasoningEffort:'low'},
    gemini:{model:'gemini-test'},acpModel:'custom-acp',fallbackMode:'auto',fallbackProvider:'gemini',
    proof:{...cfg.proof,app:'2.38.0',openai:true,gemini:true}};
  fs.writeFileSync(settings,JSON.stringify(external));
  const prior={...JSON.parse(fs.readFileSync(validation)),accountVerified:false};
  fs.writeFileSync(validation,JSON.stringify(prior));
  result=install(['--refresh'],'2.38.1','1.5.26');assert.equal(result.status,0,result.stderr);
  const refreshed={...external,proof:{...external.proof,app:'2.38.1',cli:'1.5.26'}};
  assert.deepEqual(JSON.parse(fs.readFileSync(settings)),refreshed);
  assert.deepEqual(JSON.parse(fs.readFileSync(validation)),prior);
  assert.equal(install(['--refresh'],'2.39.0','1.5.26').status,1);
  assert.equal(install(['--refresh'],'2.38.1','1.6.0').status,1);
  assert.deepEqual(JSON.parse(fs.readFileSync(settings)),refreshed);
  const noCliVersion=spawnSync(process.execPath,['--input-type=module','-e',`
    import assert from 'node:assert/strict';
    import {settings} from './sidecars/predictor/config.mjs';
    import {buildIdentity,canAttach} from './sidecars/predictor/main.mjs';
    assert.throws(()=>buildIdentity());
    const builds=buildIdentity({requireCli:false});
    assert.equal(builds.cli,undefined);
    assert.equal(canAttach(settings(),builds),true);
  `],{env:{...env,TEST_CLI:''},encoding:'utf8'});
  assert.equal(noCliVersion.status,0,noCliVersion.stderr);
  const findAgy=spawnSync(process.execPath,['--input-type=module','-e',
    "import {agyExecutable} from './sidecars/predictor/config.mjs'; console.log(agyExecutable())"],
    {env:{...env,PATH:'/usr/bin:/bin'},encoding:'utf8'});
  assert.equal(findAgy.status,0,findAgy.stderr);
  assert.equal(fs.realpathSync(findAgy.stdout.trim()),fs.realpathSync(join(bin,'agy')));
  const foreign=join(root,'runner/gemini/config/agents/other.md');
  fs.writeFileSync(foreign,'extra agent');
  assert.equal(install(['--refresh']).status,1);
  assert.equal(fs.statSync(validation).ino,before);
  // 只模拟系统没有桌面进程；回滚本身仍执行真实的注册移除、软链和缓存清理。
  const source=fs.readFileSync('Start Antigravity.command','utf8');
  const program=source.split("<<'ROLLBACK'\n")[1].split('\nROLLBACK\n')[0];
  for(let i=0;i<2;i++){
    const run=spawnSync('/usr/bin/python3',['-B','-c',`
from unittest.mock import patch
import sys, subprocess
real = subprocess.run
def safe(args, **kw):
    if args[0] == "/usr/bin/pgrep": return subprocess.CompletedProcess(args, 1, stdout="")
    if str(args[0]).endswith("/bin/agy"): return real(args, **kw)
    raise AssertionError(args)
with patch("subprocess.run", side_effect=safe):
    exec(compile(sys.stdin.read(), "rollback", "exec"))
`],{input:program,env,encoding:'utf8'});
    assert.equal(run.status,0,run.stderr);
  }
  assert.equal(fs.existsSync(root),false);assert.equal(fs.lstatSync(link,{throwIfNoEntry:false}),undefined);
  const actions=fs.readFileSync(join(home,'actions'),'utf8').trim().split('\n');
  assert.equal(actions.filter(v=>v==='acp').length,1);
  assert.equal(actions.at(-1),'plugin uninstall antigravity-next-prompt');
});

test('禁用缓存时 agyExecutable 直接查找已安装的 CLI',async t=>{
  const {agyExecutable}=await moduleFor('config');
  const mocks=[
    t.mock.method(fs,'lstatSync',()=>undefined),
    t.mock.method(fs,'accessSync',()=>{}),
    t.mock.method(fs,'statSync',()=>({isFile:()=>true}))
  ];
  syncBuiltinESMExports();
  try{
    assert.equal(agyExecutable({includeCache:false}),join(homedir(),'.local/bin/agy'));
    assert.equal(mocks[0].mock.callCount(),0);
  }finally{
    for(const method of mocks)method.mock.restore();
    syncBuiltinESMExports();
  }
});

test('旧版 ACP 只从本轮模型请求辨认工具，缺少完整请求时拒绝签发',()=>{
  const result=spawnSync('/usr/bin/python3',['-IB','-c',`
import runpy
names=runpy.run_path("scripts/check-tools.py")["names"]
def field(number, value):
    tag=(number<<3)|2
    prefix=bytes([tag]) if tag<128 else bytes([(tag&127)|128,tag>>7])
    return prefix+bytes([len(value)])+value
def model(tools, full=True):
    return field(1,(field(2,b'probe') if full else b'')+b''.join(field(8,field(1,t)) for t in tools)+field(19,b'model'))
assert names(model([]))==[]
assert names(model([b'manage_task',b'read_file']))==['manage_task','read_file']
for invalid in [model([],False),model([])[:-1],field(1,field(2,b'x')+field(19,b'm')+field(8,b''))]:
    try: names(invalid)
    except (ValueError,IndexError): continue
    raise AssertionError("invalid metadata accepted")
`],{encoding:'utf8'});
  assert.equal(result.status,0,result.stderr);
});

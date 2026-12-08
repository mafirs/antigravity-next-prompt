import {homedir,userInfo} from 'node:os';
import {join,resolve,isAbsolute} from 'node:path';
import {accessSync,statSync,lstatSync,mkdirSync,openSync,closeSync,fstatSync,readFileSync,readdirSync,writeFileSync,renameSync,realpathSync,constants} from 'node:fs';
import {spawnSync,spawn} from 'node:child_process';
import {randomUUID,createHash} from 'node:crypto';
import {pathToFileURL} from 'node:url';
export const root=join(homedir(),'Library/Caches/antigravity-next-prompt');
export const app='/Applications/Antigravity.app/Contents/MacOS/Antigravity';
export const keyNames=['NEXT_PROMPT_OPENAI_KEY','NEXT_PROMPT_GEMINI_KEY'];
export const openaiReasoningEfforts=['none','low','medium','high','xhigh'];
export function sameMinor(a,b){
  const version=/^(\d+\.\d+)(?:\.\d+)?$/;
  if(typeof a!=='string'||typeof b!=='string')return false;
  const minor=version.exec(a)?.[1];
  return minor!==undefined&&minor===version.exec(b)?.[1];
}
export function readKeychainKey(account,{platform=process.platform,run=spawnSync}={}){
  if(platform!=='darwin'||!keyNames.includes(account))return null;
  try{
    const result=run('/usr/bin/security',['find-generic-password','-s','antigravity-next-prompt','-a',account,'-w'],
      {encoding:'utf8',stdio:['ignore','pipe','ignore'],timeout:1800});
    return result.status===0?result.stdout?.trim()||null:null;
  }catch{return null}
}
export function privateDir(path=root) {
  mkdirSync(path,{mode:0o700,recursive:true});
  const st=lstatSync(path);
  if(!st.isDirectory()||st.uid!==process.getuid()||(st.mode&0o077))throw Error('私有目录权限异常');
}
export function readPrivate(name){
  const fd=openSync(join(root,name),constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try{
    const st=fstatSync(fd);
    if(!st.isFile()||st.uid!==process.getuid()||(st.mode&0o077)||st.size>65536)throw Error('私有文件无效');
    return JSON.parse(readFileSync(fd,'utf8'));
  }finally{closeSync(fd)}
}
export function publish(name,value){
  const temp=join(root,'.'+randomUUID());
  writeFileSync(temp,JSON.stringify(value),{flag:'wx',mode:0o600});renameSync(temp,join(root,name));
}
export function coldPolicy(results,confirm) {
  if(results.some(x=>keyNames.includes(x)))return 'block';
  if(results.length&&results.every(x=>x==='clean'))return 'eligible';
  return confirm===true?'acp-only':'exit';
}
export function command(bin,args) {
  const res=spawnSync(bin,args,{encoding:'utf8',timeout:1800,stdio:['ignore','pipe','ignore']});
  if(res.status!==0)throw Error('本机进程检查失败');
  return res.stdout.trim();
}
export function agyExecutable({includeCache=true}={}){
  const directories=[join(homedir(),'.local/bin'),...(process.env.PATH||'').split(':'),'/opt/homebrew/bin','/usr/local/bin'];
  const cache=includeCache?lstatSync(root,{throwIfNoEntry:false}):undefined;
  if(cache?.isDirectory()&&cache.uid===process.getuid()&&!(cache.mode&0o077)&&lstatSync(join(root,'agy'),{throwIfNoEntry:false})?.isSymbolicLink())
    directories.push(root);
  for(const dir of directories.filter(dir=>isAbsolute(dir))){
    const file=join(dir,'agy');
    try {
      accessSync(file,constants.X_OK);
      if(statSync(file).isFile())return file;
    } catch(e){if(!['ENOENT','EACCES','ENOTDIR'].includes(e.code))throw e}
  }
  throw Error('agy not found. Install the Antigravity CLI and check PATH.');
}
export function startStamp(pid) {
  return command('/bin/ps',['-p',String(pid),'-o','lstart=']);
}
function inspectEnvironment() {
  const results=keyNames.filter(k=>Object.hasOwn(process.env,k));
  if(results.length)return results;
  const env={...process.env,NEXT_PROMPT_NODE_BIN:process.execPath,ANTIGRAVITY_RESOLVING_ENVIRONMENT:'1',DISABLE_AUTO_UPDATE:'true',ZSH_TMUX_AUTOSTARTED:'true',ZSH_TMUX_AUTOSTART:'false'};
  const probe='"$NEXT_PROMPT_NODE_BIN" -e \'process.stdout.write("\\nAGY-"+["NEXT_PROMPT_OPENAI_KEY","NEXT_PROMPT_GEMINI_KEY"].filter(k=>Object.hasOwn(process.env,k)).join(",")+"-END\\n")\'';
  for(const shell of new Set([process.env.SHELL||userInfo().shell,'/bin/zsh','/bin/bash'])){
    const stdin=/\/(t?csh)$/.test(shell);
    const p=spawnSync(shell,stdin?['-l']:['-ilc',probe],{env,input:stdin?probe+'\n':'',encoding:'utf8',timeout:3500,killSignal:'SIGKILL',maxBuffer:262144});
    const matches=[...(p.stdout||'').matchAll(/^AGY-(.*)-END$/gm)];
    const keys=matches.flatMap(m=>m[1].split(',').filter(k=>keyNames.includes(k)));
    results.push(...(keys.length?keys:[p.status===0&&matches.length===1&&matches[0][1]===''?'clean':'unknown']));
  }
  return results;
}
// 所有删除都从固定私有目录向下检查，不接受外部传入路径。
export function clearPredictionLogin(){
  // 固定父目录的文件描述符，即使检查后目录被替换也不会跟随新链接。
  const cleanup=`
import os, stat, sys
flags = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
parent = os.open(sys.argv[1], flags)
for index, part in enumerate(("Library", "Caches", "antigravity-next-prompt", "runner", "gemini", "app")):
    try:
        child = os.open(part, flags, dir_fd=parent)
    except FileNotFoundError:
        sys.exit(0)
    os.close(parent)
    parent = child
    entry = os.fstat(parent)
    if entry.st_uid != os.getuid() or (index >= 2 and entry.st_mode & 0o077):
        sys.exit(1)
name = "antigravity-oauth-token"
try:
    entry = os.stat(name, dir_fd=parent, follow_symlinks=False)
except FileNotFoundError:
    sys.exit(0)
if not stat.S_ISREG(entry.st_mode) or entry.st_uid != os.getuid() or entry.st_nlink != 1:
    sys.exit(1)
os.unlink(name, dir_fd=parent)
`;
  const result=spawnSync('/usr/bin/python3',['-IB','-c',cleanup,realpathSync(homedir())],{stdio:'ignore',timeout:3000});
  if(result.status!==0)throw Error('isolation');
}
export function prepareGeneration(previous,next){
  if(!next.generation||typeof next.generation!=='string')throw Error('isolation');
  if(previous!==next.generation&&next.predictionCacheGeneration!==next.generation)clearPredictionLogin();
}

export function notifyMacOS(title,message,{platform=process.platform,run=spawn}={}){
  if(platform!=='darwin')return;
  try{
    const child=run('/usr/bin/osascript',[
      '-e','on run argv',
      '-e','display notification (item 2 of argv) with title (item 1 of argv)',
      '-e','end run','--',title,message
    ],{stdio:'ignore'});
    child.on('error',()=>{});
    child.unref();
  }catch{}
}

const notificationMessages={
  version:'Antigravity 版本或配置变化，下一步建议已暂停，请重新运行安装验证。',
  connect:'未连上 Antigravity 调试端口，请用 Start Antigravity.command 启动。',
  auth:'预测通道登录或隔离校验异常，请查看 last-status.json。',
  model:'预测模型连续请求失败，请查看 last-status.json。'
};
export function errorNotifier({now=Date.now,send=notifyMacOS,cooldownMs=10*60*1000}={}){
  const lastSent=new Map(),failureStreak=new Map();
  return {observe(stage,{reason,provider='acp'}={}){
    if(['acp_ok','acp_none','acp_filtered','rest_ok'].includes(stage))failureStreak.delete(provider);
    const requestFailed=stage==='acp_err'||stage==='rest_err';
    let category;
    if(stage==='error'&&['ineligible','config'].includes(reason))category='version';
    else if(stage==='error'&&['page','discovery','socket'].includes(reason))category='connect';
    else if((requestFailed||stage==='predict_skip')&&['auth','isolation'].includes(reason))category='auth';
    else if(stage==='rest_err'&&reason==='config')category='version';
    else if(requestFailed&&['timeout','rate_limit','unavailable','protocol','offline','empty'].includes(reason)){
      const streak=(failureStreak.get(provider)??0)+1;
      if(streak<2){failureStreak.set(provider,streak);return}
      failureStreak.delete(provider);
      category='model';
    }else return;
    const time=now(),previous=lastSent.get(category);
    if(previous!==undefined&&time-previous<cooldownMs)return;
    lastSent.set(category,time);
    send('下一步建议异常',notificationMessages[category]);
  }};
}

const stages=new Set(['hook_received','hook_dropped','stop_queued','paired','pair_skip','predict_skip','acp_start','acp_ok','acp_none','acp_filtered','acp_err','rest_ok','rest_err','offered','shown','hidden','error']);
const reasons=new Set(['invalid','not_idle','no_page','no_busy','started_after_stop','user_mismatch','already_consumed','expired','background_chat','background_expired','background_evicted','catch_up','stale','busy','isolation','empty','control_command','none','filtered','timeout','rate_limit','unavailable','auth','protocol','offline','cancelled','config','context','page','discovery','prediction','ineligible','socket','not_visible','other']);
function safeEvent(stage,fields,time){
  const row={time,stage};
  if(reasons.has(fields.reason))row.reason=fields.reason;
  if(['fixed','live'].includes(fields.mode))row.mode=fields.mode;
  if(['acp','openai','gemini'].includes(fields.provider))row.provider=fields.provider;
  if(Number.isSafeInteger(fields.elapsedMs)&&fields.elapsedMs>=0)row.elapsedMs=fields.elapsedMs;
  return row;
}
// Darwin 的 O_EXLOCK 在打开目录时加锁；文件替换后目录锁仍有效，进程退出即释放。
const directoryLock=process.platform==='darwin'?0x20:0;
export function recordStatus(stage,fields={}){
  if(!stages.has(stage))return;
  const flags=constants.O_DIRECTORY|constants.O_NOFOLLOW|constants.O_NONBLOCK|directoryLock;
  const end=performance.now()+24;
  let fd;
  while(fd===undefined){
    try{fd=openSync(root,flags)}catch(e){
      if(e.code!=='EAGAIN'||performance.now()>=end)throw e;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,2);
    }
  }
  try{
    const st=fstatSync(fd);
    if(st.uid!==process.getuid()||(st.mode&0o077))throw Error('isolation');
    appendStatus(stage,fields);
  }finally{closeSync(fd)}
}
function appendStatus(stage,fields){
  let rows=[];
  try{
    rows=readPrivate('last-status.json').filter(r=>r&&stages.has(r.stage)&&Number.isSafeInteger(r.time)).slice(-19).map(r=>{
      const row=safeEvent(r.stage,r,r.time);
      if(typeof r.convHash6==='string'&&/^[a-f0-9]{6}$/.test(r.convHash6))row.convHash6=r.convHash6;
      return row;
    });
  }catch(e){if(e.code!=='ENOENT')throw e}
  const row=safeEvent(stage,fields,Date.now());
  if(typeof fields.id==='string'&&fields.id)row.convHash6=createHash('sha256').update(fields.id).digest('hex').slice(0,6);
  // 连续轮询遇到同一故障时，保留首次记录，避免刷掉之前的阶段。
  const last=rows.at(-1);
  if(stage==='error'&&last?.stage===stage&&last.reason===row.reason&&last.convHash6===row.convHash6&&row.time-last.time<4000)return;
  publish('last-status.json',[...rows,row]);
}
export function isolationBinding(runner=join(root,'runner'),requireDefaults=false){
  const runnerInfo=lstatSync(runner);
  if(!runnerInfo.isDirectory()||runnerInfo.uid!==process.getuid()||(runnerInfo.mode&0o077))throw Error('isolation');
  function stamp(path){
    try{const st=lstatSync(path,{bigint:true});return [st.dev,st.ino,st.ctimeNs].map(String)}
    catch(e){if(e.code==='ENOENT')return null;throw e}
  }
  // 首次启动会在这两个私有目录创建缓存和 CLI 默认配置。绑定目录身份及实际配置。
  function directory(relative,ignored){
    const path=join(runner,relative),st=lstatSync(path,{bigint:true});
    if(!st.isDirectory()||Number(st.uid)!==process.getuid()||(Number(st.mode)&0o077))throw Error('isolation');
    return [String(st.dev),String(st.ino),...readdirSync(path).sort().filter(name=>!ignored.includes(name))
      .map(name=>[name,stamp(join(path,name))])];
  }
  function cliDefault(name,expected){
    const path=join(runner,'gemini/config',name),st=lstatSync(path,{throwIfNoEntry:false});
    if(!st)return null;
    if(st.uid===process.getuid()&&!(st.mode&0o077)){
      if(name==='projects'&&st.isDirectory()&&!readdirSync(path).length)return null;
      if(st.isFile()&&st.size<1024&&expected!==undefined&&readFileSync(path,'utf8').trim()===expected)return null;
    }
    return stamp(path);
  }
  const configDefaults={'.migrated':'','mcp_config.json':'','projects':undefined,
    'config.json':JSON.stringify({plugins:{swarm:{enabled:true}}},null,2)};
  const appDir=lstatSync(join(runner,'gemini/app'),{throwIfNoEntry:false});
  if(appDir&&(!appDir.isDirectory()||appDir.uid!==process.getuid()||(appDir.mode&0o077)))throw Error('isolation');
  const policy=join(runner,'gemini/config/agents/next-prompt.md'),st=lstatSync(policy);
  if(!st.isFile()||st.uid!==process.getuid()||(st.mode&0o077)||st.size>65536)throw Error('isolation');
  const digest=createHash('sha256').update(readFileSync(policy)).digest('hex');
  const gemini=directory('gemini',['app','config']);
  const config=directory('gemini/config',['agents',...Object.keys(configDefaults)]);
  const defaults=Object.entries(configDefaults).map(([name,value])=>cliDefault(name,value));
  const agents=directory('gemini/config/agents',['next-prompt.md']);
  const overrides=['gemini/antigravity-cli/settings.json','gemini/app/settings.json','work/.agents'].map(p=>stamp(join(runner,p)));
  if(requireDefaults&&([gemini,config,agents].some(dir=>dir.length!==2)||[...defaults,...overrides].some(Boolean)))throw Error('Unexpected ACP runner configuration. Inspect it before validating.');
  return JSON.stringify(['acp-private-runner-v3',process.getuid(),resolve(runner),digest,
    gemini,config,...defaults,agents,...overrides]);
}

export function settings(){
  let s;
  try{s=readPrivate('settings.json')}catch(e){if(e.code!=='ENOENT')throw e;s={}}
  const env=process.env,reasoningEffort=s.openai?.reasoningEffort;
  return {mode:s.mode||'fixed',testConversation:s.testConversation,proof:s.proof||{},agent:s.agent,acpModel:s.acpModel??'gemini-4-hydrogen-low',
    primary:s.primary??env.NEXT_PROMPT_PRIMARY??'acp',fallbackMode:s.fallbackMode??env.NEXT_PROMPT_FALLBACK_MODE??'manual',
    fallbackProvider:s.fallbackProvider??env.NEXT_PROMPT_FALLBACK_PROVIDER??null,
    openai:{base:s.openai?.base??env.NEXT_PROMPT_OPENAI_BASE_URL,model:s.openai?.model??env.NEXT_PROMPT_OPENAI_MODEL,
      reasoningEffort:openaiReasoningEfforts.includes(reasoningEffort)?reasoningEffort:undefined},
    gemini:{base:'https://generativelanguage.googleapis.com',model:s.gemini?.model??env.NEXT_PROMPT_GEMINI_MODEL}};
}
async function launch(){
  const {verify,DesktopVerificationError}=await import('./desktop.mjs');
  privateDir();
  const existing=spawnSync('/usr/bin/pgrep',['-x','Antigravity'],{encoding:'utf8'});
  if(existing.status===0){
    try{verify(readPrivate('instance.json'));console.log('已在使用本启动器启动的桌面。');return}catch{throw Error('请用 ⌘Q 正常退出 Antigravity，再打开启动器。')}
  }
  if(existing.status!==1)throw Error('无法检查现有桌面实例');
  const report=inspectEnvironment();let policy=coldPolicy(report,false);
  if(policy==='block')throw Error('请从持久环境移除 '+report.filter(x=>keyNames.includes(x)).join(', ')+'，之后使用 --provide-keys 临时交接。');
  if(policy==='exit'){
    const dialog=spawnSync('/usr/bin/osascript',['-e','button returned of (display dialog "登录 shell 检查超时或未返回结果，本次无法证明宿主登录环境原无既有 Key。选择“本次继续启动”后，本次将关闭外部 API 的 Key 交接。" buttons {"退出","本次继续启动"} default button "退出" cancel button "退出")'],{encoding:'utf8'});
    policy=coldPolicy(report,dialog.status===0&&dialog.stdout.trim()==='本次继续启动');
    if(policy==='exit')return;
  }
  const started=Date.now();
  const child=spawn(app,['--remote-debugging-port=0'],{detached:true,stdio:'ignore'});
  await new Promise((ok,no)=>child.once('spawn',ok).once('error',no)); child.unref();
  const instance={pid:child.pid,stamp:startStamp(child.pid),started,generation:randomUUID(),eligible:policy==='eligible'};
  let failure;
  for(let i=0;i<60;i++){
    try{verify(instance)}catch(e){
      failure=e instanceof DesktopVerificationError?e.message:'本机监听检查失败';
      if(i<59)await new Promise(r=>setTimeout(r,200));
      continue;
    }
    prepareGeneration(null,instance);
    instance.predictionCacheGeneration=instance.generation;
    try{publish('instance.json',instance)}catch{throw Error('桌面已启动，本机监听已验证，但无法写入实例记录。可用 ⌘Q 后普通打开。')}
    return;
  }
  throw Error('桌面已启动，但启动校验超时（'+failure+'）。可用 ⌘Q 后普通打开。');
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  launch().catch(e=>{console.error(e.message);process.exitCode=1});
}

import {spawnSync} from 'node:child_process';
import {lstatSync,mkdirSync,readlinkSync,realpathSync,renameSync,symlinkSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {homedir} from 'node:os';
import {dirname,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {root,agyExecutable,isolationBinding,privateDir,publish,readPrivate,sameMinor} from '../sidecars/predictor/config.mjs';
import {agentSpec,buildIdentity,isolationValid,prepareRunner} from '../sidecars/predictor/main.mjs';
import {acpOptions,openACP,allowedTools} from '../sidecars/predictor/providers.mjs';

const name='antigravity-next-prompt';
const source=realpathSync(fileURLToPath(new URL('..',import.meta.url)));
const link=join(homedir(),'.gemini/config/plugins',name);

// 兼容已验证组合的补丁版本。跨次版本须独立验证。
const supported={app:'2.38.0',cli:'1.5.25',adapter:1};
const matches=(record,versions)=>sameMinor(record?.app,versions.app)&&sameMinor(record?.cli,versions.cli)&&record?.adapter===versions.adapter;
function optional(name){
  try{
    const data=readPrivate(name);
    if(!data||typeof data!=='object'||Array.isArray(data))throw Error('Invalid '+name);
    return data;
  }catch(e){if(e.code!=='ENOENT')throw e}
}

function rememberExecutable(name,executable){
  const target=realpathSync(executable),path=join(root,name);
  const st=lstatSync(path,{throwIfNoEntry:false});
  if(st){
    if(!st.isSymbolicLink()||st.uid!==process.getuid())throw Error('Unexpected executable record: '+name);
    if(readlinkSync(path)===target)return;
  }
  const temp=join(root,'.'+randomUUID());
  symlinkSync(target,temp);renameSync(temp,path);
}

function effectiveTools(session,runner){
  if(session.effectiveTools!==undefined)return session.effectiveTools;
  // 旧版 ACP 未在握手中公布工具时，只检查此次合成请求自己的模型元数据。
  const result=spawnSync('/usr/bin/python3',['-IB',join(source,'scripts/check-tools.py'),runner,session.sessionId],
    {encoding:'utf8',timeout:6000});
  if(result.status!==0)throw Error('Could not verify the tool list of the installation probe.');
  return JSON.parse(result.stdout);
}

async function install(){
  if(process.platform!=='darwin'||Number(process.versions.node.split('.')[0])<22)
    throw Error('Requires macOS and Node.js 22 or later.');
  const builds=buildIdentity();
  console.log('Antigravity Desktop',builds.app,'/ agy',builds.cli);
  if(!matches(supported,builds))throw Error('Unvalidated Desktop/CLI combination. Install a compatible plugin release and run ./install.sh --refresh.');
  const existing=lstatSync(link,{throwIfNoEntry:false});
  if(existing&&(!existing.isSymbolicLink()||realpathSync(link)!==source))
    throw Error('Another installation owns the plugin path.');
  privateDir();
  const config=optional('settings.json'),prior=optional('acp-validation.json');
  const refresh=process.argv[2]==='--refresh';
  const changed=config&&Object.keys(builds).some(k=>config.proof?.[k]!==builds[k]);
  if(((config&&!matches(config.proof,builds))||(prior&&!matches(prior,builds)))&&!refresh)
    throw Error('Validation versions changed. Run ./install.sh --refresh.');
  const proof={transaction:true,finalState:true,isolated:true,zeroTools:true,cleanSidebar:true,
    openai:false,gemini:false,...config?.proof,...builds};
  const model=config?.acpModel??'gemini-4-hydrogen-low';
  const runner=prepareRunner();
  privateDir(join(runner,'gemini/app'));
  const binding=isolationBinding(runner,true);
  const guards={isolated:true,zeroTools:true,cleanSidebar:true};
  const externalRefresh=refresh&&['openai','gemini'].includes(config?.primary);
  if(!externalRefresh&&(!prior||!isolationValid(prior,builds,guards))){
    if(prior&&!refresh)throw Error('ACP validation changed. Inspect the runner, then run ./install.sh --refresh.');
    console.log('Checking the signed-in CLI with one synthetic request…');
    const signal=AbortSignal.timeout(45000);
    const session=await openACP(acpOptions(runner,{agent:'next-prompt'},guards),signal,model);
    const close=()=>session.close();
    signal.addEventListener('abort',close,{once:true});
    try{
      signal.throwIfAborted();
      if(!await session.verifyAccess())throw Error('ACP access check failed. Sign in to agy and retry.');
      if(binding!==isolationBinding(runner,true))throw Error('ACP configuration changed during validation.');
      const tools=effectiveTools(session,runner);
      if(!allowedTools(tools))throw Error('Unexpected tools in the ACP session.');
      publish('acp-validation.json',{...builds,binding,policy:agentSpec,accountVerified:true,
        effectiveTools:tools});
    }finally{signal.removeEventListener('abort',close);close()}
  }
  if(!config||changed)publish('settings.json',config?{...config,proof}:{
    mode:'live',primary:'acp',acpModel:model,fallbackMode:'manual',proof});
  rememberExecutable('node',process.execPath);
  rememberExecutable('agy',agyExecutable());
  mkdirSync(dirname(link),{recursive:true,mode:0o700});
  if(!existing){
    try{symlinkSync(source,link)}catch(e){if(e.code!=='EEXIST'||realpathSync(link)!==source)throw e}
  }
  const result=spawnSync(agyExecutable(),['plugin','enable',name],{stdio:'inherit',timeout:15000});
  if(result.status!==0)throw Error('Could not enable the plugin. Fix the agy error and rerun ./install.sh.');
  console.log('Ready. Quit Antigravity normally (⌘Q), open Start Antigravity.command, and allow the predictor sidecar when prompted.');
}
install().catch(e=>{
  console.error(e.message==='auth'?'The isolated agy session could not authenticate. Check the official CLI sign-in and rerun ./install.sh.':e.message);
  process.exitCode=1;
});

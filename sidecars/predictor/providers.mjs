import {agyExecutable,openaiReasoningEfforts} from './config.mjs';
import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {join,isAbsolute} from 'node:path';
import {homedir} from 'node:os';
import {characters,history,instruction,promptBudget} from './turns.mjs';

const sentences=new Intl.Segmenter('zh',{granularity:'sentence'});
const quotes=new Map([['"','"'],["'","'"],['“','”'],['‘','’'],['「','」'],['『','』']]);
export function classifySuggestion(raw) {
  const filtered={kind:'filtered'};
  if (typeof raw!=='string') return filtered;
  let text=raw.trim();
  if (/[\u0000-\u001f\u007f\u0085\u2028\u2029]/u.test(text)) return filtered;
  text=text.replace(/^<(suggestion|prediction|reply|output)>\s*(.*?)\s*<\/\1>$/i,'$2')
    .replace(/^(?:(?:建议|回复|输出|suggestion|prediction|reply|output)\s*[:：]|\[(?:suggestion|prediction|reply|output)\]\s*[:：]?)\s*/i,'');
  const end=quotes.get(text[0]);
  if (end&&text.endsWith(end)) text=text.slice(1,-1).trim();
  if (/^NONE$/i.test(text)) return {kind:'none'};
  const meta=/^(?:none|无(?:合适的?)?建议|没有(?:合适的?|可用的?)?建议|无需(?:建议|回复|下一步)|(?:已)?完成|对话(?:已)?结束|no (?:suitable )?(?:suggestion|response)|nothing to suggest|(?:all )?done)$/i;
  const pleasantry=/^(?:(?:好(?:的)?|好吧|ok(?:ay)?|great)[，,、.!。！\s]+)?(?:非常感谢|多谢|谢谢(?:你|您)?(?:了)?|感谢(?:你|您|分享|帮助)?|看起来(?:很)?不错|感觉不错|很好|不错|太棒了|很棒|thank(?:s| you)(?: so much)?|many thanks|(?:looks|sounds) (?:really )?(?:good|great)(?: to me)?|great job|nice work|great|perfect)$/i;
  const assistant=/^(?:让我(?:来|先)?(?:帮你|为你)|我(?:来(?:给你|帮你|为你)|会(?!不会|怎么)|将(?:会)?|可以帮你)|接下来[，,\s]*(?:我会|我将)|(?:let me help you|i will|i['’]ll|i can help)\b)/i;
  const list=/^(?:\x60{3}|~~~|[-*+•·‣]\s|\d+(?:\.(?!\d)|[、)）])|[一二三四五六七八九十]+[、）]|[A-Za-z][.)]\s)/u;
  const apiError=/^(?:\[(?:api )?error\]|(?:api|http)[ _-]?error\b|error(?:$|\s*[:：]|\s+[45]\d\d\b)|http\s+[45]\d\d\b|[45]\d\d\s*[:：]|request failed\b|rate limit\b|quota exceeded\b|service unavailable\b|(?:API\s*)?(?:请求失败|接口错误|错误)\s*[:：])/i;
  const unusable=value=>{
    const phrase=value.replace(/[。.!！]+$/u,'').trim();
    return !phrase||meta.test(phrase)||pleasantry.test(phrase)||assistant.test(value)||list.test(value)||apiError.test(value);
  };
  const parts=[...sentences.segment(text)];
  if (parts.length>4||unusable(text)||parts.some(({segment})=>unusable(segment.trim()))) return filtered;
  const english=/^[\p{Script=Latin}\p{Mark}\d\p{Punctuation}\p{Separator}]+$/u.test(text)&&/\p{Script=Latin}/u.test(text);
  const tooLong=english?(text.match(/[\p{Script=Latin}\d]+(?:['’][\p{Script=Latin}]+)*/gu)?.length??0)>45:characters(text)>200;
  return tooLong?filtered:{kind:'suggestion',text};
}
export function resultText(provider,json) {
  if(provider==='openai'){
    const choice=json.choices?.[0], msg=choice?.message;
    if(choice?.finish_reason!=='stop'||msg?.refusal||msg?.tool_calls||msg?.function_call||typeof msg?.content!=='string')throw Error('protocol');
    return classifySuggestion(msg.content);
  }
  const c=json.candidates?.[0], parts=c?.content?.parts;
  if(c?.finishReason!=='STOP'||json.promptFeedback?.blockReason||!Array.isArray(parts)||
      parts.some(p=>typeof p?.text!=='string'||p.functionCall||p.executableCode||p.codeExecutionResult))throw Error('protocol');
  const reply=parts.filter(p=>!p.thought);
  if(!reply.length)throw Error('protocol');
  return classifySuggestion(reply.map(p=>p.text).join(''));
}
export function allowFallback(c,reason) {
  return c.primary==='acp' && c.eligible && c.isolated && c.valid && c.remaining>0 && c.fallbackMode==='auto' &&
    ['openai','gemini'].includes(c.fallbackProvider) && ['timeout','rate_limit','unavailable'].includes(reason);
}
export async function rest({provider,base,model,reasoningEffort,key,pairs,firstUser,signal,fetcher=fetch}) {
  if(!key||!model||!['openai','gemini'].includes(provider)||!URL.canParse(base))throw Error('config');
  const url=new URL(base);
  if(url.username||url.password||url.search||url.hash||!(url.protocol==='https:'||
     (url.protocol==='http:'&&['localhost','127.0.0.1','[::1]'].includes(url.hostname))))throw Error('config');
  if(!Array.isArray(pairs)||pairs.length>20||(firstUser!=null&&typeof firstUser!=='string'))throw Error('context');
  if(pairs.some(p=>typeof p.user!=='string'||typeof p.assistant!=='string'))throw Error('context');
  const headers={'Content-Type':'application/json'};
  let body;
  if(provider==='openai'){
    if(reasoningEffort!==undefined&&!openaiReasoningEfforts.includes(reasoningEffort))throw Error('config');
    const prefix=url.pathname.replace(/\/+$/,'');
    url.pathname=(prefix.endsWith('/v1')?prefix:prefix+'/v1')+'/chat/completions';
    headers.Authorization='Bearer '+key;
    body=text=>({
      model,messages:[{role:'system',content:instruction},{role:'user',content:text}],
      max_completion_tokens:reasoningEffort&&reasoningEffort!=='none'?1024:300,
      reasoning_effort:reasoningEffort
    });
  }else{
    if(!/^[\w.-]+$/.test(model))throw Error('config');
    url.pathname='/v1beta/models/'+model+':generateContent';
    headers['x-goog-api-key']=key;
    body=text=>({systemInstruction:{parts:[{text:instruction}]},contents:[{role:'user',parts:[{text}]}],generationConfig:{maxOutputTokens:224}});
  }
  const serialize=prompt=>JSON.stringify(body(prompt.slice(instruction.length+1)));
  const {prompt}=history().prepare(provider,pairs,undefined,text=>characters(serialize(text)),firstUser);
  if(!prompt)throw Error('context');
  const payload=serialize(prompt);
  if(characters(payload)>promptBudget)throw Error('context');
  const res=await fetcher(url,{method:'POST',headers,body:payload,redirect:'error',signal});
  if(!res.ok){
    await res.body?.cancel();
    if([401,403].includes(res.status))throw Error('auth');
    if(res.status===429)throw Error('rate_limit');
    if(res.status>=500)throw Error('unavailable');
    throw Error('protocol');
  }
  if(!res.body)throw Error('protocol');
  const reader=res.body.getReader(),chunks=[]; let size=0;
  while(true){
    const {done,value}=await reader.read(); if(done)break;
    size+=value.length; if(size>65536){await reader.cancel();throw Error('protocol')} chunks.push(value);
  }
  let json;
  try{json=JSON.parse(Buffer.concat(chunks).toString())}catch{throw Error('protocol')}
  if(!json||typeof json!=='object')throw Error('protocol');
  return resultText(provider,json);
}

export function rpc(send) {
  let seq=0, dead=false;
  const pending=new Map(), active=new Map(), retired=new Set();
  function close(reason='offline'){
    dead=true;
    for(const p of pending.values())p.reject(Error(reason));
    pending.clear();active.clear();
  }
  function call(method,params,entry) {
    if(dead)return Promise.reject(Error('offline'));
    const id=++seq;
    if(entry)entry.request=id;
    return new Promise((resolve,reject)=>{pending.set(id,{resolve,reject});send({jsonrpc:'2.0',id,method,params})});
  }
  function cancel(id){
    const entry=active.get(id);
    if(!entry||entry.cancelled)return;
    entry.cancelled=true;retired.add(id);
    send({jsonrpc:'2.0',method:'session/cancel',params:{sessionId:id}});
  }
  function cancelToolRequest(id){
    // 初始化或两轮之间出现能力请求，也使这个预测进程失去资格。
    if(!active.size){close('isolation');return}
    for(const sessionId of active.has(id)?[id]:active.keys()){
      cancel(sessionId);
      const request=active.get(sessionId).request;
      pending.get(request)?.resolve(null);
      pending.delete(request);
    }
  }
  return {call,
    async prompt(id,text,parse=value=>value){
      if(!id||retired.has(id)||active.has(id))throw Error('session');
      const entry={text:'',cancelled:false,invalid:false};active.set(id,entry);
      try {
        const result=await call('session/prompt',{sessionId:id,prompt:[{type:'text',text}]},entry);
        if(result?.stopReason!=='end_turn'||entry.cancelled||entry.invalid||!entry.text){retired.add(id);return null}
        return parse(entry.text);
      }finally{active.delete(id)}
    },
    cancel,
    line(line){
      if(dead)return;
      let v;try{v=JSON.parse(line)}catch{close('protocol');return}
      if(!v||typeof v!=='object'||Array.isArray(v)){close('protocol');return}
      if(v.method && v.id!=null){
        const response=v.method==='session/request_permission'?{result:{outcome:{outcome:'cancelled'}}}:{error:{code:-32601,message:'Unsupported'}};
        send({jsonrpc:'2.0',id:v.id,...response});
        cancelToolRequest(v.params?.sessionId);return;
      }
      if(v.method==='session/update'){
        const a=active.get(v.params?.sessionId),u=v.params?.update;
        if(u?.sessionUpdate==='tool_call'||u?.sessionUpdate==='tool_call_update'){
          cancelToolRequest(v.params?.sessionId);return;
        }
        if(!a||a.cancelled)return;
        if(u?.sessionUpdate==='agent_message_chunk'){
          const text=u.content?.type==='text'&&u.content.text;
          if(typeof text!=='string'||!text||a.text.length+text.length>1024)a.invalid=true;
          else a.text+=text;
        }
        return;
      }
      const p=pending.get(v.id);if(!p)return;pending.delete(v.id);
      if(v.error){
        const status=v.error.data?.status??v.error.data?.statusCode??v.error.code;
        p.reject(Object.assign(Error(status===429?'rate_limit':[502,503,504].includes(status)?'unavailable':[401,403,-32000].includes(status)?'auth':'protocol'),{code:v.error.code}));
      }else p.resolve(v.result);
    },
    close
  };
}

export function allowedTools(tools){
  return Array.isArray(tools)&&(tools.length===0||(tools.length===1&&tools[0]==='manage_task'));
}

export function acpOptions(root,policy,proof) {
  if(!isAbsolute(root)||!proof||!proof.isolated||!proof.zeroTools||!policy.agent)throw Error('isolation');
  return {exe:agyExecutable({includeCache:policy.includeCache}),args:['acp','--stdio','--sandbox','--disable-telemetry','--include-default-customizations=false','--agent',policy.agent,'--gemini-dir',join(root,'gemini'),'--app-data-dir','app'],
    opts:{cwd:join(root,'work'),env:{PATH:'/usr/bin:/bin',HOME:homedir(),LANG:'en_US.UTF-8'},stdio:['pipe','pipe','ignore']}};
}

async function selectModel(peer,session,model){
  const {sessionId}=session;
  const models=session.models?.availableModels??session.availableModels;
  const option=session.configOptions?.find(o=>o.category==='model'&&o.options?.some(v=>v.value===model));
  if(models?.some(m=>m.modelId===model)){
    try{await peer.call('session/set_model',{sessionId,modelId:model});return}
    catch(e){if(e.code!==-32601||!option)throw e}
  }
  if(!option)throw Error('config');
  await peer.call('session/set_config_option',{sessionId,configId:option.id,value:model});
}

export async function openACP(options,signal,model) {
  signal.throwIfAborted();
  const child=spawn(options.exe,options.args,options.opts);
  const peer=rpc(message=>child.stdin.write(JSON.stringify(message)+'\n'));
  const lines=createInterface({input:child.stdout});
  lines.on('line',line=>peer.line(line)); child.stdin.on('error',()=>peer.close());
  child.once('error',()=>peer.close()); child.once('exit',()=>peer.close());
  let closed=false;
  const close=()=>{
    if(closed)return;
    closed=true;peer.close();lines.close();child.kill('SIGKILL');
  };
  signal.addEventListener('abort',close,{once:true});
  try {
    const hello=await peer.call('initialize',{protocolVersion:1,clientCapabilities:{}});
    if(hello.protocolVersion!==1)throw Error('protocol');
    if(Object.hasOwn(hello,'effectiveTools')&&!allowedTools(hello.effectiveTools))throw Error('isolation');
    const session=await peer.call('session/new',{cwd:options.opts.cwd,mcpServers:[]});
    if(Object.hasOwn(session,'effectiveTools')&&!allowedTools(session.effectiveTools))throw Error('isolation');
    if(typeof session.sessionId!=='string'||!session.sessionId)throw Error('protocol');
    if(model!=null)await selectModel(peer,session,model);
    return {close,sessionId:session.sessionId,effectiveTools:session.effectiveTools??hello.effectiveTools,
      verifyAccess:()=>peer.prompt(session.sessionId,'Reply with OK.',text=>!!text.trim()),
      async predict(prompt,requestSignal,onOutput){
        const cancel=()=>{peer.cancel(session.sessionId);close()};
        try {
          requestSignal.throwIfAborted();
          if(typeof prompt!=='string'||!prompt.startsWith(instruction+'\n')||characters(prompt)>promptBudget)throw Error('context');
          requestSignal.addEventListener('abort',cancel,{once:true});
          const raw=await peer.prompt(session.sessionId,prompt);
          requestSignal.throwIfAborted();
          if(raw===null)throw Error('protocol');
          onOutput?.(raw);
          return classifySuggestion(raw);
        }catch(e){close();requestSignal.throwIfAborted();throw e}
        finally{requestSignal.removeEventListener('abort',cancel)}
      }};
  }catch(e){close();throw e}finally{signal.removeEventListener('abort',close)}
}

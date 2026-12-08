import {fstatSync,openSync,readFileSync,closeSync,constants} from 'node:fs';
import {homedir} from 'node:os';
import {randomUUID} from 'node:crypto';
import {command,app,startStamp} from './config.mjs';
import {composer} from './composer.mjs';
import {generations} from './turns.mjs';

export class DesktopVerificationError extends Error {}
export function validTarget(t,hub){
  const u=URL.parse(t.url);
  return t.type==='page' && !!u && u.protocol==='https:' && !u.username && !u.password &&
    ['127.0.0.1','localhost'].includes(u.hostname)&&Number(u.port)===hub;
}
function listeners(port){
  const lines=command('/usr/sbin/lsof',['-nP','-a','-iTCP:'+port,'-sTCP:LISTEN','-Fpn']).split('\n');
  let pid;return lines.flatMap(line=>{
    if(line.startsWith('p'))pid=Number(line.slice(1));
    if(!line.startsWith('n'))return [];
    const end=line.lastIndexOf(':');return [{pid,address:line.slice(1,end),port:Number(line.slice(end+1))}];
  });
}
export function verify(i){
  let matches;
  try{
    matches=Number.isSafeInteger(i.pid)&&i.pid>0&&startStamp(i.pid)===i.stamp&&
      command('/bin/ps',['-p',String(i.pid),'-o','comm='])===app&&
      Number(command('/bin/ps',['-p',String(i.pid),'-o','uid=']))===process.getuid();
  }catch{throw new DesktopVerificationError('无法检查桌面进程身份或启动时间')}
  if(!matches)throw new DesktopVerificationError('桌面进程身份或启动时间不匹配');
  let fd,port;
  try{
    fd=openSync(homedir()+'/Library/Application Support/Antigravity/DevToolsActivePort',constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
    const st=fstatSync(fd);
    if(!st.isFile()||st.size>1024)throw new DesktopVerificationError('端口文件不是常规文件或过大');
    if(st.uid!==process.getuid()||(st.mode&0o7777)!==0o600)throw new DesktopVerificationError('端口文件权限或属主不符');
    // 桌面可能原地覆写端口文件，创建时间会保留上次的值。
    if(!(st.mtimeMs>=i.started))throw new DesktopVerificationError('端口文件未在本次启动后更新');
    port=Number(readFileSync(fd,'utf8').split('\n')[0]);
  }catch(e){
    if(e instanceof DesktopVerificationError)throw e;
    if(e.code==='ENOENT')throw new DesktopVerificationError('端口文件不存在');
    if(e.code==='EACCES'||e.code==='EPERM')throw new DesktopVerificationError('端口文件权限或属主不符');
    if(e.code==='ELOOP')throw new DesktopVerificationError('端口文件是符号链接');
    throw new DesktopVerificationError('无法读取端口文件');
  }finally{if(fd!==undefined)closeSync(fd)}
  if(!Number.isInteger(port)||port<1||port>65535)throw new DesktopVerificationError('端口文件中的端口无效');
  let owners;
  try{owners=listeners(port)}catch{throw new DesktopVerificationError('未查到端口监听进程')}
  if(!owners.length||owners.some(l=>l.pid!==i.pid||l.port!==port||l.address!=='127.0.0.1'))
    throw new DesktopVerificationError('监听地址或进程 PID 不匹配');
  return port;
}
export async function targets(i){
  const port=verify(i);
  const res=await fetch('http://127.0.0.1:'+port+'/json/list',{redirect:'error',signal:AbortSignal.timeout(1000)});
  const result=[];
  for(const t of await res.json()){
    const hub=Number(URL.parse(t.url)?.port);
    if(!validTarget(t,hub)||!/^[\da-f]{32}$/i.test(t.id))continue;
    const owners=listeners(hub),pid=owners[0]?.pid;
    if(!pid||owners.some(x=>x.pid!==pid||!['127.0.0.1','[::1]'].includes(x.address)))continue;
    if(command('/bin/ps',['-p',String(pid),'-o','comm='])!=='/Applications/Antigravity.app/Contents/Resources/bin/language_server'||
       Number(command('/bin/ps',['-p',String(pid),'-o','ppid=']))!==i.pid)continue;
    result.push({id:t.id,origin:new URL(t.url).origin,ws:'ws://127.0.0.1:'+port+'/devtools/page/'+t.id,ls:pid+'/'+startStamp(pid)});
  }
  return result;
}

// 现场结构采样与预测共用选择器。结构采样不访问任何正文属性。
export function pageDOM() {
  const visible=e=>!!e?.checkVisibility({visibilityProperty:true})&&e.getClientRects().length>0;
  const one=(root,selector)=>{const xs=[...root.querySelectorAll(selector)].filter(visible);return xs.length===1?xs[0]:null};
  const excluded='button,[role="button"],[role="toolbar"],details,style,script,svg,.sr-only,[hidden],[aria-hidden="true"],[data-testid*="thought"],[data-testid*="thinking"],[data-testid*="tool-call"],[data-testid="turn-cards-container"],[data-testid="user-message-actions"],[data-testid="worked-for-collapsible"],[data-testid="step-plan-chip"],.relative:has(> [data-testid="worked-for-collapsible"],> div > [data-testid="worked-for-collapsible"])';
  const userExcluded=excluded+',img,picture,video,audio,[contenteditable],[data-attachment-id],[data-testid*="attachment"],[data-testid="chat-mention-chip"],[data-testid="user-message-media-scroll"],[data-testid="user-message"] > h5';
  // 安装包前端将命令放在 bdi 内的 IconPill，技能使用单独的 test id。
  const mention='bdi.context-scope-mention[data-quotable-inline="true"]';
  const commandPill=mention+' > span.inline-pill[data-uri^="slashCommand:"]';
  const skillPill=mention+' > span.inline-pill[data-testid="skill-scope-item-pill"]';
  const commandPills=commandPill+','+skillPill;
  const userSelector='[data-testid="user-message"],[data-testid="user-message-content"]:not([data-testid="user-message"] *)',replySelector='[data-testid="agent-response"]';
  function popup(e){
    if(!e.checkVisibility({visibilityProperty:true,opacityProperty:true}))return false;
    const {width,height}=e.getBoundingClientRect(),css=getComputedStyle(e);
    return width>0&&height>0&&css.visibility!=='hidden'&&css.display!=='none'&&css.opacity!=='0';
  }
  function blocked(ed,box){
    const selection=document.getSelection();
    const open=e=>e&&popup(e)&&(e.getAttribute('role')!=='listbox'||e.childElementCount>0);
    const expanded=[ed,...box.querySelectorAll('[aria-haspopup][aria-expanded="true"]')];
    return [...document.querySelectorAll('[role="menu"],[role="listbox"],[role="dialog"],dialog[open],[popover]:popover-open')].some(open)||
      expanded.some(control=>control.getAttribute('aria-expanded')==='true'&&
        (control.getAttribute('aria-controls')||control.getAttribute('aria-owns')||'').split(/\s+/).some(id=>id&&open(document.getElementById(id))))||
      [...box.querySelectorAll('[data-chat-mention-drop-target] [data-mention-id]')].some(popup)||
      !!box.querySelector('[data-attachment-id],[data-testid*="attachment-chip"]')||
      !!(selection&&!selection.isCollapsed)||!!ed.querySelector('[contenteditable="false"]');
  }
  function slashText(node){
    const uri=node.getAttribute('data-uri');
    const name=uri?.startsWith('slashCommand:')?uri.slice('slashCommand:'.length).replace(/^\//,''):
      [...node.querySelectorAll('span.leading-tight')].map(label=>label.textContent).join('');
    return name&&!/\s/.test(name)?'/'+name:'';
  }
  function content(root,skip=excluded,restoreCommands=false){
    if(!root||root.closest(skip)||!visible(root))return '';
    if(!root.querySelector(skip)&&(!restoreCommands||!root.querySelector(commandPills)))return root.innerText;
    let text='';
    for(const n of root.childNodes){
      if(n.nodeType===3){text+=n.data;continue}
      if(n.nodeType!==1||!visible(n))continue;
      if(restoreCommands&&n.matches(commandPills)){text+=slashText(n);continue}
      if(n.matches(skip))continue;
      if(n.tagName==='BR'){text+='\n';continue}
      const value=content(n,skip,restoreCommands);
      if(!value)continue;
      const block=!getComputedStyle(n).display.startsWith('inline');
      if(block&&text&&!text.endsWith('\n'))text+='\n';
      text+=value+(block?'\n':'');
    }
    return restoreCommands?text:text.trimEnd();
  }
  const messages=userSelector+','+replySelector;
  function rows(view){
    const pairs=[];let row;
    for(const n of view.querySelectorAll(messages)){
      if(!visible(n))continue;
      if(n.matches(userSelector)){
        const pure=one(n,'[data-testid="user-message-content"]')||n;
        row={message:n,user:pure};pairs.push(row);continue;
      }
      if(!row)continue;
      // 同一用户下多个回复容器时无法证明终态归属。
      if(row.reply){row.body=null;continue}
      row.reply=n;
      let group=n.parentElement;
      while(group&&group!==view&&!group.contains(row.message))group=group.parentElement;
      if(!group||group===view||group.querySelectorAll(messages).length!==2)continue;
      const planner=one(n,'[data-testid="planner-response-text"]');
      const markdown=[...n.querySelectorAll('[data-markdown-root]')].filter(e=>visible(e)&&
        !e.closest(excluded)&&!e.parentElement?.closest('[data-markdown-root]'));
      row.parts=planner?[planner]:markdown.length?markdown:[n];
      row.body=row.parts.at(-1);
      row.steps=[...n.querySelectorAll('[data-step-index]')].map(el=>el.dataset.stepIndex);
      if(!row.steps.length){
        row.steps=[...group.querySelectorAll('[data-step-index]')].map(el=>el.dataset.stepIndex);
      }
    }
    return pairs;
  }
  function phase(box,hasDraft){
    const busy=[...box.querySelectorAll('[data-testid="input-cancel-button"],button[data-testid="stop-button"],button[aria-label="Stop"],button[aria-label="Stop generating"]')].some(visible);
    const idle=!busy&&!!one(box,'[data-testid="voice-start-button"]');
    return {busy,idle,draft:!busy&&!idle&&hasDraft&&!!one(box,'button[data-testid="send-button"]')};
  }
  const replyText=row=>row?.body?row.parts.map(node=>content(node)).filter(Boolean).join('\n'):'';
  return {visible,one,blocked,content,userText:node=>content(node,userExcluded,!!node?.querySelector(commandPills)).trim(),rows,replyText,phase,excluded};
}

// 在顶层文档独立的脚本环境中运行；键盘处理全同步。
export function installPage(makeComposer,makeIds,origin,options,makeDOM,visibility,route=()=>{}) {
  if(window!==top||location.origin!==origin)return;
  const {visible,one,blocked,userText,rows,replyText,phase}=makeDOM();
  const ids=makeIds(), epoch=crypto.randomUUID(), listeners=new AbortController();
  const leaseMs=15000;
  let originalHint, hintOpacity, editor, controller, overlay, owner, lastReply, lastId, lastMessage, lastUserText, hadReply, userStarted, generation=0, started=0, timer, due=0, requested=0, seenBusy=false, disconnected=false;
  const editorSelector='[data-testid="agent-input-box"] [contenteditable="true"][data-lexical-editor="true"]';
  function read(){
    const view=one(document,'[data-testid="conversation-view"][data-cascade-id]');
    const ed=view&&one(view,editorSelector);
    const id=view?.dataset.cascadeId;
    if(!id||(options.only&&options.only!==id))return {};
    if(!ed||ed.getAttribute('role')!=='combobox')return {id};
    const box=ed.closest('[data-testid="agent-input-box"]');
    const turns=rows(view),row=turns.at(-1);
    const {reply,body,user,steps=[]}=row||{};
    const text=replyText(row);
    // 实时核对文字与节点对象，不依赖导航按钮或闲置提示。
    const key=ids(id,reply,body,steps,text);
    const focus=document.hasFocus()&&!document.hidden&&document.activeElement===ed;
    const placeholder=box.querySelector('p[data-lexical-placeholder]');
    return {view,ed,box,id,reply,body,key,focus,placeholder,blocked:blocked(ed,box),...phase(box,!!ed.textContent),text,user,turns};
  }
  let visibleId, overlayLayout;
  function fitOverlay(){
    if(!overlayLayout||!overlay?.isConnected)return;
    const {parent,baseHeight,originalMinHeight,bottomPadding}=overlayLayout;
    const {top,height}=overlay.getBoundingClientRect();
    const needed=Math.ceil(top-parent.getBoundingClientRect().top+height+bottomPadding);
    const minHeight=needed>baseHeight?needed+'px':originalMinHeight;
    if(parent.style.minHeight!==minHeight)parent.style.minHeight=minHeight;
  }
  const overlayObserver=typeof ResizeObserver==='function'?new ResizeObserver(fitOverlay):null;
  function hide(){
    overlayObserver?.disconnect();
    overlay?.remove();overlay=null;
    if(overlayLayout){
      const {parent,originalMinHeight}=overlayLayout;
      parent.style.minHeight=originalMinHeight;overlayLayout=null;
    }
    if(originalHint){originalHint.style.opacity=hintOpacity;originalHint=null}
    if(visibleId){visibility('hidden',visibleId);visibleId=null}
  }
  function paint(text){
    if(!text||document.hidden){hide();return false}
    const s=read();if(!s.idle||!s.placeholder||!visible(s.placeholder)){hide();return false}
    if(overlay?.textContent===text&&overlay.isConnected&&originalHint===s.placeholder&&
       overlay.parentElement===s.placeholder.parentElement&&visible(overlay)&&overlay.checkVisibility({opacityProperty:true})){
      fitOverlay();return true;
    }
    hide();
    if(!s.placeholder.checkVisibility({opacityProperty:true,visibilityProperty:true}))return false;
    overlay=document.createElement('span');overlay.ariaHidden='true';
    const css=getComputedStyle(s.placeholder);
    // 占位符可能用自身透明度，也可能用前景色的 alpha 变淡。
    const alphaMatch=css.color.match(/(?:^rgba\([^)]*,|\/)\s*([\d.]+)(%)?\s*\)$/);
    const alpha=alphaMatch?Number(alphaMatch[1])/(alphaMatch[2]?100:1):1;
    const opacity=Number(css.opacity)*alpha>=0.7?'0.45':css.opacity;
    const lineHeight=parseFloat(css.lineHeight)||24;
    const inset=css.insetInlineStart==='auto'?'0px':css.insetInlineStart;
    Object.assign(overlay.style,{position:'absolute',insetInlineStart:inset,insetInlineEnd:inset,top:css.top,
      padding:css.padding,font:css.font,color:css.color,opacity,backgroundColor:getComputedStyle(s.box).backgroundColor,
      direction:css.direction,pointerEvents:'none',whiteSpace:'pre-wrap',overflowWrap:'anywhere',wordBreak:'break-word',
      overflow:'hidden',display:'-webkit-box',webkitBoxOrient:'vertical',webkitLineClamp:'3',
      boxSizing:'border-box',lineHeight:lineHeight+'px',maxHeight:3*lineHeight+'px'});
    const parent=s.placeholder.parentElement;
    // 撑开编辑器外层，让下方工具栏随正常布局下移。
    if(parent&&parent===s.ed.parentElement){
      overlayLayout={parent,baseHeight:parent.getBoundingClientRect().height,
        originalMinHeight:parent.style.minHeight,bottomPadding:parseFloat(getComputedStyle(s.ed).paddingBottom)||0};
    }
    overlay.textContent=text;s.placeholder.after(overlay);
    originalHint=s.placeholder;hintOpacity=originalHint.style.opacity;originalHint.style.opacity='0';
    if(!visible(overlay)||!overlay.checkVisibility({opacityProperty:true})){hide();return false}
    fitOverlay();
    overlayObserver?.observe(overlay);
    visibleId=s.id;visibility('shown',s.id);return true;
  }
  function turnSource(s){
    if(!s.key||!s.user)return null;
    const {message,body,steps}=s.turns.at(-1);
    // 调试连接重挂会替换脚本环境。同一页面节点保留轮次标记，相同文字的新节点另领标记。
    message.dataset.nextPromptTurn ??= crypto.randomUUID();
    body.dataset.nextPromptTurn ??= crypto.randomUUID();
    return JSON.stringify([s.id,message.dataset.nextPromptTurn,body.dataset.nextPromptTurn,steps]);
  }
  function reset(s){
    controller?.drop();editor=s.ed;owner=s.key;requested++;
    controller=makeComposer({read:()=>{
      const v=read();return {owner:v.ed===editor?v.key:null,focused:v.focus&&Date.now()<due,
        blocked:v.blocked,draft:v.ed?.textContent||''};
    },render:paint,frame:requestAnimationFrame.bind(window),insert:text=>document.execCommand('insertText',false,text),ignore(){
      const v=read(),source=v.ed===s.ed&&v.key===s.key&&turnSource(v);
      if(source)v.body.dataset.nextPromptIgnored=source;
    }});
  }
  let activeId=null;
  function activeChat(id){
    if(id!==activeId){activeId=id;route(id)}
  }
  function sync(){
    if(disconnected)return;
    const s=read();
    const message=s.turns?.at(-1)?.message;
    activeChat(document.hasFocus()&&!document.hidden?s.id??null:null);
    const input=s.user?userText(s.user):'';
    const newUser=message!==lastMessage||s.id!==lastId||input!==lastUserText;
    if(!controller||s.ed!==editor||owner!==s.key||newUser)reset(s);
    if(newUser){lastMessage=message;lastUserText=input;userStarted=Date.now();hadReply=false}
    if(newUser||s.reply!==lastReply){
      seenBusy=false;generation++;
      started=hadReply?Date.now():userStarted;
      if(s.reply)hadReply=true;
      lastReply=s.reply;lastId=s.id;
    }
    if(s.busy && s.reply)seenBusy=true;
    if(s.busy && controller.hasSuggestion())controller.drop();
    controller?.refresh();
    return s;
  }
  const on=(name,fn)=>document.addEventListener(name,e=>{
    if(e.target===editor||editor?.contains(e.target))fn(e);
  },{capture:true,signal:listeners.signal});
  on('compositionstart',()=>controller.start());on('compositionend',()=>controller.end());
  on('input',e=>controller.input(e.inputType));
  on('focus',sync);
  document.addEventListener('visibilitychange',sync,{signal:listeners.signal});
  window.addEventListener('blur',()=>activeChat(null),{signal:listeners.signal});
  window.addEventListener('focus',sync,{signal:listeners.signal});
  window.addEventListener('resize',fitOverlay,{signal:listeners.signal});
  on('keydown',e=>{if((e.key!=='Tab'||(read().idle&&originalHint===read().placeholder&&visible(originalHint)&&overlay?.isConnected&&visible(overlay)&&overlay.checkVisibility({opacityProperty:true,visibilityProperty:true})))&&controller.key(e)){e.preventDefault();e.stopImmediatePropagation()}});
  const observer=new MutationObserver(sync);
  observer.observe(document.documentElement,{subtree:true,childList:true,characterData:true,attributes:true});
  function close(){disconnected=true;activeChat(null);controller?.drop();observer.disconnect();listeners.abort();clearInterval(timer);hide()}
  timer=setInterval(()=>{if(Date.now()>due)close();else sync()},250);
  due=Date.now()+leaseMs;
  sync();
  return {close,poll(includeIncomplete=false){
    if(disconnected||Date.now()>due){close();throw Error('页面监听已过期')}
    due=Date.now()+leaseMs;const s=sync();
    const active=!!s.id&&s.id===activeId;
    const source=turnSource(s),ignored=!!source&&s.body.dataset.nextPromptIgnored===source;
    const incomplete=includeIncomplete&&s.user?{id:s.id,active,user:lastUserText,phase:'unknown',generation:s.reply?epoch+'/'+generation:null,source,ignored}:null;
    if(!s.ed||!s.key||!s.user||!s.text||ignored||!controller.available())return incomplete;
    const token=epoch+'/'+requested;
    const pairs=[],lineage=[];
    let firstUser;
    for(const row of s.turns){
      const {user:bubble,reply,body,steps=[]}=row;
      const user=userText(bubble),assistant=replyText(row);
      const key=ids(s.id,reply,body,steps,assistant);
      if(!user||!key){pairs.length=0;lineage.length=0;firstUser=undefined;continue}
      firstUser ??= user;
      const pairKey=ids(s.id,bubble,body,steps,user+'\0'+assistant);
      lineage.push(epoch+'/'+pairKey);
      pairs.push({key,user,assistant});
      if(pairs.length>20)pairs.shift();
    }
    if(!pairs.length||pairs.at(-1).key!==s.key)return incomplete;
    const stepAt=i=>{const value=s.turns.at(i)?.steps?.at(-1);return /^\d+$/.test(value)?Number(value):null};
    return {id:s.id,active,key:token,epoch,step:stepAt(-1),previousStep:stepAt(-2),generation:epoch+'/'+generation,started,source,firstUser,pairs,lineage,user:pairs.at(-1).user,assistant:s.text,phase:s.busy?'busy':s.idle?'final':s.draft?'draft':'unknown',seenBusy};
  },offer(token,text,until){
    const s=sync();
    if((!s?.idle&&!s?.draft)||epoch+'/'+requested!==token||Date.now()>=until)return false;
    const source=turnSource(s);
    return !!source&&s.body.dataset.nextPromptIgnored!==source&&controller.offer(controller.lease(),text);
  }};
}

export async function attach(target,only,visibility,route){
  const ws=new WebSocket(target.ws), pending=new Map();let serial=0,context;
  function close(){for(const p of pending.values())p.reject(Error('offline'));pending.clear();ws.close()}
  ws.onclose=()=>{for(const p of pending.values())p.reject(Error('offline'));pending.clear()};
  await new Promise((ok,no)=>{const t=setTimeout(()=>{close();no(Error('timeout'))},1200);
    ws.onopen=()=>{clearTimeout(t);ok()};ws.onerror=()=>{clearTimeout(t);no(Error('offline'))}});
  ws.onmessage=e=>{const v=JSON.parse(e.data);
    if(v.method==='Runtime.bindingCalled'&&v.params.executionContextId===context&&v.params.name==='nextPromptVisibility'){
      const [stage,id]=JSON.parse(v.params.payload);
      if(stage==='active_chat'&&(id===null||typeof id==='string'))route?.(id);
      if((stage==='shown'||stage==='hidden')&&typeof id==='string')visibility(stage,id);
      return;
    }
    const p=pending.get(v.id);if(!p)return;
    pending.delete(v.id);if(v.error)p.reject(Error('cdp'));else p.resolve(v.result)};
  async function call(method,params){
    const id=++serial;let timer;
    try{return await new Promise((resolve,reject)=>{pending.set(id,{resolve,reject});timer=setTimeout(()=>reject(Error('timeout')),900);ws.send(JSON.stringify({id,method,params}))})}
    finally{clearTimeout(timer);pending.delete(id)}
  }
  try{
    const {frameTree}=await call('Page.getFrameTree',{});
    if(new URL(frameTree.frame.url).origin!==target.origin)throw Error('origin');
    const world=await call('Page.createIsolatedWorld',{frameId:frameTree.frame.id,worldName:randomUUID()});
    context=world.executionContextId;
    await call('Runtime.addBinding',{name:'nextPromptVisibility',executionContextId:context});
    const evaluate=async expression=>{
      const out=await call('Runtime.evaluate',{contextId:world.executionContextId,expression,returnByValue:true});
      if(out.exceptionDetails)throw Error('page');return out.result.value;
    };
    await evaluate('void(globalThis.nextPrompt=('+installPage+')('+composer+','+generations+','+JSON.stringify(target.origin)+','+JSON.stringify({only})+','+pageDOM+',(stage,id)=>nextPromptVisibility(JSON.stringify([stage,id])),id=>nextPromptVisibility(JSON.stringify(["active_chat",id]))))');
    return {poll:()=>evaluate('nextPrompt.poll(true)'),offer:(k,text,end)=>evaluate('nextPrompt.offer('+[k,text,end].map(x=>JSON.stringify(x)).join(',')+')'),close:async()=>{try{await evaluate('nextPrompt.close()')}finally{close()}}};
  }catch(e){close();throw e}
}

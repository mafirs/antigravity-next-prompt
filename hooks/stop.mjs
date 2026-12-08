#!/usr/bin/env node
import { connect } from 'node:net';
import {userDigest} from '../sidecars/predictor/turns.mjs';
import {root as dir,recordStatus} from '../sidecars/predictor/config.mjs';
import { lstatSync } from 'node:fs';
let id, socket, finished = false;
function finish(reason) {
  if (finished) return;
  finished = true;
  clearTimeout(timer);
  if(reason){
    try{recordStatus('hook_dropped',{id,reason})}
    catch{process.stderr.write('预测 Stop 通知未送达，诊断文件不可用\n')}
  }
  socket?.destroy();
  process.stdin.destroy();
  process.stdout.write('{"decision":""}\n');
}
const timer = setTimeout(()=>finish('timeout'), Math.max(1, 500 - process.uptime() * 1000));
let chunks = [], size = 0;
process.stdin.on('error', ()=>finish('invalid')).on('data', chunk => {
  size += chunk.length;
  if (size > 65536) return finish('invalid');
  chunks.push(chunk);
}).on('end', () => {
  if (finished) return;
  try {
    let v;
    try{v=JSON.parse(Buffer.concat(chunks).toString())}catch{return finish('invalid')}
    if(!v||typeof v!=='object')return finish('invalid');
    id=typeof v.conversationId==='string'?v.conversationId:'';
    const ready=v.hookEventName==='Stop'&&v.fullyIdle===true&&v.terminationReason==='NO_TOOL_CALL'&&!v.error;
    const message=ready&&id.trim()&&typeof v.lastUserInput==='string'
      ? {v:1,id,user:userDigest(v.lastUserInput),time:Date.now()}
      : {v:1,id,drop:ready?'invalid':'not_idle'};
    const path = dir + '/stop.sock';
    const d=lstatSync(dir), s=lstatSync(path);
    if (!d.isDirectory() || !s.isSocket() || [d,s].some(x=>x.uid!==process.getuid() || (x.mode & 0o077))) return finish('socket');
    socket = connect(path);
    socket.once('error',()=>finish('socket')).once('connect',()=>socket.end(JSON.stringify(message)+'\n',err=>finish(err?'socket':undefined)));
  } catch { finish('socket') }
});

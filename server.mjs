import {createServer} from 'node:http';
import {randomBytes,timingSafeEqual} from 'node:crypto';
import {readFileSync} from 'node:fs';

const key=process.env.ASSIST_SERVICE_KEY;
if(!/^[\w-]{43,128}$/.test(key||'')) throw Error('Set ASSIST_SERVICE_KEY');
const origin=new URL(process.env.ASSIST_ORIGIN);
const parent=new URL(process.env.SOPHIDESK_ORIGIN);
for(const url of [origin,parent]) if(url.protocol!=='https:'||url.href!==url.origin+'/') throw Error('Use HTTPS origins');
const sessions=new Map();
const token=()=>randomBytes(32).toString('base64url');
const equal=(a,b)=>typeof a==='string'&&a.length===b.length&&Buffer.byteLength(a)===b.length&&timingSafeEqual(Buffer.from(a),Buffer.from(b));
const json=(res,status,data)=>{res.writeHead(status,{'Content-Type':'application/json'});res.end(JSON.stringify(data));};
const html=readFileSync(new URL('./viewer.html',import.meta.url));
const script=readFileSync(new URL('./viewer.js',import.meta.url));
async function body(req,limit=2048){
  let length=0;
  const chunks=[];
  for await(const part of req){
    length+=part.length;
    if(length>limit) throw Error('Oversized request');
    chunks.push(part);
  }
  return Buffer.concat(chunks);
}
function current(s){
  const now=Date.now();
  return now<s.expires&&now-s.hostSeen<12000&&(!s.client||now-s.clientSeen<12000);
}
setInterval(()=>{for(const [id,s] of sessions)if(!current(s))sessions.delete(id);},5000).unref();
function input(event){
  if(event?.kind==='click'&&[event.x,event.y].every(x=>Number.isFinite(x)&&x>=0&&x<=1)&&[0,2].includes(event.button))
    return {kind:'click',x:event.x,y:event.y,button:event.button};
  if(event?.kind==='key'&&typeof event.code==='string'&&/^(Key[A-Z]|Digit[0-9]|Arrow(Left|Right|Up|Down)|Enter|Escape|Backspace|Tab|Space|Delete|Home|End|PageUp|PageDown)$/.test(event.code))
    return {kind:'key',code:event.code,shift:event.shift===true};
}
function displays(header){
  if(typeof header!=='string'||header.length>2048)return '[]';
  try{
    const list=JSON.parse(header);
    if(!Array.isArray(list)||list.length>16)return '[]';
    if(!list.every(r=>Array.isArray(r)&&r.length===4&&r.every(v=>Number.isFinite(v)&&v>=0&&v<=1)&&
      r[2]>0&&r[3]>0&&r[0]+r[2]<=1.000001&&r[1]+r[3]<=1.000001))return '[]';
    return JSON.stringify(list);
  }catch{return '[]';}
}
const server=createServer(async(req,res)=>{
  res.setHeader('Cache-Control','no-store');
  res.setHeader('Referrer-Policy','no-referrer');
  res.setHeader('X-Content-Type-Options','nosniff');
  res.setHeader('Content-Security-Policy',`default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; img-src blob:; connect-src 'self'; frame-ancestors ${parent.origin}; base-uri 'none'; form-action 'none'`);
  const authorization=req.headers.authorization;
  const auth=authorization?.startsWith('Bearer ')?authorization.slice(7):undefined;
  try{
    if(req.method==='GET'&&req.url==='/'){res.setHeader('Content-Type','text/html; charset=utf-8');return res.end(html);}
    if(req.method==='GET'&&req.url==='/viewer.js'){res.setHeader('Content-Type','text/javascript');return res.end(script);}
    if(req.method==='GET'&&req.url==='/settings')return json(res,200,{origin:origin.origin,parent:parent.origin});
    if(req.method==='POST'&&req.url==='/sessions'){
      if(!equal(auth,key))return json(res,401,{error:'Unauthorized'});
      if(sessions.size>=64)return json(res,503,{error:'Session capacity reached'});
      const {name}=JSON.parse(await body(req));
      if(typeof name!=='string'||!name.trim()||name.length>160)return json(res,400,{error:'Invalid agent name'});
      const room=token(),host=token(),guest=token();
      sessions.set(room,{name,host,guest,hostSeen:Date.now()+60000,expires:Date.now()+600000,events:[],seq:0});
      return json(res,201,{room,host,guest});
    }
    const route=/^\/sessions\/([\w-]{43})\/(status|join|frame|input|display|end)$/.exec(req.url);
    const s=route&&sessions.get(route[1]);
    if(!s||!current(s))return json(res,410,{error:'Session ended or expired'});
    const [,id,action]=route;
    const host=equal(auth,s.host),guest=!s.client&&equal(auth,s.guest),client=s.client&&equal(auth,s.client);
    if(req.method==='POST'&&action==='join'&&guest){
      const {control}=JSON.parse(await body(req));
      if(s.client||!current(s))return json(res,409,{error:'Invitation already used'});
      if(Date.now()-s.hostSeen>8000||s.hostSeen>Date.now())return json(res,409,{error:'Agent viewer unavailable'});
      s.control=control===true;
      s.client=token();
      s.clientSeen=Date.now();
      s.expires=Date.now()+3600000;
      return json(res,200,{token:s.client,capturePerDisplay:true});
    }
    if(req.method==='GET'&&action==='status'){
      if(host){s.hostSeen=Date.now();return json(res,200,{connected:!!s.client,control:!!s.control,seq:s.seq});}
      if(guest)return json(res,200,{name:s.name});
    }
    if(req.method==='POST'&&action==='end'&&(host||client)){sessions.delete(id);return json(res,200,{});}
    if(req.method==='POST'&&action==='frame'&&client){
      const frame=await body(req,768000);
      if(!current(s)||sessions.get(id)!==s)return json(res,410,{error:'Session ended'});
      if(frame[0]!==255||frame[1]!==216)return json(res,400,{error:'Expected JPEG'});
      const layout=displays(req.headers['x-assist-displays']);
      const count=JSON.parse(layout).length;
      const index=req.headers['x-assist-display'];
      const captured=typeof index==='string'&&/^\d{1,2}$/.test(index)&&Number(index)<count?Number(index):null;
      if(s.displays!==layout||s.captured!==captured)s.events.length=0;
      s.displays=layout;
      s.captured=captured;
      if((s.selected??0)>=count)s.selected=0;
      s.frame=frame;s.seq++;s.clientSeen=Date.now();
      const events=s.events.splice(0);
      return json(res,200,captured===null?{events}:{events,display:s.selected??0});
    }
    if(req.method==='GET'&&action==='frame'&&host&&s.frame){
      res.setHeader('Content-Type','image/jpeg');
      res.setHeader('X-Assist-Displays',s.displays||'[]');
      if(s.captured!==null)res.setHeader('X-Assist-Display',String(s.captured));
      return res.end(s.frame);
    }
    if(req.method==='POST'&&action==='display'&&host&&s.captured!=null){
      const {display}=JSON.parse(await body(req));
      if(!current(s)||sessions.get(id)!==s)return json(res,410,{error:'Session ended'});
      if(!Number.isInteger(display)||display<0||display>=JSON.parse(s.displays).length)
        return json(res,400,{error:'Invalid display'});
      s.selected=display;s.events.length=0;
      return json(res,200,{});
    }
    if(req.method==='POST'&&action==='input'&&host&&s.client&&s.control&&s.frame){
      const raw=JSON.parse(await body(req));
      const event=input(raw);
      if(!current(s)||sessions.get(id)!==s)return json(res,410,{error:'Session ended'});
      if(s.captured!=null&&(s.captured!==(s.selected??0)||raw?.display!==s.captured))return json(res,409,{error:'Screen is switching'});
      if(!event||s.events.length>=16)return json(res,400,{error:'Input rejected'});
      s.events.push(event);
      return json(res,200,{});
    }
    json(res,403,{error:'Action unavailable'});
  }catch{if(!res.headersSent)json(res,400,{error:'Invalid request'});}
});
server.requestTimeout=5000;
server.listen(Number(process.env.PORT||8080),process.env.BIND_ADDRESS||'127.0.0.1');

const statusLine=document.querySelector('#status');
const launch=document.querySelector('#launch');
const end=document.querySelector('#end');
const screen=document.querySelector('#screen');
let settings,path,headers,live=false,control=false,frameUrl,seq=0,closed=false;

function notify(value){if(settings&&window.parent!==window)window.parent.postMessage(value,settings.parent);}
function stop(message){
  closed=true;live=false;control=false;end.hidden=true;screen.hidden=true;screen.removeAttribute('src');
  if(frameUrl)URL.revokeObjectURL(frameUrl);
  notify('assist-ended');statusLine.textContent=message;
}
async function call(action,options={}){
  const response=await fetch(path+action,{...options,headers:{...headers,...options.headers}});
  if(!response.ok)throw Error('Session unavailable');
  return response;
}
async function poll(){
  if(closed)return;
  try{
    const state=await (await call('status')).json();
    if(closed)return;
    if(!live){live=true;notify('assist-ready');}
    control=state.control;
    end.hidden=false;
    statusLine.textContent=state.connected?(control?'Mouse and keyboard access approved. Click the shared screen to focus it.':'Customer is sharing their screen.'):'Waiting for the customer to open SophiAssist and approve access.';
    if(state.seq!==seq){
      const image=await (await call('frame')).blob();
      if(closed)return;
      if(frameUrl)URL.revokeObjectURL(frameUrl);
      frameUrl=URL.createObjectURL(image);
      screen.src=frameUrl;screen.hidden=false;seq=state.seq;
    }
    setTimeout(poll,250);
  }catch{stop('Session ended or connection lost.');}
}
function send(event){
  if(!control||closed)return;
  call('input',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(event)}).catch(()=>{});
}
function click(event){
  if(!control)return;
  event.preventDefault();screen.focus();
  const bounds=screen.getBoundingClientRect();
  send({kind:'click',x:(event.clientX-bounds.left)/bounds.width,y:(event.clientY-bounds.top)/bounds.height,button:event.button});
}
screen.addEventListener('click',click);
screen.addEventListener('contextmenu',click);
screen.addEventListener('keydown',event=>{
  if(!control||event.ctrlKey||event.altKey||event.metaKey||event.repeat||event.code==='Tab')return;
  event.preventDefault();send({kind:'key',code:event.code,shift:event.shiftKey});
});
end.addEventListener('click',()=>{
  call('end',{method:'POST',keepalive:true}).catch(()=>{});
  stop('Session ended.');
});
window.addEventListener('pagehide',()=>{if(live)call('end',{method:'POST',keepalive:true}).catch(()=>{});});
window.addEventListener('message',event=>{
  if(live&&event.origin===settings.parent&&event.source===window.parent&&event.data==='assist-check')notify('assist-ready');
});
async function start(){
  const match=/^#(host|guest)\/([\w-]{43})\/([\w-]{43})$/.exec(location.hash);
  if(!match){stop('Open a Sophidesk Assist invitation to continue.');return;}
  const [,role,room,token]=match;
  history.replaceState(null,'',location.pathname);
  path='/sessions/'+room+'/';headers={Authorization:'Bearer '+token};
  settings=await (await fetch('/settings')).json();
  if(role==='host'){await poll();return;}
  const {name}=await (await call('status')).json();
  statusLine.textContent='Support agent: '+name+'. Open the Windows app to review and approve access.';
  launch.href='sophiassist://join/'+room+'/'+token;
  launch.hidden=false;
}
start().catch(()=>stop('This invitation is unavailable or expired.'));

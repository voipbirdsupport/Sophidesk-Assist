const statusLine=document.querySelector('#status');
const launch=document.querySelector('#launch');
const end=document.querySelector('#end');
const screen=document.querySelector('#screen');
const stage=document.querySelector('#stage');
const display=document.querySelector('#display');
const context=screen.getContext('2d');
let settings,path,headers,live=false,control=false,bitmap,seq=0,closed=false;
let layout=[],layoutKey='',region=[0,0,1,1],captured=null;

function notify(value){if(settings&&window.parent!==window)window.parent.postMessage(value,settings.parent);}
function stop(message){
  closed=true;live=false;control=false;end.hidden=true;stage.hidden=true;display.hidden=true;
  bitmap?.close();bitmap=undefined;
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
      const response=await call('frame');
      const next=await createImageBitmap(await response.blob());
      if(closed){next.close();return;}
      const nextLayout=response.headers.get('X-Assist-Displays')||'[]';
      const capture=response.headers.get('X-Assist-Display');
      captured=capture===null?null:Number(capture);
      if(layoutKey!==nextLayout){
        const selected=display.value;
        layout=JSON.parse(nextLayout);
        layoutKey=nextLayout;
        display.replaceChildren(...layout.map((_,index)=>new Option('Screen '+(index+1),String(index))));
        display.value=selected!==''&&Number(selected)<layout.length?selected:layout.length?'0':'';
        display.hidden=layout.length<2;
      }
      bitmap?.close();bitmap=next;
      draw();stage.hidden=false;seq=state.seq;
    }
    setTimeout(poll,250);
  }catch{stop('Session ended or connection lost.');}
}
function draw(){
  if(!bitmap)return;
  const crop=captured!==null?layout[captured]:display.value===''?null:layout[Number(display.value)];
  region=crop||[0,0,1,1];
  const [x,y,w,h]=captured===null?region:[0,0,1,1];
  screen.width=Math.max(1,Math.round(w*bitmap.width));
  screen.height=Math.max(1,Math.round(h*bitmap.height));
  screen.style.setProperty('--aspect',String(screen.width/screen.height));
  context.drawImage(bitmap,x*bitmap.width,y*bitmap.height,w*bitmap.width,h*bitmap.height,0,0,screen.width,screen.height);
}
display.addEventListener('change',async()=>{
  if(captured===null){draw();return;}
  display.disabled=true;
  try{
    await call('display',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({display:Number(display.value)})});
  }catch{
    display.value=String(captured);
  }finally{display.disabled=false;}
});
function send(event){
  if(!control||closed||captured!==null&&Number(display.value)!==captured)return;
  call('input',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({...event,display:captured})}).catch(()=>{});
}
function click(event){
  if(!control)return;
  event.preventDefault();screen.focus();
  const bounds=screen.getBoundingClientRect();
  const [x,y,w,h]=region;
  send({kind:'click',x:x+w*(event.clientX-bounds.left)/bounds.width,y:y+h*(event.clientY-bounds.top)/bounds.height,button:event.button});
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

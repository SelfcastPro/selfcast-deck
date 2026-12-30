const get = id => document.getElementById(id);
const status = get("status");
const incomplete = "Open the full invitation link that your team shared with you.";
const keyText = location.hash.slice(1);
const video = get("film");

async function readFile(id, key, signal) {
  if (id !== "list" && !/^[a-f0-9]{24}$/.test(id)) throw Error("Unknown file");
  const res = await fetch("/award-2026/" + id + ".dat", {
    signal, credentials: "omit", referrerPolicy: "no-referrer", redirect: "error"
  });
  if (!res.ok) throw Error("Unavailable");
  const raw = new Uint8Array(await res.arrayBuffer());
  return crypto.subtle.decrypt({
    name: "AES-GCM", iv: raw.subarray(0, 12), additionalData: new TextEncoder().encode(id)
  }, key, raw.subarray(12));
}

async function begin() {
  if (!/^[\w-]{43}$/.test(keyText)) { status.textContent = incomplete; return; }
  if (!window.isSecureContext || !crypto.subtle || window.top !== window.self) {
    status.textContent = "Open your invitation in a new browser tab over HTTPS.";
    return;
  }
  try {
    const raw = Uint8Array.from(atob(keyText.replace(/-/g,"+").replace(/_/g,"/") + "="), c=>c.charCodeAt(0));
    const key = await crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["decrypt"]);
    const menu = JSON.parse(new TextDecoder().decode(await readFile("list", key)));
    showFilms(menu, key);
  } catch (e) {
    status.textContent = e.name === "OperationError" ? incomplete : "This screening could not load. Check your connection and reopen the invitation.";
  }
}

function showFilms({title, note, data}, key) {
  const clock = t => Math.floor(t/60)+":"+String(Math.floor(t)%60).padStart(2,"0");
  const nn = i => String(i+1).padStart(2,"0");
  const selected = data.map(()=>0);
  const wave = '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="M3 10v4m4-8v12m5-15v18m5-15v12m4-8v4"/></svg>';
  const queue = get("queue"), retry = get("retry");
  const auto = get("auto"), repeat = get("repeatfilm");
  let active=0, serial=0, url=null, current=null, ahead=null, seek=0, shouldPlay=false;
  get("note").textContent=note;
  document.title=title;
  data.forEach((f,i)=>{
    const b=document.createElement("button");
    b.innerHTML='<span class="amount"></span><img alt=""><span class="caption"><b></b><small></small></span><span></span><time></time>';
    b.querySelector(".amount").textContent=nn(i);
    b.querySelector("img").src=f.thumb;
    b.querySelector("b").textContent=f.name;
    b.querySelector("time").textContent=clock(f.duration);
    if(f.mixes.length>1) b.children[3].innerHTML='<span class="chip">A/B</span>';
    b.onclick=()=>load(i,selected[i],0,true,true);
    queue.appendChild(b);
  });
  get("gate").hidden=true;
  get("screen").hidden=false;

  function request(id) {
    const controller=new AbortController();
    const promise=readFile(id,key,controller.signal).then(buf=>new Blob([buf],{type:"video/mp4"})).catch(()=>null);
    return {id,controller,promise};
  }
  function stop(task){ task?.controller.abort(); }
  function prefetch(){
    const next=data[active+1];
    if(!next || !auto.checked || video.loop || ahead || !url || navigator.connection?.saveData) return;
    if(video.duration-video.currentTime>10) return;
    ahead=request(next.mixes[selected[active+1]].file);
  }
  function fail(){
    get("err").textContent="The film could not load. Check your connection and try again.";
    get("stage").setAttribute("aria-busy","false");
    retry.hidden=false;
  }
  function play(){
    const version=serial;
    video.play().catch(()=>{
      if(version===serial && !video.error && video.paused)
        get("err").textContent="Press play to start the film.";
    });
  }
  function seekTo(time) {
    seek=Math.max(0,Math.min(data[active].duration-.05,time));
    shouldPlay=true;
    if(!url) return;
    video.currentTime=seek;
    play();
  }
  async function load(i,take=0,t=0,start=false,scroll=false){
    const version=++serial;
    active=i;selected[i]=take;
    const f=data[i],mix=f.mixes[take];
    seek=t;shouldPlay=start;
    get("stage").setAttribute("aria-busy","true");
    get("err").textContent=""; retry.hidden=true;
    get("counter").textContent="Nominee films   /   "+nn(i)+" of "+nn(data.length-1);
    get("name").textContent=f.name;
    get("title").textContent=f.title;
    get("cue").querySelector("span").textContent="From "+clock(f.cue);
    get("hint").hidden=f.mixes.length<2;
    const previousLink=get("open"), open=previousLink.cloneNode(true);
    open.removeAttribute("href");
    open.setAttribute("aria-disabled","true");
    previousLink.replaceWith(open);
    video.onloadedmetadata=video.onerror=null;
    video.pause();
    video.removeAttribute("src");
    video.poster=f.cover;
    video.load();
    if(url)URL.revokeObjectURL(url);
    url=null;
    video.loop=f.mixes.length>1 && repeat.checked;
    video.setAttribute("aria-label",f.name+" — "+mix.track);
    const group=get("mix");group.replaceChildren();
    f.mixes.forEach((m,k)=>{
      const b=document.createElement("button");b.className="track";
      if(f.mixes.length>1){
        const tag=document.createElement("span");tag.className="tag";tag.textContent=m.take;b.appendChild(tag);
      }
      b.append(m.track);
      if(k===take)b.insertAdjacentHTML("beforeend",wave);
      b.setAttribute("aria-pressed",String(k===take));b.disabled=k===take;
      b.onclick=()=>load(i,k,url?(video.ended?0:video.currentTime):seek,url?(!video.paused||video.ended):shouldPlay);
      group.appendChild(b);
    });
    Array.from(queue.children).forEach((b,j)=>{
      b.setAttribute("aria-current",String(i===j));
      b.querySelector("small").textContent=data[j].mixes[selected[j]].track;
    });
    if(scroll && innerWidth<=760)get("stage").scrollIntoView({block:"start"});
    stop(current);
    if(ahead?.id===mix.file) current=ahead;
    else {stop(ahead);current=request(mix.file);}
    ahead=null;
    const blob=await current.promise;
    if(version!==serial) return;
    current=null;
    if(!blob){fail();return;}
    url=URL.createObjectURL(blob);
    open.href=url;
    open.removeAttribute("aria-disabled");
    video.onerror=()=>{if(version===serial && video.error)fail();};
    video.onloadedmetadata=()=>{
      if(version!==serial)return;
      get("stage").setAttribute("aria-busy","false");
      if(seek>0)video.currentTime=Math.min(f.duration-.05,seek);
      if(shouldPlay)play();
    };
    video.src=url;
  }
  function move(delta){
    const i=(active+delta+data.length)%data.length;
    load(i,selected[i],0,true,true);
  }
  get("prev").onclick=()=>move(-1);
  get("next").onclick=()=>move(1);
  get("cue").onclick=()=>seekTo(data[active].cue);
  get("outro").onclick=()=>seekTo(data[active].duration-8);
  retry.onclick=()=>load(active,selected[active],seek,true,false);
  repeat.onchange=()=>{video.loop=!get("hint").hidden && repeat.checked;};
  video.onended=()=>{if(!video.loop && auto.checked && active<data.length-1)move(1);};
  video.onplaying=()=>{get("err").textContent="";};
  video.ontimeupdate=prefetch;
  load(0);
}
begin();

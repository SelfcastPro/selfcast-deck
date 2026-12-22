"use strict";
(() => {
const $ = id => document.getElementById(id);
const mac=window.dayMac===true && !!window.webkit?.messageHandlers?.minDag;
const local = location.protocol === "file:" || mac;
const offline = local ? window.dayPreview : null;
const dk = {timeZone:"Europe/Copenhagen"};
const dateKey = d=>d.toLocaleDateString("sv-SE",dk);
const noon = d=>new Date(d+"T12:00:00Z");
const fmt = (d,opts)=>d.toLocaleDateString("da-DK",{...dk,...opts});
const tiny = iso=>fmt(noon(iso),{day:"numeric",month:"short"});
const labels={now:"Min dag",waiting:"Afventer",later:"Senere",done:"Afsluttede"};
const today=()=>dateKey(new Date());
const afterDays=(date,n)=>{const d=noon(date);d.setUTCDate(d.getUTCDate()+n);return dateKey(d)};
const followUp=t=>(changes[t.id]??t).reviewOn||null;
const readableDate=iso=>fmt(noon(iso),{day:"numeric",month:"long",year:"numeric"});
const tools=[
 ["Selfcast Workspace","https://selfcast.com/selfcast-tools/workspace/"],
 ["Casting Admin","https://selfcastpro.com/admin/casting/"],
 ["Selfcast Events","https://selfcast.com/selfcast-tools/events/"],
 ["Outlook","https://outlook.office.com/mail/"],["Teams","https://teams.microsoft.com/"],
 ["Canva","https://www.canva.com/"],["Buffer · kladder","https://publish.buffer.com/schedule?tab=drafts"],
 ["SendPulse","https://login.sendpulse.com/"]
];
const safe=" Brug kun læseadgang til arbejdsoplysninger. Skeln mellem fund og antagelser. Ingen afsendelse, ekstern kontakt, ændring, offentliggørelse, køb eller betalt API. Vis udkast her og afvent min konkrete godkendelse af modtager og tekst.";
const morning="Godmorgen. Tjek seneste status i Outlook, fællesmailen, Teams og de tilgængelige Selfcast-arbejdstråde. Medtag kun tilgængelige arbejdsdata. Saml dubletter. Fjern allerede besvarede eller afsluttede sager. Kontrollér frister, sendte svar og hvem der har bolden. Vis med en kort begrundelse, hvad jeg skal gøre først, og højst to sager bagefter. Fortæl hvad du kan gøre for mig, hvad en anden kan eje og hvad der kan vente. Giv kilde og tidspunkt, og fortæl kort hvilke kilder der mangler. Lad resten vente.";
const paths={out:"M7 17 17 7M7 7h10v10",next:"m9 6 6 6-6 6",check:"m5 12 4 4L19 6",ai:"M12 3 14.5 9.5 21 12l-6.5 2.5L12 21l-2.5-6.5L3 12l6.5-2.5z",pause:"M9 5v14M15 5v14",clock:"M21 12A9 9 0 1 1 3 12a9 9 0 0 1 18 0M12 7v5l4 2",date:"M7 3v4m10-4v4M3 10h18M5 5h14q2 0 2 2v12q0 2-2 2H5q-2 0-2-2V7q0-2 2-2Z"};
function icon(key){
 const s=document.createElementNS("http://www.w3.org/2000/svg","svg");
 s.setAttribute("viewBox","0 0 24 24");s.setAttribute("aria-hidden","true");
 const p=document.createElementNS(s.namespaceURI,"path");p.setAttribute("d",paths[key]);s.append(p);return s;
}
function el(tag,cls="",value=""){const n=document.createElement(tag);if(cls)n.className=cls;n.textContent=value;return n}
function box(cls,...children){const d=el("div",cls);d.append(...children);return d}
function btn(label,cls,fn,ic){const b=el("button",cls,label);b.type="button";b.onclick=fn;if(ic)b.prepend(icon(ic));return b}
function link(title,url,cls=""){
 const a=el("a",cls,title);a.href=url;a.rel="noreferrer noopener";
 if(a.protocol!=="codex:")a.target="_blank";
 a.append(icon("out"));return a;
}
const defaultLinks=[
 [/events|foto/i,tools[2]],[/buffer|sociale medier/i,tools[6]],[/sendpulse|julehilsen|marketing/i,tools[7]],
 [/teams|cup/i,tools[4]],[/outlook|support|callback|mail/i,tools[3]],[/casting/i,tools[1]]
];
const onlineBoard="https://selfcastpro.com/admin/min-dag/";
const appEvent=data=>window.webkit.messageHandlers.minDag.postMessage(data);
const savedKey="selfcastpro.min-dag.decisions.v1";
let snapshot,day,tab="now",active=null,changes=Object.create(null),history=[],version=0,canSave=false,busy=false;
let background=0,displayDay="";
function getInfo(t){
 const info=offline?.details&&Object.hasOwn(offline.details,t.id)?offline.details[t.id]:{};
 const links=(info.links||[]).filter(pair=>!mac||!pair[1].startsWith("../"));
 const fallback=defaultLinks.find(([re])=>re.test(t.area+" "+t.source))?.[1]||tools[0];
 return {...info,links:links.length?links:[["Åbn "+fallback[0].split(" ·")[0],fallback[1]]]};
}
function showDialog(title,...nodes){
 $("dt").textContent=title;$("body").replaceChildren(...nodes);
 if(!$("dialog").open)$("dialog").showModal();
 else $("close").focus({preventScroll:true});
 $("dialog").scrollTop=0;
}
$("close").onclick=closeDialog;
function clearFreePreview(){
 const field=$("free-preview");
 if(!field||$("dialog").open)return;
 field.value="";
 $("body").replaceChildren();
}
$("dialog").addEventListener("close",clearFreePreview);
function closeDialog(){if($("dialog").open)$("dialog").close();clearFreePreview()}
function clock(iso){const d=new Date(iso);return tiny(dateKey(d))+" kl. "+d.toLocaleTimeString("da-DK",{...dk,hour:"2-digit",minute:"2-digit"})}
function health(){
 const d=el("div","sources");
 d.append(el("p","muted","Tidspunkter er dansk tid. Udsnit betyder, at kun relevante beskeder eller en tidligere gennemgang er med."));
 for(const src of snapshot?.sources||[]){
   const state={ok:"Tjekket",partial:"Udsnit",unavailable:"Ikke tilsluttet"}[src.status];
   d.append(box("scope",el("strong","",src.name),el("span","",state+(src.asOf?" · "+clock(src.asOf):""))));
 }
 d.append(el("p","muted","En markering på siden ændrer kun din dagsplan. Der sendes ingen beskeder til andre."));
 return d;
}
function sources(){showDialog("Seneste kontrol",health(),btn("Genindlæs siden","outline",reload))}
function reload(){if(mac){appEvent({action:"reload"}).catch(()=>{$("result").textContent="Åbn Min dag igen."});return}location.reload()}
$("tool").onclick=()=>{
 const panel=el("div","tools");
 if(snapshot){
  panel.append(box("actions",btn("Kildestatus","outline",sources),btn("Opdatér visning","outline",reload)));
  if(local)panel.append(link("Min dag på mobil og web",onlineBoard));
 }
 panel.append(el("h3","","Dine genveje"));
 for(const [name,url] of tools)panel.append(link(name,url));
 if(!local&&snapshot)panel.append(btn("Log ud af SelfcastPro","outline",logout));
 showDialog("Værktøjer",panel);
};
async function copyField(input,msg){
 try{await navigator.clipboard.writeText(input.value);msg.textContent="Kopieret. Indsæt i Codex eller ChatGPT, når du er klar."}
 catch{input.focus();input.select();msg.textContent="Teksten er markeret. Vælg Kopiér."}
}
// This draft exists only in the signed-in page, outside the case list and its save path.
const freeInstructions=" Undersøg spørgsmålet i de relevante arbejdskilder, du har adgang til, også uden for dagens sager. Brug kun læseadgang. Skeln mellem fakta og usikkerhed. Angiv dato, kilde og næste skridt. Ingen ekstern kontakt, ændringer, køb, betalt API eller udgivelse.";
const freeLimit=1500-freeInstructions.length;
function oneLine(text){
 return text.replace(/[\s\p{Cc}\p{Cf}\p{Cs}]+/gu," ").trim();
}
function reviewFreeQuestion(text){
 const prepared=text+freeInstructions;
 const field=el("textarea");
 field.id="free-preview";field.readOnly=true;field.autocomplete="off";field.spellcheck=false;
 field.setAttribute("aria-label","Forberedt spørgsmål til Codex");field.value=prepared;
 // A narrow Mac window still has a working Codex link.
 const mobile=/Android|iPhone|iPad|iPod|Mobi/i.test(navigator.userAgent)||
   (navigator.maxTouchPoints>1&&/Mac/.test(navigator.platform))||window.matchMedia?.("(pointer:coarse)").matches;
 const msg=el("p","muted");msg.setAttribute("role","status");
 const actions=box("actions free-actions");
 if(!mobile)actions.append(link("Åbn i Codex","codex://new?prompt="+encodeURIComponent(prepared),"action"));
 actions.append(btn("Kopiér spørgsmål",mobile?"action":"outline",()=>copyField(field,msg)),
   link("Åbn ChatGPT","https://chatgpt.com/","outline"));
 const help=mobile?"Kopiér teksten, åbn ChatGPT og indsæt den i Codex. Du starter selv samtalen.":
   "Åbn i Codex lægger teksten klar i en ny samtale. Du starter den selv i Codex. Du kan også kopiere teksten og indsætte den i ChatGPT.";
 showDialog("Undersøg i Codex",el("p","muted",help),field,actions,msg);
}
function mountFreeAsk(draft=""){
 if($("free-ask"))return;
 const input=el("input");input.id="free-question";input.type="text";input.autocomplete="off";
 input.spellcheck=false;input.setAttribute("autocorrect","off");input.setAttribute("enterkeyhint","go");
 input.placeholder="Hvad skal Codex undersøge?";input.value=draft;
 const label=el("label","","Spørg frit");label.htmlFor=input.id;label.prepend(icon("ai"));
 const hint=el("span","","Undlad adgangskoder.");hint.id="free-hint";
 const error=el("p");error.id="free-error";error.setAttribute("role","alert");error.hidden=true;
 input.setAttribute("aria-describedby","free-hint free-error");
 const invalid=message=>{
   input.setAttribute("aria-invalid","true");error.textContent=message;error.hidden=false;input.focus();
 };
 input.oninput=()=>{error.textContent="";error.hidden=true;input.removeAttribute("aria-invalid")};
 function prepare(){
   if(!input.isConnected||$("dialog").open)return;
   const text=oneLine(input.value);
   if(!text)return invalid("Skriv først, hvad du vil have undersøgt.");
   if(text.length>freeLimit)return invalid("Forkort spørgsmålet til højst "+freeLimit+" tegn.");
   if(/(?:adgangskode|kodeord|password|passphrase|api[ _-]?(?:key|nøgle)|secret|token)\s*(?:[:=]|\ber\b|\bis\b)\s*\S|(?:\bBearer\s+|\bsk-(?:proj-)?)[\w.-]{12,}/iu.test(text))
     return invalid("Fjern adgangskoder og private nøgler, før du fortsætter.");
   reviewFreeQuestion(text);
 }
 input.onkeydown=e=>{
   if(e.key==="Enter"&&!e.isComposing&&!e.repeat){e.preventDefault();prepare()}
 };
 const button=btn("Forbered","action",prepare);button.append(icon("next"));button.setAttribute("aria-haspopup","dialog");
 const section=box("free-ask",box("free-tag",label,hint),input,button,error);
 section.id="free-ask";$("work").before(section);
}
function taskContext(t){
 return [t.area,t.title,t.next,t.reason,t.due?"Oprindelig frist "+t.due:"",followUp(t)?"Min opfølgning "+followUp(t):"",t.source,"Kontrol "+clock(snapshot.asOf)].filter(Boolean).join(" · ");
}
function ask(t){
 const prefix=t?getInfo(t).help:null;
 const note=t?taskContext(t):snapshot.items.filter(x=>inGroup("now").includes(x)).map(taskContext).join("\n");
 const handoff=(prefix||(t?"Gennemgå denne sag og giv mig ét konkret næste skridt. "+note:morning))+safe;
 const input=el("textarea");input.setAttribute("aria-label","Spørgsmål til Codex");input.maxLength=1200;
 const native=mac&&!!t;
 const phone=!local&&(matchMedia("(max-width: 790px), (pointer:coarse)").matches||!!t);
 input.value=native?"Giv mig et kort forslag til, hvad jeg skal gøre nu.":handoff;
 const msg=el("p","muted",native?"Bruger dit ChatGPT-login. Codex ser kun spørgsmålet og sagens resumé. Ingen mails bliver sendt.":phone?
 "Kopiér spørgsmålet og indsæt det i Codex i ChatGPT-appen. Du vælger selv, hvornår det skal startes.":
 "Du starter selv samtalen. Brug din ChatGPT-konto inden for dit abonnement.");
 const copy=btn("Kopiér spørgsmål","outline",()=>copyField(input,msg));
 const reply=el("p","reply");reply.setAttribute("role","status");
 const actions=box("actions");
 if(native){
   const send=btn("Få svar her","action",async()=>{
    if(!input.value.trim())return;
    send.disabled=true;reply.textContent="Codex forbereder dit svar …";
    try{const response=await appEvent({action:"ask",question:input.value.trim(),context:note.slice(0,2960)});
      reply.textContent=String(response);
    }catch{reply.textContent="Intet svar modtaget. Du kan fortsætte i Codex."}
    finally{send.disabled=false}
   },"ai");
   actions.append(send,copy);
   if(prefix)actions.append(link("Tjek kilder i Codex","codex://new?prompt="+encodeURIComponent(handoff),"link"));
 }else if(phone){
   copy.className="action";
   actions.append(copy,link("Åbn ChatGPT","https://chatgpt.com/","outline"));
 }else{
   const generic=t?"Hjælp mig med en sag fra Min dag i SelfcastPro. Bed mig indsætte sagsresuméet, hvis du mangler det. "+safe:morning+safe;
   const open=link("Åbn i Codex","codex://new?prompt="+encodeURIComponent(local&&prefix?handoff:generic),"action");
   if(t&&!prefix)open.hidden=true;
   input.oninput=()=>{open.hidden=input.value!==handoff||!!(t&&!prefix);msg.textContent=open.hidden?"Brug Kopiér spørgsmål og indsæt selv i Codex. Din egen tekst sættes ikke i et link.":"Åbn spørgsmålet i Codex og start selv samtalen."};
   actions.append(open,copy);
 }
 const content=[el("p","",t?t.title:"Tjek de nyeste svar og frister"),input,actions,reply,msg];
 if(!native&&t){
  const draft=btn("Bed om et svarudkast","subtle",()=>{input.value=("Lav et kort, færdigt svarudkast til min gennemgang. Hold interne noter helt adskilt fra selve svaret. "+note+safe).slice(0,1200);input.dispatchEvent(new Event("input"));msg.textContent="Spørgsmålet er klar til at kopiere. Svaret skrives i din samtale.";});
  content.splice(1,0,box("actions",draft));
 }
 showDialog(t?"Få hjælp til sagen":"Start en ny morgen",...content);
}
const groups=()=>window.DayEngine.plan(snapshot.items,changes,today());
const inGroup=g=>groups()[g];
function validChanges(input){
 const clean=Object.create(null);
 for(const t of snapshot.items){
  if(!input||!Object.hasOwn(input,t.id))continue;
  const c=input[t.id];
  if(c&&Object.hasOwn(labels,c.status)&&c.revision===(t.revision||""))clean[t.id]=c;
 }
 return clean;
}
function warn(text){
 $("warn").hidden=false;$("warn").replaceChildren(el("span","",text),btn("Genindlæs","link retry",reload));
 if($("warn").getBoundingClientRect().top<0)$("warn").scrollIntoView({block:"start"});
}
function errorLine(m,receipt=false){
 const line=$("result"),bar=line.parentElement;
 line.textContent=m;
 bar.classList.toggle("receipt",receipt);
 if(receipt){
   $("work").before(bar);
   if(bar.getBoundingClientRect().top<0)bar.scrollIntoView({block:"start"});
 }else $("work").after(bar);
}
function setChanges(payload){
 if(!payload?.snapshot||!Array.isArray(payload.snapshot.items)||!Number.isSafeInteger(payload.version))throw Error("unavailable");
 version=payload.version;snapshot=payload.snapshot;changes=validChanges(payload.decisions);
}
const req=async(url,obj)=>{
 const options={cache:"no-store",credentials:"same-origin",redirect:"error",mode:"same-origin",referrerPolicy:"same-origin"};
 if(obj){options.method="POST";options.headers={"Content-Type":"application/json"};options.body=JSON.stringify(obj)}
 return fetch(url,options);
};
async function commit(t,choice,undo=false){
 if(busy)return;
 const before={id:t.id,tab,prior:changes[t.id]??null};
 const after=Object.assign(Object.create(null),changes);
 if(choice)after[t.id]=choice;else delete after[t.id];
 function finish(){
   if(undo){const h=history.pop();active=h.id;tab=h.tab}
   else{history.push(before);active=choice?.status===tab?t.id:null}
   const group=choice?.status;
   const action=undo?"Fortrudt":group==="done"?"Klaret":choice?.reviewOn?
     "Følg op "+readableDate(choice.reviewOn)+" · "+labels[group]:"Flyttet til "+labels[group];
   const saved=!canSave?" · Kun i denne visning":local&&!mac?" · Kun i denne browser":"";
   render(action+" · "+t.title+saved);
 }
 if(local&&!mac){
  changes=after;
  try{localStorage.setItem(savedKey,JSON.stringify(changes));canSave=true}catch{canSave=false}
  finish();return;
 }
 busy=true;$("work").setAttribute("aria-busy","true");errorLine("Gemmer …");
 try{
  if(mac){if(await appEvent({action:"save",decisions:after})!==true)throw Error();changes=after}
  else{
   const r=await req("/api/min-dag",{action:"decide",id:t.id,status:choice?.status||null,reviewOn:choice?.reviewOn||null,revision:t.revision,version});
   if(r.status===401){lock();return}
   if(r.status===409){warn("Sagen er opdateret siden sidst. Dit valg blev ikke gemt.");errorLine("Hent den nyeste version.");return}
   if(!r.ok)throw Error();
   const payload=await r.json(),record=payload?.decisions?.[t.id];
   if(!payload?.decisions||!(payload.version>version)||
     !payload.snapshot?.items?.some(item=>item.id===t.id&&item.revision===t.revision)||
     (choice ? record?.status!==choice.status||record.revision!==t.revision||
        (record.reviewOn??null)!==(choice.reviewOn??null) : Object.hasOwn(payload.decisions,t.id)))throw Error();
   setChanges(payload);
  }
  canSave=true;finish();
 }catch{warn("Vi kunne ikke bekræfte dit valg. Tjek den nyeste status.");errorLine("Gemning ikke bekræftet.")}
 finally{busy=false;$("work").removeAttribute("aria-busy")}
}
function move(t,group,reviewOn=null){
 if(group==="now"&&inGroup("now").length>=3){const info="Der er tre sager i Min dag. Afslut eller flyt en af dem først.";errorLine(info);showDialog("Vælg først en sag fra",el("p","",info),btn("Gå til Min dag","action",()=>{closeDialog();tab="now";active=null;render()}));return}
 const c={status:group,revision:t.revision||"",at:new Date().toISOString()};
 if(reviewOn)c.reviewOn=reviewOn;
 commit(t,c);
}
function when(t,status,deadline=false){
 const label=el("label","","Dato for opfølgning"),input=el("input");
 const current=followUp(t);
 input.type="date";input.required=true;input.min=afterDays(today(),1);input.max="9999-12-31";
 input.value=current&&current>=input.min?current:input.min;label.append(input);
 const info=el("p","muted"),quick=box("quick-dates");
 const refresh=()=>{
   const valid=input.value&&input.value>today()&&input.validity.valid;
   for(const b of quick.children)b.setAttribute("aria-pressed",String(b.dataset.day===input.value));
   info.textContent=valid?"Opgaven ligger under "+labels[status]+" og kommer tilbage i Min dag den "+readableDate(input.value)+".":"Vælg en dato fra i morgen.";
 };
 for(const [text,n] of [["I morgen",1],["Om en uge",7]]){
   const b=btn(text,"subtle",()=>{input.value=b.dataset.day;refresh()});
   b.dataset.day=afterDays(today(),n);quick.append(b);
 }
 input.oninput=refresh;input.onchange=refresh;refresh();
 const confirm=()=>{
   input.min=afterDays(today(),1);refresh();
   if(busy||!input.reportValidity()||!input.value)return;
   closeDialog();move(t,status,input.value);
 };
 const cancel=deadline?btn("Annuller","outline",closeDialog):btn("Uden dato","outline",()=>{closeDialog();move(t,status)});
 const actions=box("actions",btn("Gem dato","action",confirm),cancel);
 const original=t.due?"Den oprindelige frist er "+readableDate(t.due)+" og ændres ikke.":"Datoen gælder kun i din egen plan.";
 showDialog(deadline?"Ny deadline":labels[status],el("p","",t.title),box("picker",label,quick,info,actions),el("p","muted",original));
}
$("undo").onclick=()=>{const h=history.at(-1),t=snapshot?.items.find(i=>i.id===h?.id);if(t)commit(t,h.prior,true)};
function actionButtons(t,dialog=false){
 const buttons=box("actions task-status");
 const select=group=>{
  if(busy)return;
  if(group==="later"||group==="waiting"){when(t,group);return}
  if(dialog)closeDialog();
  move(t,group);
 };
 const add=(group,cls,ic)=>buttons.append(btn(group==="now"?"Til Min dag":labels[group],cls,()=>select(group),ic));
 if(tab!=="done")buttons.append(btn("Markér som klaret","action",()=>select("done"),"check"));
 const deadline=btn("Ny deadline","outline",()=>{if(!busy)when(t,"later",true)},"date");
 deadline.setAttribute("aria-haspopup","dialog");buttons.append(deadline);
 if(tab!=="now")add("now","link","next");
 if(tab!=="waiting")add("waiting","link","pause");
 if(tab!=="later")add("later","link","clock");
 return buttons;
}
function nextStep(t){
 return t.due&&t.due<today()?"Den oprindelige frist er passeret. Tjek udfaldet, før du fortsætter.":t.next;
}
function dateLabel(t){
 const on=followUp(t);
 if(on)return "Opfølgning "+(on===today()?"i dag":tiny(on));
 return t.due?(t.due<today()?"Frist passeret · ":"Frist ")+tiny(t.due):"";
}
function openTask(t){
 if(busy||!snapshot||t.id!==active)return;
 const question=$("free-question");
 if(question&&!question.value.trim())question.oninput();
 const [main,...extra]=getInfo(t).links;
 const tools=box("actions task-tools");
 if(main)tools.append(link(...main,"action"));
 tools.append(btn("Spørg Codex","outline",()=>ask(t),"ai"));
 const why=el("details","task-info");
 why.append(el("summary","","Hvorfor denne sag?"),el("p","",t.reason),el("p","muted","Kilde · "+t.source));
 if(extra.length)why.append(box("actions",...extra.map(l=>link(...l))));
 const date=[dateLabel(t),followUp(t)&&t.due?"Oprindelig frist "+tiny(t.due):""].filter(Boolean).map(s=>" · "+s).join("");
 showDialog(t.title,el("p","task-area",t.area+date),el("p","task-next",nextStep(t)),tools,actionButtons(t,true),why);
}
function render(message=""){
 displayDay=today();
 const plan=groups(),tasks=plan[tab];
 if(tab==="later"||tab==="waiting"){
   tasks.sort((a,b)=>(followUp(a)||"9999-12-31").localeCompare(followUp(b)||"9999-12-31"));
 }
 const overflow=plan.later.filter(t=>changes[t.id]?.reviewOn&&changes[t.id].reviewOn<=displayDay);
 const t=tasks.find(x=>x.id===active)||tasks[0];active=t?.id;
 $("nav").replaceChildren();
 for(const [k,v] of Object.entries(labels)){
  const b=btn(v,"",()=>{if(busy)return;tab=k;active=null;render()});
  if(k==="later"&&overflow.length){
    b.append(el("span","due-count",String(overflow.length)));
    b.setAttribute("aria-label",v+" · "+overflow.length+" til opfølgning");
  }
  b.setAttribute("aria-pressed",String(tab===k));$("nav").append(b);
 }
 $("greet").textContent=tab==="now"?"Godmorgen, Maria":labels[tab];
 const target=$("work");target.replaceChildren();$("undo").hidden=!history.length;
 errorLine(message||(local&&!canSave?"Markeringer gælder kun i denne visning.":!local?"Valg gemmes i din private dagsplan. Intet sendes til andre.":mac?"Valg gemmes på din Mac. Intet sendes til andre.":"Dine markeringer gemmes kun i denne browser. Intet bliver sendt."),!!message);
 if(!t){
  const done=tab==="now"&&inGroup("done").length>0;
  target.append(box("panel solo",el("h2","",done?"Dagens fokus er klaret":"Ingen sager her"),
    el("p","",tab==="now"?"Resten bliver liggende, til du selv vælger at tage det frem.":"Du kan flytte en sag hertil fra de andre visninger."),
    btn(tab==="now"?"Få en ny status":"Til Min dag","action",()=>{if(tab==="now")ask();else{tab="now";render()}})));
  return;
 }
 const pane=el("div","panel");
 pane.append(box("row",el("h2","",tab==="now"?"Din morgen":labels[tab]),el("span","count",tasks.length+" "+(tasks.length===1?"sag":"sager"))));
 for(const [idx,item] of tasks.entries()){
   const b=btn("","task",()=>{
     if(busy)return;
     if(active!==item.id){
       active=item.id;render();
       $("work").querySelector('.task[aria-pressed="true"]')?.focus({preventScroll:true});
     }
     openTask(item);
   });
   b.setAttribute("aria-haspopup","dialog");
   b.setAttribute("aria-pressed",String(item===t));
   const parts=[item.area.split("  ·").at(-1).trim()];
   if(followUp(item))parts.push(dateLabel(item));
   else if(item.due)parts.push(tiny(item.due));
   if(getInfo(item).minutes)parts.push("ca. "+getInfo(item).minutes+" min.");
   b.append(el("span","ord",String(idx+1)),box("",el("strong","",item.title),el("small","",parts.join("  ·  "))),icon("next"));
   pane.append(b);
 }
 pane.append(box("coach",el("span","","Har der været nyt?"),btn("Ny status i Codex","link",()=>ask(),"ai")));
 const focus=el("div","hero"),detail=getInfo(t);
 focus.append($("sun").content.cloneNode(true));
 const caption=tab==="now"?(t===tasks[0]?(message?"Næste opgave":"Start her"):"Valgt sag"):labels[tab];
 const heading=el("h2"),open=btn(t.title,"open-task",()=>openTask(t));
 open.setAttribute("aria-haspopup","dialog");
 open.append(icon("next"));heading.append(open);
 focus.append(box("meta",el("p","eyebrow",caption),el("span","chip",dateLabel(t)||t.area.split("  ·")[0])),
 heading,el("p","next",nextStep(t)));
 const links=detail.links||[];
 const controls=box("actions");
 if(links.length)controls.append(link(...links[0],"action"));
 controls.append(btn("Spørg Codex",links.length?"outline":"action",()=>ask(t),"ai"));
 focus.append(controls);
 const why=el("details");
 why.append(el("summary","","Hvorfor denne sag?"),el("p","",t.reason),el("p","","Kilde · "+t.source));
 if(followUp(t)&&t.due)why.append(el("p","","Oprindelig frist · "+readableDate(t.due)));
 const linksBox=box("actions");
 links.slice(1).forEach(l=>linksBox.append(link(...l)));why.append(linksBox);focus.append(why);
 target.append(box("left",focus,actionButtons(t)),pane);
}
function start(data){
 snapshot=data;day=data.day||offline?.day||dateKey(new Date());
 $("date").textContent=fmt(noon(day),{weekday:"long",day:"numeric",month:"long",year:"numeric"});
 const mode=btn(mac?"På din Mac":local?"Kun i denne browser":"Privat oversigt","",sources);
 mode.id="mode";mode.setAttribute("aria-label","Se hvilke kilder der er tjekket");$("mode").replaceWith(mode);
 $("asof").textContent="Status fra "+clock(data.asOf);
 $("warn").hidden=true;
 const now=dateKey(new Date());
 if(now>day||Date.now()-Date.parse(data.asOf)>86400000){
   mode.classList.add("old");warn("Ældre dagsplan. Tjek den nyeste status, før du handler på en frist.");
 }
 if(local){
   if(mac){changes=validChanges(window.dayDecisions);canSave=true}
   else try{
    const previous=localStorage.getItem(savedKey);
    if(previous)changes=validChanges(JSON.parse(previous));
    else{
      const prior=JSON.parse(localStorage.getItem("sc-day-2026-12-21T21:48:00Z")||"{}");
      for(const t of snapshot.items)if(t.revision==="v1"&&Object.hasOwn(labels,prior[t.id]))
       changes[t.id]={status:prior[t.id],revision:t.revision,at:new Date().toISOString()};
      localStorage.setItem(savedKey,JSON.stringify(changes));
    }
    canSave=true;
   }catch{canSave=false}
 }else canSave=true;
 render();
}
function checkDay(){
 if(!snapshot||busy||document.hidden||$("dialog").open||today()===displayDay)return;
 if(today()>day){$("mode").classList.add("old");warn("Ældre dagsplan. Tjek den nyeste status, før du handler på en frist.")}
 if(tab==="now")active=null;
 render();
}
window.addEventListener("focus",checkDay);
document.addEventListener("visibilitychange",checkDay);
$("dialog").addEventListener("close",checkDay);
window.setInterval(checkDay,60000);
function clearPrivate(){
 if($("free-question"))$("free-question").value="";
 $("free-ask")?.remove();
 closeDialog();$("body").replaceChildren();$("nav").replaceChildren();$("warn").hidden=true;$("warn").replaceChildren();
 $("work").replaceChildren();$("undo").hidden=true;errorLine("");$("greet").textContent="Min dag";$("date").textContent="SelfcastPro";
 const stamp=el("span");stamp.id="mode";$("mode").replaceWith(stamp);$("asof").textContent="";
 snapshot=null;active=null;tab="now";history=[];changes=Object.create(null);version=0;canSave=false;
}
function lock(){
 clearPrivate();
 const form=el("form","panel solo login");form.autocomplete="on";
 const email=el("input"),password=el("input");
 email.type="email";email.name="email";email.autocomplete="username";email.required=true;email.autocapitalize="off";
 password.type="password";password.name="password";password.autocomplete="current-password";password.required=true;
 const a=el("label","","E-mail"),b=el("label","","Adgangskode");a.append(email);b.append(password);
 const submit=btn("Log ind","action");submit.type="submit";
 const err=el("div","guard");err.hidden=true;err.setAttribute("role","alert");
 form.method="post";form.action="/api/casting-admin?action=login";
 form.append(el("h2","","Velkommen tilbage"),el("p","","Brug dit personlige login til Casting Admin."),box("fields",a,b,submit),err);
 form.onsubmit=async e=>{
   e.preventDefault();if(submit.disabled)return;
   submit.disabled=true;err.hidden=true;
   try{
    const r=await req("/api/casting-admin?action=login",{email:email.value.trim(),password:password.value});
    password.value="";
    if(!r.ok){err.textContent=r.status===429?"For mange forsøg. Vent 15 minutter.":r.status===401?"Tjek e-mail og adgangskode.":"Login er midlertidigt utilgængeligt.";err.hidden=false;return}
    await loadDay();
   }catch{err.textContent="Kunne ikke oprette forbindelse. Prøv igen.";err.hidden=false}
   finally{password.value="";submit.disabled=false}
 };
 $("work").append(form);
}
async function logout(){
 clearPrivate();
 try{const r=await req("/api/casting-admin?action=logout",{});if(!r.ok)throw Error();lock()}
 catch{warn("Log ud blev ikke bekræftet. Tjek din forbindelse.");$("work").append(btn("Prøv at logge ud igen","outline",logout))}
}
async function loadDay(draft=""){
 try{
  if(local){start(offline.snap);return}
  const r=await req("/api/min-dag");
  if(r.status===401){lock();return}
  if(r.status===404&&(await r.json()).code==="no_snapshot"){
   clearPrivate();
   mountFreeAsk(draft);
   $("work").append(box("panel solo",el("h2","","Din dagsplan er på vej"),el("p","","Du er logget ind. Dagens sager er endnu ikke klar."),btn("Hent status","action",reload),btn("Log ud","outline",logout)));return;
  }
  if(!r.ok)throw Error();
  setChanges(await r.json());start(snapshot);mountFreeAsk(draft);
 }catch{
  clearPrivate();
  $("work").replaceChildren(box("panel solo",el("h2","","Oversigten er ikke tilgængelig"),el("p","","Tjek forbindelsen og prøv igen."),btn("Prøv igen","action",reload)));
 }
}
if(!local){
 window.addEventListener("pagehide",clearPrivate);
 window.addEventListener("pageshow",e=>{if(e.persisted)reload()});
 document.addEventListener("visibilitychange",()=>{
  if(document.hidden){background=Date.now();return}
  if(!busy&&background&&Date.now()-background>60000&&$("free-question")){
    const draft=$("free-question").value;clearPrivate();loadDay(draft);
  }
  background=0;
 });
}
loadDay();
})();

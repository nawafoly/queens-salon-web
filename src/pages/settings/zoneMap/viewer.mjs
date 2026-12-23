import {move,metres,same,valid,kml} from "./geo.mjs";
import {leafletMap,googleMap,loadGoogle} from "./layers.mjs";

const clean = p=>({lat:Number(p.lat.toFixed(7)),lng:Number(p.lng.toFixed(7))});
const fix = p=>[p.lat.toFixed(7),p.lng.toFixed(7)].join(", ");
const digits = s=>s.replace(/[٠-٩۰-۹]/g,c=>String(c.charCodeAt(0)&15)).replace(/٫/g,".");
const num = s=> digits(s.trim())==="" ? NaN : Number(digits(s.trim()));
const bounded = n=>Math.min(5000,Math.max(10,Math.round(n)));
const pick = z=>({lat:z.lat,lng:z.lng,radiusMeters:z.radiusMeters});

export function mountZone(root,options) {
  const {initial,saved,attempt,language,canEdit,locate,onChange,googleKey,leaflet,tiles}=options;
  const en=language==="en", T=(ar,english)=>en?english:ar, unit=T(" م"," m");
  const distance=n=>n+unit;
  let z=pick(initial),ref=saved&&pick(saved),point=valid(attempt)?attempt:null;
  let origin=point?"attempt":"",history=[],editing=false,closed=false,driver,dragBase;
  let waiting=false,revision=0,satellite=true;
  const block=()=>closed||root.closest("[inert]");
  const action=(id,text,c="")=>`<button type="button" class="dsv2-btn dsv2-btn--sm dsv2-btn--secondary ${c}" data-do="${id}">${text}</button>`;
  const el=id=>root.querySelector('[data-el="'+id+'"]');
  const btn=id=>root.querySelector('[data-do="'+id+'"]');
  const value=(id,text)=>{el(id).textContent=text;};
  const show=(node,yes)=>{node.hidden=!yes;};
  const note=s=>value("note",s);
  // All markup below is constant translation text. Dynamic values use textContent or .value.
  root.innerHTML=`
    <div class="mz-bar">
      <div class="mz-legend"><span class="mz-key" data-el="saved"></span><span class="mz-key mz-draft" data-el="draft"></span></div>
      <div class="mz-row">
        ${action("measure",T("قياس نقطة","Measure"))}
        ${canEdit?action("edit",T("تعديل الحدود","Edit boundary")):""}
        ${action("fit",T("عرض النطاق","Fit zone"))}
        ${action("layer",T("الشوارع","Streets"))}
      </div>
    </div>
    <div class="mz-frame" data-el="frame">
      <div dir="ltr" class="mz-map" data-el="canvas" role="region" aria-label="${T("خريطة نطاق الحضور","Attendance map")}"></div>
      <div class="mz-tools">
        ${action("plus","+")}${action("minus","−")}${action("expand","⛶")}
      </div>
      <div class="mz-hint" data-el="hint"></div>
    </div>
    <div class="mz-warning" role="status" data-el="warning" hidden></div>
    <div class="mz-summary">
      <div><small data-el="target"></small><b data-el="result"></b><small data-el="comparison"></small></div>
      <div><small>${T("المسافة عن المركز","From center")}</small><b data-el="distance"></b></div>
      <div><small>${T("دقة الجهاز","GPS accuracy")}</small><b data-el="accuracy"></b></div>
    </div>
    <div class="mz-row mz-tests">
      ${action("gps",T("اختبر موقعي","Test my position"))}
      ${action("record",T("نقطة البصمة","Punch point"))}
      ${action("clear",T("مسح القياس","Clear point"))}
      <small>${T("القياس يختبر المسافة فقط. الدائرة الزرقاء تبيّن دقة الجهاز.","Distance check only. Blue halo shows GPS accuracy.")}</small>
    </div>
    <div data-el="editor" hidden class="mz-edit">
      <div>
        <div class="mz-row"><strong>${T("نصف القطر","Radius")}</strong>
          ${action("less","−1")}<label class="mz-num"><input class="dsv2-input" inputmode="numeric" aria-label="${T("نصف القطر بالمتر","Radius in metres")}" dir="ltr" data-el="radius" maxlength="4">${unit}</label>${action("more","+1")}
        </div>
        <input aria-label="${T("ضبط نصف القطر","Radius slider")}" dir="ltr" type="range" min="10" max="200" step="1" data-el="range">
        <div class="mz-row">${[25,50,60,70,100,150].map(n=>action("r"+n,distance(n))).join("")}</div>
        <small data-el="delta"></small>
      </div>
      <div>
        <div class="mz-row"><strong>${T("تحريك المركز","Move center")}</strong>${[1,5,10].map(n=>action("s"+n,distance(n))).join("")}</div>
        <div class="mz-row" dir="ltr">${["←","↑","↓","→"].map((arrow,i)=>action("n"+[270,0,180,90][i],arrow,"mz-dir")).join("")}</div>
        <div class="mz-row">${action("mid",T("استخدم وسط الخريطة","Use map center"))}${action("use",T("انقل المركز للنقطة","Center on point"))}</div>
      </div>
      <div class="mz-row mz-all">
        ${action("undo",T("تراجع","Undo"))}${action("reset",T("استرجاع الأصل","Restore original"))}
        <small>${options.preview?T("تجربة محلية فقط. لا تُحفظ التغييرات.","Preview only. Changes are not saved."):T("مسودة فقط حتى تضغط حفظ المنطقة.","Draft only until you choose Save zone.")}</small>
      </div>
    </div>
    <div class="mz-foot">
      <div><small>${T("مركز الدائرة • خط العرض، خط الطول","Center • latitude, longitude")}</small><bdi dir="ltr" data-el="coords"></bdi></div>
      <div class="mz-row">${action("entry",T("إدخال إحداثيات","Coordinates"))}${action("kml",T("تصدير الحدود KML","Export zone KML"))}<a data-el="link" target="_blank" rel="noopener noreferrer">Google Maps ↗</a></div>
    </div>
    <div class="mz-row mz-entry" data-el="entryBox" hidden>
      <input aria-label="${T("خط العرض ثم خط الطول","Latitude, longitude")}" class="dsv2-input" data-el="pair" placeholder="24.43594, 39.67581" dir="ltr">
      ${action("test",T("اختبر النقطة","Test point"))}
      ${action("place",T("اعتماد كمركز","Set center"))}
    </div>
    <div class="mz-note" data-el="note" role="status"></div>`;
  show(btn("record"),valid(attempt));
  show(btn("layer"),false);
  show(btn("expand"),!!root.requestFullscreen);
  for(const [id,title] of Object.entries({
    plus:T("تكبير","Zoom in"),minus:T("تصغير","Zoom out"),expand:T("ملء الشاشة أو الخروج","Toggle fullscreen"),
    n0:T("شمال","North"),n90:T("شرق","East"),n180:T("جنوب","South"),n270:T("غرب","West"),
    less:T("إنقاص متر","Subtract a metre"),more:T("زيادة متر","Add a metre")
  })) {btn(id).title=title;btn(id).setAttribute("aria-label",title);}
  let step=1;
  let rangeStart;
  function fit(withPoint=false){
    const corners=zone=>[0,90,180,270].map(b=>move(zone,b,zone.radiusMeters));
    const points=corners(z);
    if(ref&&metres(z,ref)<Math.max(z.radiusMeters,ref.radiusMeters)*4) points.push(...corners(ref));
    if(withPoint&&point) points.push(point,...corners({...point,radiusMeters:Math.min(point.accuracy||0,500)}));
    driver?.fit(points);
  }
  function describe(p,zone){
    const delta=metres(p,zone)-zone.radiusMeters;
    if(!delta)return T("على الحد • داخل النطاق","On boundary • inside");
    return (delta>0?T("خارج النطاق بـ ","Outside by "):T("داخل النطاق بـ ","Inside by "))+distance(Math.abs(delta));
  }
  function paint(){
    const diff=!same(ref,z);
    show(el("saved"),!!ref);
    if(ref)value("saved",(options.approximate?T("تقريبي  ","Approx.  "):T("المحفوظ  ","Saved  "))+distance(ref.radiusMeters));
    show(el("draft"),diff);
    value("draft",T("المسودة  ","Draft  ")+distance(z.radiusMeters));
    show(el("editor"),editing);
    show(btn("place"),editing);
    btn("measure").setAttribute("aria-pressed",String(!editing));
    btn("edit")?.setAttribute("aria-pressed",String(editing));
    btn("undo").disabled=!history.length;
    btn("reset").disabled=same(z,ref||initial);
    btn("clear").disabled=!point;
    btn("use").disabled=!point||origin==="attempt";
    btn("gps").disabled=waiting;
    btn("gps").textContent=waiting?T("جارٍ التحديد…","Locating…"):T("اختبر موقعي","Test my position");
    const field=el("radius");
    if(document.activeElement!==field) field.value=String(z.radiusMeters);
    if(!rangeStart)el("range").max=String(z.radiusMeters>200?5000:200);
    el("range").value=String(z.radiusMeters);
    for(const r of [25,50,60,70,100,150])btn("r"+r).setAttribute("aria-pressed",String(z.radiusMeters===r));
    for(const s of [1,5,10])btn("s"+s).setAttribute("aria-pressed",String(step===s));
    value("hint",editing?T("اسحب المركز أو مقبض الحافة. النقرة تغيّر المركز.","Drag center or edge. A click moves the center."):T("اضغط على الخريطة لقياس أي نقطة","Click the map to measure a point"));
    value("delta",T("القطر ","Diameter ")+distance(z.radiusMeters*2)+(ref?T("  ·  تحرّك المركز ","  ·  Shift ")+distance(metres(ref,z)):""));
    value("coords",fix(z));
    el("link").href="https://www.google.com/maps/search/?api=1&query="+encodeURIComponent(z.lat+","+z.lng);
    value("target",(origin==="attempt"?T("نقطة البصمة","Punch point"):origin==="gps"?T("موقع جهازك","Your GPS"):T("نقطة الاختبار","Test point"))+(diff?T(" • المسودة"," • Draft"):""));
    value("result",point?describe(point,z):T("لم تُحدَّد نقطة","No point selected"));
    el("result").dataset.kind=!point?"":metres(point,z)<=z.radiusMeters?"inside":"outside";
    value("comparison",point&&diff&&ref?T("المحفوظ: ","Saved: ")+describe(point,ref):"");
    value("distance",point?distance(metres(point,z)):"—");
    value("accuracy",point?.accuracy>0?distance(Math.round(point.accuracy)):"—");
    driver?.paint(z,ref,point,editing&&!block());
  }
  function remember(prev){history.push(pick(prev));if(history.length>60)history.shift();}
  function update(patch,track=true) {
    if(block()||!editing||!canEdit) return;
    const next=pick({...z,...patch});
    if(!valid(next)||Math.abs(next.lat)>85||!Number.isFinite(next.radiusMeters)) return;
    next.radiusMeters=bounded(next.radiusMeters);
    if(same(z,next))return;
    if(track)remember(z);
    z=next;paint();onChange?.({...z});
  }
  function test(p,label,frame=true){
    revision++;waiting=false;point=p;origin=label;paint();
    if(frame)fit(true);
  }
  const callbacks={
    tap(p){if(block())return;note(""); if(editing)update(clean(p));else test(p,"map",false);},
    start(){dragBase=pick(z);},
    drag(p){if(editing)update(valid(p)?{...p,...clean(p)}:p,false);},
    stop(){if(dragBase&&!same(dragBase,z))remember(dragBase);dragBase=null;paint();},
    warn(bad){if(closed)return;show(el("warning"),bad);value("warning",bad?
      T("تعذر تحميل بعض أجزاء الخريطة. تأكد من الاتصال قبل تحديد المبنى.","Some tiles could not load. Check the connection before locating a building."):"");}
  };
  async function open(){
    try {
      if(googleKey){
        const g=await loadGoogle(googleKey,language);
        if(closed)return;
        driver=googleMap(g,el("canvas"),z,callbacks);
        show(btn("layer"),true);
      } else {
        const L=await leaflet();
        if(closed)return;
        driver=leafletMap(L,el("canvas"),z,callbacks,tiles);
      }
      paint();fit(!!point);
    }catch{
      if(!closed)callbacks.warn(true);
    }
  }
  async function click(e){
    const b=e.target.closest("button[data-do]");
    if(!b||block()||b.disabled)return;
    const id=b.dataset.do;
    note("");
    if(id==="measure"||id==="edit"){editing=id==="edit"&&!!canEdit;paint();return;}
    if(id==="fit")fit();
    if(id==="plus"||id==="minus") driver?.zoom(id==="plus"?1:-1);
    if(id==="layer"){
      satellite=!satellite;driver?.satellite?.(satellite);
      b.textContent=satellite?T("الشوارع","Streets"):T("القمر الصناعي","Satellite");
    }
    if(id==="expand"){
      try{if(document.fullscreenElement===root)await document.exitFullscreen();else await root.requestFullscreen();}
      catch{note(T("وضع ملء الشاشة غير مدعوم.","Fullscreen not available."));}
    }
    if(id==="clear")test(null,"",false);
    if(id==="record"&&valid(attempt))test(attempt,"attempt");
    if(id==="entry"){
      el("entryBox").hidden=!el("entryBox").hidden;
      if(!el("entryBox").hidden){el("pair").value=fix(z);el("pair").select();}
    }
    if(id==="test"||id==="place"){
      const [lat,lng,...rest]=digits(el("pair").value.trim()).split(/\s*[,،;]\s*|\s+/).map(num);
      if(rest.length||!valid({lat,lng})||Math.abs(lat)>85)return note(T("راجع الإحداثيات. اكتب خط العرض ثم خط الطول.","Check coordinates. Enter latitude then longitude."));
      if(id==="test")test({lat,lng},"map");else{update({lat,lng});fit();}
    }
    if(id==="gps"){
      const rev=++revision;
      waiting=true;paint();
      try{
        const pos=await locate();
        if(rev!==revision||closed)return;
        if(!valid(pos))throw new Error();
        test(pos,"gps");
      }catch{
        if(rev===revision&&!closed){waiting=false;paint();note(T("تعذر تحديد الموقع. تحقق من إذن الموقع واتصال الجهاز.","Location unavailable. Check permissions and connection."));}
      }
    }
    if(id==="kml"){
      const label=(same(z,ref)?(options.approximate?T("تقريبي • ","Approx. • "):T("محفوظ • ","Saved • ")):T("مسودة • ","Draft • "))+(options.name||"MALIKAT");
      const file=URL.createObjectURL(new Blob([kml(z,label)],{type:"application/vnd.google-earth.kml+xml"}));
      const a=document.createElement("a");a.href=file;
      a.download="Malikat-"+(same(z,ref)?"zone":"draft")+"-"+z.radiusMeters+"m.kml";a.click();
      setTimeout(()=>URL.revokeObjectURL(file),10000);
    }
    if(!editing||!canEdit||block())return;
    if(id==="undo"&&history.length){update(history.pop(),false);fit();}
    if(id==="reset"){update(pick(ref||initial));fit();}
    if(id==="mid"&&driver)update(clean(driver.middle()));
    if(id==="use"&&point&&origin!=="attempt"){update(clean(point));fit();}
    if(/^r\d+$/.test(id)){update({radiusMeters:Number(id.slice(1))});fit();}
    if(/^s\d+$/.test(id)){step=Number(id.slice(1));paint();}
    if(/^n\d+$/.test(id))update(clean(move(z,Number(id.slice(1)),step)));
    if(id==="less"||id==="more")update({radiusMeters:z.radiusMeters+(id==="less"?-1:1)});
  }
  const field=el("radius"),range=el("range");
  field.onkeydown=e=> {if(e.key==="Enter"){e.preventDefault();field.blur();}};
  field.onblur=()=>{
    const n=num(field.value);
    if(!Number.isInteger(n)||n<10||n>5000)note(T("أدخل عددًا صحيحًا من 10 إلى 5000 متر.","Enter a whole number from 10 to 5000 metres."));
    else if(n!==z.radiusMeters){note("");update({radiusMeters:n});fit();}
    field.value=String(z.radiusMeters);
  };
  range.oninput=()=>{ rangeStart ||= pick(z); update({radiusMeters:Number(range.value)},false); };
  range.onchange=()=>{if(rangeStart&&!same(rangeStart,z))remember(rangeStart);rangeStart=null;paint();fit();};
  const resize=new ResizeObserver(()=>driver?.resize());
  resize.observe(el("canvas"));
  root.addEventListener("click",click);
  paint();void open();
  return ()=>{
    closed=true;revision++;root.removeEventListener("click",click);resize.disconnect();driver?.cleanup();root.replaceChildren();
  };
}

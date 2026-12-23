import {move,metres,same,outline} from "./geo.mjs";

// Each map owns its overlays: there are no screen-sized approximations.
const green="#116744", blue="#1959bc", copper="#a55b00", wine="#851839";
const coord = p => ({lat:p.lat,lng:p.lng});
export function leafletMap(L, host, initial, callbacks, source) {
  const map = L.map(host, {zoomSnap:.25,zoomDelta:.5,maxZoom:22,minZoom:2,
    attributionControl:true,zoomControl:false,doubleClickZoom:false,
    zoomAnimation:false, inertia:false, scrollWheelZoom:true}).setView(initial,18);
  map.attributionControl.setPrefix(false);
  L.control.scale({imperial:false, maxWidth:76, position:"bottomleft"}).addTo(map);
  const tiles = L.tileLayer(source?.url || "https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
    maxNativeZoom:source?.maxNativeZoom || 19,maxZoom:22,
    attribution:source?.attribution || '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap</a>'
  });
  let bad=0;
  tiles.on("loading",()=> {bad=0;});
  tiles.on("tileerror",()=> {bad++;callbacks.warn(true);});
  tiles.on("load",()=>callbacks.warn(bad>0));
  tiles.addTo(map);
  const paint = (color,extra) => ({color,weight:3,fillColor:color,fillOpacity:.11,interactive:false,smoothFactor:0,...extra});
  const ref=L.polygon([],paint(green,{dashArray:"7 6",fillOpacity:.035})).addTo(map);
  const boundary=L.polygon([],paint(green)).addTo(map);
  const baseDot=L.circleMarker(initial,paint(green,{radius:5,weight:2,fillOpacity:1}));
  const acc=L.circle(initial,paint(blue,{weight:1.6,fillOpacity:.075,dashArray:"4 4",radius:1}));
  const line=L.polyline([], {interactive:false,color:wine,weight:2,dashArray:"5 4"}).addTo(map);
  const probe=L.circleMarker(initial,paint(wine,{weight:3,fillOpacity:1,color:"white",radius:7}));
  const icon=kind=>L.divIcon({className:"mz-marker mz-"+kind,iconSize:[32,32],iconAnchor:[16,16]});
  const center=L.marker(initial,{icon:icon("center"),keyboard:false,draggable:true,zIndexOffset:100}).addTo(map);
  const edge=L.marker(initial,{icon:icon("edge"),keyboard:false,draggable:true,zIndexOffset:110});
  let current=initial, editable=false, dragging=null;
  map.on("click", e=>callbacks.tap(coord(e.latlng)));
  for(const m of [center,edge]){
    m.on("dragstart",()=> {dragging=m; callbacks.start();});
    m.on("drag",()=> {
      if(!editable) return;
      const p=coord(m.getLatLng());
      callbacks.drag(m===center?p:{radiusMeters:metres(p,current)});
    });
    m.on("dragend",()=> {dragging=null;callbacks.stop();});
  }
  const show=(item,on)=> {
    if(on && !map.hasLayer(item)) item.addTo(map);
    if(!on && map.hasLayer(item)) map.removeLayer(item);
  };
  return {
    paint(zone,saved,point,edit) {
      const diff=saved&&!same(saved,zone);
      current=zone;
      editable=edit;
      ref.setLatLngs(diff?outline(saved):[]);
      if(diff) baseDot.setLatLng(saved);
      show(baseDot,diff);
      boundary.setLatLngs(outline(zone)).setStyle(paint(diff||!saved?copper:green));
      if (dragging!==center) center.setLatLng(zone);
      if(edit) center.dragging.enable(); else center.dragging.disable();
      center.getElement()?.classList.toggle("mz-fixed",!edit);
      if(dragging!==edge) edge.setLatLng(move(zone,90,zone.radiusMeters));
      show(edge,edit);
      if(point){
        probe.setLatLng(point);
        acc.setLatLng(point).setRadius(point.accuracy || 1);
      }
      line.setLatLngs(point?[zone,point]:[]);
      show(probe,!!point);
      show(acc,!!point&&point.accuracy>0);
      host.classList.toggle("mz-picking",edit);
    },
    fit(points){map.fitBounds(L.latLngBounds(points),{padding:[40,48],animate:false,maxZoom:21});},
    middle(){return coord(map.getCenter());},
    zoom(by){map.setZoom(map.getZoom()+by,{animate:false});},
    resize(){map.invalidateSize({animate:false});},
    cleanup(){map.remove();}
  };
}

let pending;
export async function loadGoogle(key,language) {
  if(window.google?.maps?.Circle) return window.google.maps;
  if(!pending) pending = new Promise((resolve,reject)=>{
    const script=document.createElement("script");
    const cb="__malikatMapLoad"+Date.now();
    const end=ok=>{
      clearTimeout(timer);
      delete window[cb];
      if(ok&&window.google?.maps?.Circle) resolve(window.google.maps);
      else { script.remove();pending=undefined;reject(new Error("maps_unavailable")); }
    };
    const timer=setTimeout(()=>end(false),18000);
    window[cb]=()=>end(true);
    const params=new URLSearchParams({key,callback:cb,language,region:"SA",loading:"async",v:"quarterly"});
    script.src="https://maps.googleapis.com/maps/api/js?"+params;
    script.onerror=()=>end(false);
    script.async=true;
    document.head.appendChild(script);
  });
  return pending;
}
export function googleMap(g,host,initial,callbacks){
  const map=new g.Map(host, {center:coord(initial),zoom:18,tilt:0,heading:0,gestureHandling:"greedy",
    clickableIcons:false,disableDefaultUI:true,scaleControl:true,keyboardShortcuts:true,
    mapTypeId:"hybrid",disableDoubleClickZoom:true,rotateControl:false});
  const disk=(strokeColor,fillOpacity,extra={})=>new g.Circle({
    map,center:coord(initial),radius:1,strokeColor,strokeWeight:2.5,fillColor:strokeColor,
    fillOpacity,clickable:false,visible:false,...extra
  });
  const ref=disk(green,.05), shape=disk(green,.12,{visible:true,zIndex:2});
  const acc=disk(blue,.10,{strokeWeight:1.5});
  const dot=color=>new g.Polyline({map,clickable:false,strokeOpacity:0,zIndex:4,
    icons:[{icon:{path:g.SymbolPath.CIRCLE,scale:6,strokeWeight:2,strokeColor:"#fff",strokeOpacity:1,fillColor:color,fillOpacity:1},offset:"0%"}]});
  const center=dot(green),probe=dot(wine);
  const line=new g.Polyline({map,clickable:false,strokeColor:wine,strokeWeight:2,zIndex:3});
  const point=(overlay,p)=>overlay.setPath(p?[coord(p),move(p,0,.2)]:[]);
  let quiet=false,edit=false,queued=0;
  const from=p=>({lat:p.lat(),lng:p.lng()});
  const handlers=[
    map.addListener("click",e=>{if(e.latLng)callbacks.tap(from(e.latLng));}),
    shape.addListener("click",e=>{if(e.latLng)callbacks.tap(from(e.latLng));}),
  ];
  const track=()=>{
    if(quiet||!edit) return;
    if(!queued) callbacks.start();
    clearTimeout(queued);
    queued=setTimeout(()=>{queued=0;callbacks.stop();},220);
    callbacks.drag({...from(shape.getCenter()),radiusMeters:shape.getRadius()});
  };
  handlers.push(shape.addListener("radius_changed",track),shape.addListener("center_changed",track));
  return {
    satellite(on){ map.setMapTypeId(on?"hybrid":"roadmap");map.setTilt(0); },
    paint(z,saved,p,editing){
      quiet=true;
      try {
        const diff=!!saved&&!same(z,saved);
        edit=editing;
        if (diff) ref.setOptions({center:coord(saved),radius:saved.radiusMeters});
        ref.setVisible(diff);
        const color=diff||!saved?copper:green;
        shape.setOptions({strokeColor:color,fillColor:color});
        if(!queued || !edit) {
          shape.setCenter(coord(z));
          shape.setRadius(z.radiusMeters);
          if(shape.getEditable()!==edit) shape.setOptions({editable:edit,draggable:edit,clickable:edit});
        }
        point(center,editing?null:z);
        point(probe,p);
        line.setPath(p?[coord(z),coord(p)]:[]);
        if(p?.accuracy>0) acc.setOptions({center:coord(p),radius:p.accuracy});
        acc.setVisible(!!p&&p.accuracy>0);
      } finally {quiet=false;}
    },
    fit(points){const b=new g.LatLngBounds();points.forEach(p=>b.extend(coord(p)));map.fitBounds(b,44);},
    middle(){return from(map.getCenter());},
    zoom(by){map.setZoom(Math.max(2,Math.min(22,map.getZoom()+by)));},
    resize(){g.event.trigger(map,"resize");},
    cleanup(){
      clearTimeout(queued);
      handlers.forEach(h=>h.remove());
      [shape,ref,acc,center,line,probe].forEach(x=>x.setMap(null));
      g.event.clearInstanceListeners(map);
      host.replaceChildren();
    }
  };
}

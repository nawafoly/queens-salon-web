import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { metres, move, outline, same, valid, kml } from "../src/pages/settings/zoneMap/geo.mjs";

const z={lat:24.43,lng:39.67,radiusMeters:50};
test("Radius is a ground distance in metres, independent of screen dimensions",()=>{
  for(const radiusMeters of [10,25,50,70,100,1000,5000]){
    const ring=outline({...z,radiusMeters});
    assert.equal(ring.length,181);
    assert.deepEqual(ring[0],ring.at(-1));
    for(const p of ring)assert.equal(metres(z,p),radiusMeters);
  }
});
test("50 m is inside and 55 m is outside even when the phone reports 28 m accuracy",()=>{
  const p={...move(z,45,55),accuracy:28};
  assert.equal(metres(z,p)-z.radiusMeters,5);
  assert.equal(metres(z,move(z,0,50)),50);
  assert.equal(metres(z,move(z,180,50.49)),50);
  assert.equal(metres(z,move(z,270,50.51)),51);
  assert.equal(metres(z,z),0);
});
test("One-metre nudges and diagonal distances match the worker",async()=>{
  const {calculateDistanceMeters}=await import("./attendance-worker.js");
  for(const a of [0,30,90,180,225,270,357]){
    for(const d of [1,5,10,49.51,50,50.49,50.51,55,70,150,3000,5000]){
      const p=move(z,a,d);
      assert.equal(metres(p,z),calculateDistanceMeters(p,z));
    }
  }
});
test("No false branch equality and no null readings mapped to zero",()=>{
  assert.ok(same(z,{...z}));
  assert.ok(!same(z,{...z,lng:z.lng+.0000001}));
  assert.ok(!same(z,{...z,radiusMeters:70}));
  assert.ok(!valid({lat:null,lng:null}));
  assert.ok(!valid({lat:91,lng:4}));
  assert.throws(()=>metres(z,{}));
});
test("KML contains only the selected zone and does not inject markup",()=>{
  const xml=kml({...z,employeeId:"redacted",location:"never-exported"},"A&B </name>");
  assert.doesNotMatch(xml,/redacted|never-exported|A&B/);
  assert.match(xml,/A&#38;B &#60;\/name&#62;/);
  assert.ok(xml.includes("39.670000000,24.430000000,0"));
});
test("Viewer has no persistence calls; policy save does not save or delete zones",()=>{
  const read=f=>readFileSync(new URL(f,import.meta.url),"utf8");
  const view=read("../src/pages/settings/zoneMap/viewer.mjs");
  const page=read("../src/pages/settings/SettingsAttendance.tsx");
  assert.doesNotMatch(view,/localStorage|sessionStorage|fetch\(|\.saveRemote|upsertWorkZone/);
  assert.doesNotMatch(page,/<iframe|visibleRadiusSize|moveDraftByPixels/);
  assert.match(view,/let .*editing=false/);
  assert.match(view,/!editing\|\|!canEdit/);
  assert.match(page,/fresh\.ipRestricted/);
  assert.doesNotMatch(page.split("const saveSettings =")[1].split("const submitZone")[0],/upsertWorkZone|deleteWorkZone|saveWorkZone/);
});
test("Worker rules remain independent of the local preview",async()=>{
  const {evaluateLocationDecision,evaluateAttendanceZones}=await import("./attendance-worker.js");
  const decide=(d,accuracy,ip=null)=>{
    const location={...move(z,90,d),accuracy};
    const zoneCheck=evaluateAttendanceZones(location,[{center:z,radiusMeters:50,officeIp:ip}]);
    assert.equal(zoneCheck.withinZone,metres(z,location)<=50);
    return evaluateLocationDecision({location,zoneCheck});
  };
  assert.equal(decide(55,28).rejectionReason,"outside_zone");
  assert.equal(decide(50,28).result,"allowed");
  assert.equal(decide(50,240).rejectionReason,"poor_accuracy");
  assert.equal(decide(50,28,"192.0.2.2").rejectionReason,"office_ip_unavailable");
});

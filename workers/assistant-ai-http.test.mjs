import test from 'node:test';
import assert from 'node:assert/strict';
import {handleAssistantAI, AssistantAIQuota} from './core/assistant-ai-http.js';
const req=(body={synthetic:true,text:'اختبار'},token='qa')=>new Request('https://test/api/core/assistant-ai/interpret',{method:'POST',headers:{Authorization:`Bearer ${token}`},body:JSON.stringify(body)});
const env={SALON_ID:'staging',ASSISTANT_AI_QA_ENABLED:'true',ASSISTANT_AI_QA_TOKEN:'qa',GEMINI_API_KEY:'fake',ASSISTANT_AI_QUOTA:{idFromName:x=>x,get:()=>({fetch:async()=>new Response('{}')})}};
const never=()=>assert.fail('unexpected upstream');
test('disabled by default and outside staging',async()=>{for(const overrides of [{ASSISTANT_AI_QA_ENABLED:'false'},{SALON_ID:'main'},{ASSISTANT_AI_QUOTA:undefined}]) assert.equal((await handleAssistantAI(req(),{...env,...overrides},never)).status,404);});
test('requires private token',async()=>assert.equal((await handleAssistantAI(req(undefined,'wrong'),env,never)).status,401));
test('requires synthetic flag',async()=>assert.equal((await handleAssistantAI(req({text:'test'}),env,never)).status,400));
test('returns validated interpretation',async()=>{const r=await handleAssistantAI(req(),env,async(e,t)=>{assert.equal(e.GEMINI_MODEL,'gemini-3.1-flash-lite');assert.equal(t,'اختبار');return {intents:['price']};});assert.equal(r.status,200);assert.deepEqual((await r.json()).data,{intents:['price']});});
test('quota rejection skips upstream',async()=>{const r=await handleAssistantAI(req(),{...env,ASSISTANT_AI_QUOTA:{idFromName:x=>x,get:()=>({fetch:async()=>new Response('',{status:429})})}},never);assert.equal(r.status,429);assert.equal((await r.json()).fallback,'v2');});
test('upstream failure returns fallback',async()=>assert.equal((await handleAssistantAI(req(),env,async()=>null)).status,503));
test('persistent quota rejects thirteenth request',async()=>{const m=new Map();const q=new AssistantAIQuota({storage:{transaction:fn=>fn({get:k=>m.get(k),put:(k,v)=>m.set(k,v)})}});for(let i=0;i<13;i++)assert.equal((await q.fetch(new Request('https://quota.internal/reserve',{method:'POST'}))).status,i<12?200:429);});
test('context passed to interpreter with UTF-8 response',async()=>{
 const history=[{role:'user',text:'ابي صبغة'}];
 const r=await handleAssistantAI(req({synthetic:true,text:'بكم',history}),env,async(e,t,f,d,h)=>{assert.deepEqual(h,history);return {intents:['price'],service:'صبغة'};});
 assert.equal(r.status,200);assert.match(r.headers.get('Content-Type'),/charset=utf-8/);assert.equal((await r.json()).data.service,'صبغة');
});
test('invalid context rejected before quota',async()=>{
 const r=await handleAssistantAI(req({synthetic:true,text:'test',history:[{role:'system',text:'x'}]}),{...env,ASSISTANT_AI_QUOTA:{idFromName:never}},never);assert.equal(r.status,400);
});

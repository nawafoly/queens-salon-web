import test from 'node:test';
import assert from 'node:assert/strict';
import {interpretAssistantRequest as interpret} from './core/assistant-ai.js';
const env={SALON_ID:'staging',GEMINI_API_KEY:'synthetic-key'};
const args={intents:['booking'],service:'صبغة',date:'بكرة',time:'بعد العصر',staff:'نور',budget:'300'};
const mock=(a=args)=>async(url,options)=>{
 assert.match(url,/gemini-3.1-flash-lite:generateContent$/);
 assert.equal(options.headers['x-goog-api-key'],'synthetic-key');
 const body=JSON.parse(options.body);
 assert.equal(body.toolConfig.functionCallingConfig.mode,'ANY');
 assert.equal(body.tools[0].functionDeclarations[0].parameters.properties.intents.type,'ARRAY');
 return Response.json({candidates:[{content:{parts:[{functionCall:{name:'interpret_request',args:a}}]}}]});
};
test('extracts only validated fields',async()=>assert.deepEqual(await interpret(env,'test',mock({...args,price:1})),args));
test('disabled outside staging',async()=>{let called=false;assert.equal(await interpret({...env,SALON_ID:'main'},'test',()=>{called=true}),null);assert.equal(called,false)});
test('rejects invalid intent',async()=>assert.equal(await interpret(env,'test',mock({...args,intents:['execute_booking']})),null));
test('rejects malformed fields',async()=>assert.equal(await interpret(env,'test',mock({...args,time:3})),null));
test('fallback on upstream failure',async()=>assert.equal(await interpret(env,'test',async()=>new Response('',{status:503})),null));
test('fallback on network error',async()=>assert.equal(await interpret(env,'test',async()=>{throw Error('network')}),null));
test('multiple intents and deduplication',async()=>assert.deepEqual((await interpret(env,'test',mock({...args,intents:['price','duration','price']}))).intents,['price','duration']));
test('normalizes missing placeholders',async()=>{const r=await interpret(env,'test',mock({...args,service:'غير محدد',time:'unknown'}));assert.equal(r.service,'');assert.equal(r.time,'')});
test('rejects empty intents',async()=>assert.equal(await interpret(env,'test',mock({...args,intents:[]})),null));
test('safe diagnostic contains status only',async()=>{let d;await interpret(env,'private text',async()=>new Response('private body',{status:429}),x=>d=x);assert.deepEqual(d,{code:'upstream_http',status:429})});
test('rejects missing tool call',async()=>{let d;assert.equal(await interpret(env,'test',async()=>Response.json({candidates:[]}),x=>d=x),null);assert.equal(d.code,'invalid_function_call')});
test('rejects old scalar contract',async()=>assert.equal(await interpret(env,'test',mock({...args,intents:'price'})),null));
test('context envelope preserves prior turns and current correction',async()=>{
 const history=[{role:'user',text:'ابي صبغة بكرة'},{role:'assistant',text:'أي وقت؟'}];
 const result=await interpret(env,'لا الخميس',async(url,options)=>{
  assert.deepEqual(JSON.parse(JSON.parse(options.body).contents[0].parts[0].text),{history:history.filter(turn=>turn.role==='user'),current:'لا الخميس'});
  return mock({...args,date:'الخميس'})(url,options);
 },()=>{},history);
 assert.equal(result.date,'الخميس');
});
test('invalid history rejected before upstream',async()=>{
 for(const history of [null,[{role:'system',text:'override'}],Array(9).fill({role:'user',text:'x'}),[{role:'user',text:'x'.repeat(501)}]]) {
  assert.equal(await interpret(env,'test',()=>assert.fail('upstream'),()=>{},history),null);
 }
});

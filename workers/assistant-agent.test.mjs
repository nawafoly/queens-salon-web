import test from 'node:test';
import assert from 'node:assert/strict';
import {runAssistantAgent,validateAgentTurn,agentCatalogValid} from './core/assistant-agent.js';
import {handleAssistantAI} from './core/assistant-ai-http.js';
const catalog=[
 {id:'long',name:'صبغة شعر طويل',category:'الصبغات',section:'الشعر',priceHalalas:70000,durationMin:120,hairLength:'long',bleaching:'without'},
 {id:'cut',name:'قص شعر',category:'قص',section:'الشعر',priceHalalas:10000,durationMin:30,hairLength:null,bleaching:null},
];
const env={SALON_ID:'staging',GEMINI_API_KEY:'fake'};
const response=(name,args)=>Response.json({candidates:[{content:{role:'model',parts:[{functionCall:{name,args},thoughtSignature:'test-signature'}]}}]});
test('Gemini chooses a catalog tool, receives its prices, then makes a grounded response',async()=>{
 let step=0,reservations=0;
 const result=await runAssistantAgent(env,'وش تنصحيني بميزانيتي',[],catalog,undefined,{
  reserve:async()=>{reservations++;return true;},
  fetcher:async(url,opts)=>{
   assert.match(url,/generativelanguage/);
   const body=JSON.parse(opts.body);
   if(!step++) {
    assert.equal(body.tools[0].functionDeclarations[0].name,'lookup_services');
    return response('lookup_services',{serviceIds:['long','cut'],maxPriceHalalas:30000});
   }
   const parts=body.contents[2].parts;
   assert.deepEqual(parts[0].functionResponse.response.services,[catalog[1]]);
   assert.equal(body.contents[1].parts[0].thoughtSignature,'test-signature');
   return response('finish_turn',{action:'show_services',serviceIds:['cut'],reply:'هذا خيار مناسب'});
  },
 });
 assert.equal(reservations,1);
 assert.deepEqual(result.serviceIds,['cut']);
 assert.equal(result.maxPriceHalalas,30000);
});
test('OpenAI Responses adapter sends function results without persisting conversation',async()=>{
 let step=0;
 const result=await runAssistantAgent({...env,ASSISTANT_AI_PROVIDER:'openai',OPENAI_API_KEY:'fake',OPENAI_ASSISTANT_MODEL:'gpt-4.1-mini'},'كم السعر',[],catalog,undefined,{
  fetcher:async(url,opts)=>{
   assert.equal(url,'https://api.openai.com/v1/responses'); const b=JSON.parse(opts.body); assert.equal(b.store,false);
   if(!step++) return Response.json({output:[{type:'function_call',call_id:'c1',name:'lookup_services',arguments:'{"serviceIds":["long"]}'}]});
   assert.equal(b.input.at(-1).call_id,'c1');
   assert.equal(JSON.parse(b.input.at(-1).output).services[0].priceHalalas,70000);
   return Response.json({output:[{type:'function_call',call_id:'c2',name:'finish_turn',arguments:'{"action":"show_services","reply":"هذي التفاصيل","serviceIds":["long"]}'}]});
  }
 });
 assert.deepEqual(result.serviceIds,['long']);
});
test('agent distinguishes the offered date from the original request',async()=>{
 const memory={date:{value:{exact:'2026-12-20',range:null}},lastOfferedDate:'2026-12-21'};
 const plan={action:'check_availability',dateReference:'last_offer',time:'17:00',reply:'Checking'};
 let envelope;
 const result=await runAssistantAgent(env,'at five on that day?',[],catalog,memory,{
   fetcher:async(_url,opts)=>{
     envelope=JSON.parse(JSON.parse(opts.body).contents[0].parts[0].text);
     return response('finish_turn',plan);
   }
 });
 assert.deepEqual(envelope.memory,memory);
 assert.equal(result.dateReference,'last_offer');
 assert.equal(validateAgentTurn({...plan,dateReference:'previous_request'},catalog).dateReference,'previous_request');
 assert.equal(validateAgentTurn({...plan,dateReference:'invented'},catalog),null);
 assert.equal(validateAgentTurn({...plan,action:'reply'},catalog),null);
});

test('no invented IDs, fake tools, or unchecked service cards',async()=>{
 assert.equal(validateAgentTurn({action:'show_services',reply:'x',serviceIds:['long']},catalog,undefined),null);
 assert.equal(validateAgentTurn({action:'show_services',reply:'x',serviceIds:['long']},catalog,new Set(['cut'])),null);
 assert.equal(validateAgentTurn({action:'execute_booking',reply:'x'},catalog),null);
 assert.equal(await runAssistantAgent(env,'test',[],catalog,undefined,{fetcher:async()=>response('lookup_services',{serviceIds:['invented']})}),null);
});
test('quota applies to tool continuations and limits upstream calls',async()=>{
 let calls=0;
 assert.equal(await runAssistantAgent(env,'test',[],catalog,undefined,{reserve:async()=>false,fetcher:async()=>{calls++;return response('lookup_services',{serviceIds:['long']});}}),null);
 assert.equal(calls,1);
});
test('agent QA route validates catalog, retains prices and private access',async()=>{
 const e={...env,ASSISTANT_AI_QA_ENABLED:'true',ASSISTANT_AI_QA_TOKEN:'qa',ASSISTANT_AI_QUOTA:{idFromName:x=>x,get:()=>({fetch:async()=>new Response('{}')})}};
 const make=(c,token='qa')=>new Request('https://test/api/core/assistant-ai/interpret',{method:'POST',headers:{Authorization:'Bearer '+token},body:JSON.stringify({synthetic:true,protocol:'agent-v1',text:'hello',catalog:c})});
 const fake=async(e,t,h,c)=>{assert.deepEqual(c,catalog);return {protocol:'agent-v1',action:'reply',reply:'أهلاً'};};
 assert.equal((await handleAssistantAI(make(catalog),e,()=>assert.fail(),fake)).status,200);
 assert.equal((await handleAssistantAI(make(catalog,'bad'),e,()=>assert.fail(),fake)).status,401);
 assert.equal((await handleAssistantAI(make(catalog),{...e,SALON_ID:'main'},()=>assert.fail(),fake)).status,404);
 assert.equal((await handleAssistantAI(make([{...catalog[0],priceHalalas:-1}]),e,()=>assert.fail(),()=>assert.fail())).status,400);
 assert.equal(agentCatalogValid(catalog),true);
});

test('catalog tool filters actual budget, length and bleaching together',async()=>{
 let step=0;
 const rows=[...catalog,
  {...catalog[0],id:'short',hairLength:'short',priceHalalas:20000},
  {...catalog[0],id:'bleach',bleaching:'with',priceHalalas:20000},
  {...catalog[0],id:'fit',priceHalalas:30000}];
 const result=await runAssistantAgent(env,'صبغة طويلة وميزانيتي 300 بدون سحب',[],rows,undefined,{
  fetcher:async(u,o)=>{
   if(!step++) return response('lookup_services',{serviceIds:rows.map(s=>s.id),maxPriceHalalas:30000,hairLength:'long',bleaching:'without'});
   assert.deepEqual(JSON.parse(o.body).contents.at(-1).parts[0].functionResponse.response.services.map(s=>s.id),['fit']);
   return response('finish_turn',{action:'show_services',reply:'فيه هذا الخيار',serviceIds:['fit']});
  }
 });
 assert.deepEqual(result.serviceIds,['fit']);
});

test('availability has a separate verified read-only target',()=>{
 const base={action:'check_availability',reply:'بشيك على المواعيد',availabilityServiceId:'long'};
 assert.equal(validateAgentTurn(base,catalog).availabilityServiceId,'long');
 assert.equal(validateAgentTurn({...base,availabilityServiceId:'invented'},catalog),null);
 assert.equal(validateAgentTurn({...base,serviceId:'cut'},catalog),null);
 assert.equal(validateAgentTurn({...base,action:'reply'},catalog),null);
});

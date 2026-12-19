import test from 'node:test';
import assert from 'node:assert/strict';
import {validAssistantMemory} from './core/assistant-ai-memory.js';
import {interpretAssistantRequest} from './core/assistant-ai.js';
import {handleAssistantAI} from './core/assistant-ai-http.js';

const unknown = () => ({
  status:'unknown',source:'unknown',value:null
});

const explicit = value => ({
  status:'provided',source:'explicit',value
});

function memory() {
  return {
    topic:'booking',
    intent:'refine',
    language:explicit('ar'),
    budget:explicit(30000),
    requestedService:explicit({
      serviceId:'service-1',
      label:'Hair color'
    }),
    candidateServiceIds:['service-1'],
    hairLength:explicit('very_short'),
    bleaching:explicit('without'),
    date:explicit({exact:'2027-01-10',range:null}),
    time:explicit({exact:null,period:'afternoon'}),
    staff:unknown(),
    recommendationPreferences:explicit(['lower_price']),
    pendingClarification:{kind:'staff'}
  };
}

test('accepts valid structured memory',()=>{
  assert.equal(validAssistantMemory(memory()),true);
});

test('offered date is optional, calendar-validated and grants no consent',()=>{
  const valid={...memory(),lastOfferedDate:'2027-01-11'};
  assert.equal(validAssistantMemory(valid),true);
  assert.equal(validAssistantMemory({...valid,consent:true}),false);
  for(const lastOfferedDate of [null,{},'2027-02-30','tomorrow']) {
    assert.equal(validAssistantMemory({...valid,lastOfferedDate}),false);
  }
});

test('preserves backward compatibility without memory',()=>{
  assert.equal(validAssistantMemory(undefined),true);
});

test('rejects malformed memory and additional fields',()=>{
  for(const value of [
    null,
    [],
    {},
    {...memory(),consent:{action:'booking_review'}},
    {...memory(),customerPhone:'synthetic'}
  ]) {
    assert.equal(validAssistantMemory(value),false);
  }
});

test('rejects invalid preference values',()=>{
  for(const value of [
    {...memory(),budget:explicit(-100)},
    {...memory(),budget:explicit(300.5)},
    {...memory(),hairLength:explicit('invalid')},
    {...memory(),date:explicit({exact:'2027-02-30',range:null})},
    {...memory(),time:explicit({exact:'25:00',period:null})},
    {...memory(),candidateServiceIds:Array(41).fill('service-1')}
  ]) {
    assert.equal(validAssistantMemory(value),false);
  }
});

test('preserves explicitly cleared preferences',()=>{
  const value=memory();
  value.budget={
    status:'cleared',source:'explicit',value:null
  };
  assert.equal(validAssistantMemory(value),true);
  value.budget.source='inferred';
  assert.equal(validAssistantMemory(value),false);
});

test('rejects internal staff identifiers',()=>{
  const value=memory();
  value.staff=explicit({
    staffId:'private-id',
    name:'Synthetic staff'
  });
  assert.equal(validAssistantMemory(value),false);
});

test('structured memory reaches Gemini request envelope',async()=>{
  const value=memory();
  let called=false;

  const result=await interpretAssistantRequest(
    {SALON_ID:'staging',GEMINI_API_KEY:'synthetic'},
    'test',
    async(url,options)=>{
      called=true;
      const body=JSON.parse(options.body);
      const envelope=JSON.parse(body.contents[0].parts[0].text);

      assert.deepEqual(envelope.memory,value);

      return Response.json({
        candidates:[{content:{parts:[{
          functionCall:{
            name:'interpret_request',
            args:{
              intents:['booking'],
              service:'',date:'',time:'',staff:'',budget:'',
              hairLength:'very_short'
            }
          }
        }]}}]
      });
    },
    ()=>{},[],[],value
  );

  assert.equal(called,true);
  assert.equal(result.hairLength,'very_short');
});

test('invalid memory is rejected before Gemini request',async()=>{
  let called=false;
  let diagnostic;

  const result=await interpretAssistantRequest(
    {SALON_ID:'staging',GEMINI_API_KEY:'synthetic'},
    'test',
    async()=>{called=true;},
    value=>diagnostic=value,
    [],[],{}
  );

  assert.equal(result,null);
  assert.equal(called,false);
  assert.equal(diagnostic.code,'invalid_memory');
});

const env={
  SALON_ID:'staging',
  ASSISTANT_AI_QA_ENABLED:'true',
  ASSISTANT_AI_QA_TOKEN:'qa',
  GEMINI_API_KEY:'synthetic',
  ASSISTANT_AI_QUOTA:{
    idFromName:x=>x,
    get:()=>({fetch:async()=>new Response('{}')})
  }
};

const request=value=>new Request(
  'https://test/api/core/assistant-ai/interpret',
  {
    method:'POST',
    headers:{Authorization:'Bearer qa'},
    body:JSON.stringify({
      synthetic:true,text:'test',memory:value
    })
  }
);

test('HTTP handler forwards validated memory',async()=>{
  const value=memory();
  let received;

  const response=await handleAssistantAI(
    request(value),env,
    async(e,t,f,d,h,c,m)=>{
      received=m;
      return {intents:['booking']};
    }
  );

  assert.equal(response.status,200);
  assert.deepEqual(received,value);
});

test('HTTP rejects invalid memory before quota reservation',async()=>{
  let quotaCalled=false;
  let upstreamCalled=false;

  const response=await handleAssistantAI(
    request({...memory(),consent:true}),
    {
      ...env,
      ASSISTANT_AI_QUOTA:{
        idFromName:()=>{quotaCalled=true;}
      }
    },
    async()=>{upstreamCalled=true;}
  );

  assert.equal(response.status,400);
  assert.equal(quotaCalled,false);
  assert.equal(upstreamCalled,false);
});
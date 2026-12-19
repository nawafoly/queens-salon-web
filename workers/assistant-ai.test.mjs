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
  assert.deepEqual(JSON.parse(JSON.parse(options.body).contents[0].parts[0].text),{history:history,current:'لا الخميس',catalog:[]});
  return mock({...args,date:'الخميس'})(url,options);
 },()=>{},history);
 assert.equal(result.date,'الخميس');
});
test('invalid history rejected before upstream',async()=>{
 for(const history of [null,[{role:'system',text:'override'}],Array(9).fill({role:'user',text:'x'}),[{role:'user',text:'x'.repeat(501)}]]) {
  assert.equal(await interpret(env,'test',()=>assert.fail('upstream'),()=>{},history),null);
 }
});


test('preserves assistant questions in conversation context', async()=>{
 const history=[
  {role:'user',text:'ابي خدمة للشعر'},
  {role:'assistant',text:'تبغين تغيرين لونه؟'}
 ];
 let envelope;
 const result=await interpret(env,'ايه',async(url,options)=>{
  envelope=JSON.parse(JSON.parse(options.body).contents[0].parts[0].text);
  return mock({
   intents:['other'],
   service:'صبغة شعر',
   date:'',time:'',staff:'',budget:'',
   reply:'تبغين تعرفين تفاصيل الصبغة؟'
  })(url,options);
 },()=>{},history);
 assert.deepEqual(envelope.history,history);
 assert.equal(result.service,'صبغة شعر');
 assert.equal(result.date,'');
 assert.equal(result.time,'');
});

test('rejects invented catalog service IDs',async()=>{
 const catalog=[{
  id:'service-1',
  name:'صبغة شعر',
  category:'الشعر',
  section:'التجميل'
 }];
 const result=await interpret(
  env,'ابي صبغة',
  mock({...args,serviceIds:['invented-id']}),
  ()=>{},[],catalog
 );
 assert.equal(result,null);
});

test('accepts verified catalog IDs without duplicates',async()=>{
 const catalog=[{
  id:'service-1',
  name:'صبغة شعر',
  category:'الشعر',
  section:'التجميل'
 }];
 const result=await interpret(
  env,'كم سعر الصبغة',
  mock({...args,intents:['price'],serviceIds:['service-1','service-1']}),
  ()=>{},[],catalog
 );
 assert.deepEqual(result.serviceIds,['service-1']);
});

test('rejects booking execution intent',async()=>{
 const result=await interpret(
  env,'احجزي لي',
  mock({...args,intents:['execute_booking']})
 );
 assert.equal(result,null);
});


test('preserves explicit review consent', async()=>{
 const result=await interpret(
  env,'ايه كملي',
  mock({...args,intents:['booking'],budget:'',reviewConsent:true})
 );
 assert.equal(result.reviewConsent,true);
});

test('does not grant review consent from false',async()=>{
 const result=await interpret(
  env,'لا',
  mock({...args,reviewConsent:false})
 );
 assert.equal(result.reviewConsent,undefined);
});

test('does not grant review consent from string',async()=>{
 const result=await interpret(
  env,'test',
  mock({...args,reviewConsent:'true'})
 );
 assert.equal(result.reviewConsent,undefined);
});

test('does not grant review consent from numeric value',async()=>{
 const result=await interpret(
  env,'test',
  mock({...args,reviewConsent:1})
 );
 assert.equal(result.reviewConsent,undefined);
});


test('informational intent cannot inherit appointment preferences',async()=>{
 const result=await interpret(
  env,'كم السعر؟',
  mock({
   ...args,
   intents:['price'],
   date:'الخميس',
   time:'3 العصر',
   staff:'نور',
   reviewConsent:true
  })
 );
 assert.equal(result.date,'');
 assert.equal(result.time,'');
 assert.equal(result.staff,'');
 assert.equal(result.reviewConsent,undefined);
});

test('conditional booking cannot grant review consent',async()=>{
 const result=await interpret(
  env,'ايه اذا السعر اقل من 200',
  mock({
   ...args,
   intents:['booking'],
   budget:'200 ريال',
   reviewConsent:true
  })
 );
 assert.equal(result.reviewConsent,undefined);
});

test('compound booking intent cannot grant review consent',async()=>{
 const result=await interpret(
  env,'احجزي وكم السعر؟',
  mock({
   ...args,
   intents:['booking','price'],
   budget:'',
   reviewConsent:true
  })
 );
 assert.equal(result.reviewConsent,undefined);
});

test('unclear intent cannot grant review consent',async()=>{
 const result=await interpret(
  env,'مدري',
  mock({
   ...args,
   intents:['unclear'],
   budget:'',
   reviewConsent:true
  })
 );
 assert.equal(result.reviewConsent,undefined);
});

test('explicit rejection carries cancellation signal',async()=>{
 const result=await interpret(env,'لا ما يناسبني',mock({...args,intents:['unclear'],cancelSelection:true,reviewConsent:true}));
 assert.equal(result.cancelSelection,true);
 assert.equal(result.reviewConsent,undefined);
 assert.equal(result.date,'');
});
test('informational query cannot cancel selection',async()=>{
 const result=await interpret(env,'كم السعر',mock({...args,intents:['price'],cancelSelection:true}));
 assert.equal(result.cancelSelection,undefined);
});


test('accepts structured conversation preferences', async()=>{
 const result=await interpret(env,'test',mock({
  ...args,
  language:'ar',
  hairLength:'long',
  bleaching:'without',
  recommendationPreferences:['lower_price','highest_rating']
 }));
 assert.equal(result.language,'ar');
 assert.equal(result.hairLength,'long');
 assert.equal(result.bleaching,'without');
 assert.deepEqual(result.recommendationPreferences,[
  'lower_price','highest_rating'
 ]);
});

test('ignores invalid optional preference values', async()=>{
 const result=await interpret(env,'test',mock({
  ...args,
  language:'invalid',
  hairLength:'invalid',
  bleaching:'invalid',
  recommendationPreferences:['invalid'],
  clearPreferences:['invalid']
 }));
 assert.equal(result.language,undefined);
 assert.equal(result.hairLength,undefined);
 assert.equal(result.bleaching,undefined);
 assert.equal(result.recommendationPreferences,undefined);
 assert.equal(result.clearPreferences,undefined);
});

test('deduplicates and filters recommendation preferences', async()=>{
 const result=await interpret(env,'test',mock({
  ...args,
  recommendationPreferences:[
   'lower_price','lower_price','invalid','sooner_availability'
  ]
 }));
 assert.deepEqual(result.recommendationPreferences,[
  'lower_price','sooner_availability'
 ]);
});

test('validates and deduplicates preference clearing', async()=>{
 const result=await interpret(env,'test',mock({
  ...args,
  clearPreferences:['budget','budget','invalid','staff']
 }));
 assert.deepEqual(result.clearPreferences,['budget','staff']);
});

test('preference clearing prevents booking review consent', async()=>{
 const result=await interpret(env,'test',mock({
  ...args,
  budget:'',
  reviewConsent:true,
  clearPreferences:['staff']
 }));
 assert.deepEqual(result.clearPreferences,['staff']);
 assert.equal(result.reviewConsent,undefined);
});

test('ignores malformed structured preference lists', async()=>{
 const result=await interpret(env,'test',mock({
  ...args,
  language:'unknown',
  hairLength:'unknown',
  bleaching:'unknown',
  recommendationPreferences:'lower_price',
  clearPreferences:{budget:true}
 }));
 assert.equal(result.language,undefined);
 assert.equal(result.hairLength,undefined);
 assert.equal(result.bleaching,undefined);
 assert.equal(result.recommendationPreferences,undefined);
 assert.equal(result.clearPreferences,undefined);
});


test("V3 validates explicit preference declarations", async () => {
  const result = await interpret(env, "test", mock({
    ...args,
    explicitPreferences: [
      "budget",
      "budget",
      "hairLength",
      "invalid"
    ]
  }));

  assert.deepEqual(result.explicitPreferences, [
    "budget",
    "hairLength"
  ]);
});

test("V3 rejects malformed explicit preference declarations", async () => {
  const result = await interpret(env, "test", mock({
    ...args,
    explicitPreferences: { budget: true }
  }));

  assert.equal(result.explicitPreferences, undefined);
});

test("V3 explicit preferences do not grant booking consent", async () => {
  const result = await interpret(env, "test", mock({
    ...args,
    explicitPreferences: ["date", "time", "staff"],
    reviewConsent: false
  }));

  assert.equal(result.reviewConsent, undefined);
});

import { runAssistantAgent, agentCatalogValid } from './assistant-agent.js';
import { validAssistantMemory } from './assistant-ai-memory.js';
import { interpretAssistantRequest, validAssistantHistory } from './assistant-ai.js';

export const ASSISTANT_AI_PATH = '/api/core/assistant-ai/interpret';
const json = (status, data) => new Response(JSON.stringify(data), {status, headers:{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'}});

// Private synthetic QA route. Never expose the QA token in the frontend.
export async function handleAssistantAI(request, env, interpret = interpretAssistantRequest, agent = runAssistantAgent) {
  if (env.SALON_ID !== 'staging' || env.ASSISTANT_AI_QA_ENABLED !== 'true' || !env.ASSISTANT_AI_QA_TOKEN || (!env.GEMINI_API_KEY && !(env.ASSISTANT_AI_PROVIDER==='openai' && env.OPENAI_API_KEY && env.OPENAI_ASSISTANT_MODEL)) || !env.ASSISTANT_AI_QUOTA) return json(404,{ok:false});
  if (request.method !== 'POST') return json(405,{ok:false});
  if (request.headers.get('Authorization') !== `Bearer ${env.ASSISTANT_AI_QA_TOKEN}`) return json(401,{ok:false});
  let body;
  try {
    const reader = request.body?.getReader();
    if (!reader) return json(400,{ok:false});
    const decoder = new TextDecoder('utf-8',{fatal:true});
    let bytes=0, text='';
    for (;;) {
      const {done,value}=await reader.read();
      if(done) break;
      bytes+=value.byteLength;
      if(bytes>262144) { await reader.cancel(); return json(413,{ok:false}); }
      text+=decoder.decode(value,{stream:true});
    }
    body=JSON.parse(text+decoder.decode());
  } catch { return json(400,{ok:false}); }
  if(body?.synthetic !== true || typeof body.text !== 'string' || !body.text.trim() || body.text.length>500) return json(400,{ok:false});
  const agentMode=body.protocol==='agent-v1';
  if(body.protocol!==undefined&&!agentMode) return json(400,{ok:false});
  const history=body.history === undefined ? [] : body.history;
  const catalog=body.catalog ?? [];
  if(!Array.isArray(catalog) || catalog.length>500 || catalog.some(s=>!s || typeof s.id!=='string' || typeof s.name!=='string' || !s.id.trim() || !s.name.trim() || s.id.length>200 || s.name.length>300 || typeof s.category!=='string' || s.category.length>200 || typeof s.section!=='string' || s.section.length>200)) return json(400,{ok:false});
  if(agentMode&&!agentCatalogValid(catalog)) return json(400,{ok:false});
  if(!validAssistantHistory(history)) return json(400,{ok:false});
  const memory=body.memory;
  if(!validAssistantMemory(memory)) return json(400,{ok:false});
  const failure = agentMode ? {ok:false} : {ok:false,fallback:'v2'};
  try {
    const quota=env.ASSISTANT_AI_QUOTA.get(env.ASSISTANT_AI_QUOTA.idFromName('gemini-3.1-flash-lite'));
    const reservation=await quota.fetch('https://quota.internal/reserve',{method:'POST'});
    if(reservation.status===429) return json(429,failure);
    if(!reservation.ok) return json(503,failure);
    if(agentMode) {
      // Only pass the selected provider and the staging service data binding.
      // Keep the QA token, R2 bucket and unrelated Worker bindings out of the agent.
      const provider = env.ASSISTANT_AI_PROVIDER || 'gemini';
      const agentEnv = {
        SALON_ID: env.SALON_ID,
        CORE_DB: env.CORE_DB,
        ASSISTANT_AI_PROVIDER: provider,
        ...(provider === 'openai'
          ? {OPENAI_API_KEY:env.OPENAI_API_KEY, OPENAI_ASSISTANT_MODEL:env.OPENAI_ASSISTANT_MODEL}
          : {GEMINI_API_KEY:env.GEMINI_API_KEY, GEMINI_MODEL:env.GEMINI_MODEL}),
      };
      const result=await agent(agentEnv,body.text,history,catalog,memory,{
        reserve:async()=> (await quota.fetch('https://quota.internal/reserve',{method:'POST'})).ok,
        diagnostic:d=>console.warn('ASSISTANT_AGENT_DIAGNOSTIC',JSON.stringify(d)),
      });
      return result ? json(200,{ok:true,data:result}) : json(503,{ok:false});
    }
    const legacyEnv = {
      SALON_ID: env.SALON_ID,
      GEMINI_API_KEY: env.GEMINI_API_KEY,
      GEMINI_MODEL: 'gemini-3.1-flash-lite',
    };
    const result=await interpret(legacyEnv,body.text,fetch,(diagnostic)=>console.warn("ASSISTANT_AI_DIAGNOSTIC",JSON.stringify(diagnostic)),history,catalog.map(({id,name,category,section})=>({id,name,category,section})),memory);
    return result ? json(200,{ok:true,data:result}) : json(503,failure);
  } catch { return json(503,failure); }
}

// Shared, persistent quota across Worker isolates. Rolling minute and Pacific calendar day.
export class AssistantAIQuota {
  constructor(state) { this.state=state; }
  async fetch(request) {
    if(request.method!=='POST' || new URL(request.url).pathname!=='/reserve') return json(404,{ok:false});
    const now=Date.now();
    const day=new Intl.DateTimeFormat('en-CA',{timeZone:'America/Los_Angeles',year:'numeric',month:'2-digit',day:'2-digit'}).format(now);
    const allowed=await this.state.storage.transaction(async tx=>{
      const old=await tx.get('quota') || {day,count:0,recent:[]};
      const recent=old.recent.filter(t=>t>now-60000);
      const count=old.day===day?old.count:0;
      if(count>=450 || recent.length>=12) return false;
      await tx.put('quota',{day,count:count+1,recent:[...recent,now]});
      return true;
    });
    return json(allowed?200:429,{ok:allowed});
  }
}

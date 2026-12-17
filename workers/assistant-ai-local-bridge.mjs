import http from 'node:http';
const token = process.env.ASSISTANT_AI_QA_TOKEN;
if (!token) throw new Error('ASSISTANT_AI_QA_TOKEN is required');
const origin = 'http://127.0.0.1:5174';
http.createServer(async (req,res) => {
  const finish = (status, body) => { res.writeHead(status, {'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'}); res.end(JSON.stringify(body)); };
  if (req.headers.host !== '127.0.0.1:8799' || req.headers.origin !== origin || req.url !== '/interpret') return finish(403,{ok:false});
  res.setHeader('Access-Control-Allow-Origin',origin);
  res.setHeader('Vary','Origin');
  res.setHeader('Access-Control-Allow-Methods','POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers','Content-Type');
  if (req.method === 'OPTIONS') {res.writeHead(204); return res.end();}
  if (req.method !== 'POST' || !/^application\/json(?:;|$)/i.test(req.headers['content-type'] || '')) return finish(405,{ok:false});
  try {
    let size=0; const chunks=[];
    for await (const chunk of req) {size+=chunk.length; if(size>262144) return finish(413,{ok:false}); chunks.push(chunk);}
    const body=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks)));
    if(body?.synthetic!==true) return finish(400,{ok:false});
    const upstream=await fetch('http://127.0.0.1:8788/api/core/assistant-ai/interpret',{method:'POST',headers:{Authorization:`Bearer ${token}`,'Content-Type':'application/json'},body:JSON.stringify(body),signal:AbortSignal.timeout(14000)});
    return finish(upstream.status,await upstream.json());
  } catch {return finish(503,{ok:false});}
}).listen(8799,'127.0.0.1',()=>console.log('Synthetic QA bridge: http://127.0.0.1:8799 (no real customer data)'));

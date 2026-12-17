// Explicit loopback-only synthetic QA. Never enable on a deployed site.
export type AIHistory = { role: 'user' | 'assistant'; text: string }[];
export type AICatalog = { id: string; name: string; category: string; section: string }[]; export type AIInterpreter = (text: string, history: AIHistory, catalog?: AICatalog) => Promise<unknown>;
export function localAssistantInterpreter(): AIInterpreter | undefined {
  if (!import.meta.env.DEV || import.meta.env.MODE !== 'staging' || window.location.origin !== 'http://127.0.0.1:5174' || new URLSearchParams(window.location.search).get('assistantQA') !== 'synthetic') return undefined;
  return async (text, history, catalog = []) => {
    const response = await fetch('http://127.0.0.1:8799/interpret', {
      method: 'POST', headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({synthetic: true, text, history, catalog}), signal: AbortSignal.timeout(16000),
    });
    if (!response.ok) return null;
    const result = await response.json();
    return result.ok === true ? result.data : null;
  };
}

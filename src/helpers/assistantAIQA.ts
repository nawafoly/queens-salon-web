import type { AssistantConversationMemory } from "./assistantConversationContext";

export function buildAIConversationMemory(memory: AssistantConversationMemory, lastOfferedDate?: string) {
  return {
    topic: memory.topic,
    intent: memory.intent,
    language: memory.language,
    budget: memory.budget,
    requestedService: memory.requestedService,
    candidateServiceIds: memory.candidateServiceIds,
    hairLength: memory.attributes.hairLength,
    bleaching: memory.attributes.bleaching,
    date: memory.date,
    ...(lastOfferedDate ? { lastOfferedDate } : {}),
    time: memory.time,
    staff: {
      status: memory.staff.status,
      source: memory.staff.source,
      value: memory.staff.value?.name ?? null,
    },
    recommendationPreferences: memory.recommendationPreferences,
    pendingClarification: memory.pendingClarification
      ? { kind: memory.pendingClarification.kind }
      : null,
  };
}

export type AIConversationMemory = ReturnType<typeof buildAIConversationMemory>;

export type AIHistory = {
  role: 'user' | 'assistant';
  text: string;
}[];

export type AICatalog = {
  id: string;
  name: string;
  category: string;
  section: string;
}[];

export type AgentCatalog = (AICatalog[number] & {
  priceHalalas: number;
  durationMin: number;
  hairLength: string | null;
  bleaching: string | null;
})[];

export type AssistantAgent = (
  text: string, history: AIHistory, catalog: AgentCatalog,
  memory: AIConversationMemory
) => Promise<unknown>;

export type AIInterpreter = ((
  text: string,
  history: AIHistory,
  catalog?: AICatalog,
  memory?: AIConversationMemory
) => Promise<unknown>) & { agent?: AssistantAgent };

let previewAccessCode: string | undefined;

export function localAssistantInterpreter(): AIInterpreter | undefined {
  const params = new URLSearchParams(window.location.search);

  if (params.get('assistantQA') !== 'synthetic') {
    return undefined;
  }

  const local =
    import.meta.env.DEV &&
    import.meta.env.MODE === 'staging' &&
    window.location.origin === 'http://127.0.0.1:5174';

  const preview =
    !import.meta.env.DEV &&
    window.location.hostname ===
      'queens-salon-web-git-feat-malik-e0fdf3-nawafs-projects-05f9ecad.vercel.app';

  if (!local && !preview) {
    return undefined;
  }

  const request = async (
    text: string, history: AIHistory, catalog: AICatalog = [],
    memory?: AIConversationMemory, protocol?: "agent-v1"
  ) => {
    try {
      const headers: Record<string, string> = {
        'Content-Type': 'application/json'
      };

      if (preview) {
        if (!previewAccessCode) {
          const entered = window.prompt(
            'اختبار مساعد ملكات V3 — استخدم بيانات وهمية فقط. أدخل رمز دخول الاختبار:'
          );

          if (!entered || !/^[a-f0-9]{32}$/i.test(entered.trim())) {
            return null;
          }

          previewAccessCode = entered.trim();
        }

        headers['x-assistant-qa-access'] = previewAccessCode;
      }

      const response = await fetch(
        local
          ? 'http://127.0.0.1:8799/interpret'
          : '/api/assistant-qa',
        {
          method: 'POST',
          headers,
          body: JSON.stringify({
            synthetic: true,
            text,
            history,
            catalog,
            memory,
            protocol
          }),
          signal: AbortSignal.timeout(18000),
          cache: 'no-store',
          redirect: 'error'
        }
      );

      if (response.status === 401 && preview) {
        previewAccessCode = undefined;
      }

      if (!response.ok) {
        return null;
      }

      const result = await response.json();

      return result.ok === true ? result.data : null;

    } catch {
      return null;
    }
  };

  const interpret: AIInterpreter = (text, history, catalog, memory) =>
    request(text, history, catalog, memory);
  // The protected preview must use the same agent contract as local QA.
  // Only a local developer can explicitly request the comparison path.
  if (preview || (local && params.get("assistantLegacy") !== "1")) {
    interpret.agent = (text, history, catalog, memory) =>
      request(text, history, catalog, memory, "agent-v1");
  }
  return interpret;
}

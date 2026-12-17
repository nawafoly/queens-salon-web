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

export type AIInterpreter = (
  text: string,
  history: AIHistory,
  catalog?: AICatalog
) => Promise<unknown>;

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

  return async (text, history, catalog = []) => {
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
            catalog
          }),
          signal: AbortSignal.timeout(18000),
          cache: 'no-store'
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
}
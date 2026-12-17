// AI output is an untrusted hint, never a booking selection or authorization.
export function assistantAIQuery(value: unknown): string | undefined {
  if (!value || typeof value !== 'object') return;
  const row = value as Record<string, unknown>;
  const allowed = ['booking','price','duration','offers','contact','greeting','other','unclear'];
  if (!Array.isArray(row.intents) || !row.intents.length || row.intents.some(x => !allowed.includes(x))) return;
  const fields = ['service','date','time','staff','budget'] as const;
  if (fields.some(k => typeof row[k] !== 'string' || (row[k] as string).length > 200)) return;
  const {service,date,time,staff,budget} = row as Record<typeof fields[number], string>;
  const intents = new Set(row.intents);
  if (intents.has('unclear') || intents.has('other') || budget || staff) return;
  // Restrict the first UI integration to informational turns. Booking, corrections,
  // explicit choices and handoff continue through the existing validated flow.
  if (intents.has('price') || intents.has('duration')) {
    if (!service) return;
    return [intents.has('price') ? 'سعر' : '', intents.has('duration') ? 'مدة' : '', service].filter(Boolean).join(' ');
  }
  if (intents.size === 1 && intents.has('contact')) return 'طرق التواصل';
  if (intents.size === 1 && intents.has('offers')) return service ? `عروض ${service}` : 'العروض والخصومات';
  return;
}

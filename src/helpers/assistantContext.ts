export type AssistantContext = Readonly<{
  serviceId: string | null;
  date: string | null;
  staffId: string | null;
  time: string | null;
}>;

export type AssistantContextEvent =
  | { type: "reset" }
  | { type: "service"; serviceId: string }
  | { type: "clearDate" }
  | { type: "date"; date: string }
  | { type: "clearStaff" }
  | { type: "staff"; staffId: string }
  | { type: "clearTime" }
  | { type: "time"; time: string };

export function createAssistantContext(): AssistantContext {
  return {
    serviceId: null,
    date: null,
    staffId: null,
    time: null,
  };
}

export function updateAssistantContext(
  context: AssistantContext,
  event: AssistantContextEvent,
): AssistantContext {
  switch (event.type) {
    case "reset":
      return createAssistantContext();

    case "service":
      if (!event.serviceId.trim()) return context;
      if (context.serviceId === event.serviceId) return context;

      return {
        serviceId: event.serviceId,
        date: null,
        staffId: null,
        time: null,
      };

    case "clearDate":
      return { ...context, date: null, staffId: null, time: null };

    case "date":
      if (!context.serviceId) return context;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(event.date)) return context;

      {
        const parsed = new Date(event.date + "T00:00:00Z");

        if (
          !Number.isFinite(parsed.getTime()) ||
          parsed.toISOString().slice(0, 10) !== event.date
        ) return context;
      }

      if (context.date === event.date) return context;

      return {
        ...context,
        date: event.date,
        staffId: null,
        time: null,
      };

    case "clearStaff":
      return { ...context, staffId: null, time: null };

    case "staff":
      if (!context.serviceId || !context.date) return context;
      if (!event.staffId.trim()) return context;
      if (context.staffId === event.staffId) return context;

      return {
        ...context,
        staffId: event.staffId,
        time: null,
      };

    case "clearTime":
      return { ...context, time: null };

    case "time":
      if (!context.serviceId || !context.date || !context.staffId) {
        return context;
      }

      if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(event.time)) {
        return context;
      }

      return {
        ...context,
        time: event.time,
      };
  }
}

export function hasAssistantService(context: AssistantContext): boolean {
  return context.serviceId !== null;
}

export function hasAssistantBookingSelection(
  context: AssistantContext,
): boolean {
  return Boolean(
    context.serviceId &&
    context.date &&
    context.staffId &&
    context.time
  );
}

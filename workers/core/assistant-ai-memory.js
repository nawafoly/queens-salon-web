const statuses = ['unknown','provided','corrected','cleared'];
const sources = ['unknown','explicit','inferred'];

const topics = [
  'none','booking','catalog','pricing',
  'availability','offers','contact','social'
];

const intents = [
  'unknown','book','price','duration','offers',
  'contact','browse','refine','clarify','greeting','other'
];

const recommendations = [
  'lower_price','sooner_availability',
  'highest_rating','preferred_staff'
];

const clarificationKinds = [
  'service','hair_length','bleaching','budget',
  'date','time','staff','recommendation'
];

const object = value =>
  value !== null &&
  typeof value === 'object' &&
  !Array.isArray(value);

const text = (value, max = 200) =>
  typeof value === 'string' &&
  value.trim().length > 0 &&
  value.length <= max;

const nullableText = value =>
  value === null || text(value);

const exactKeys = (value, keys) =>
  object(value) &&
  Object.keys(value).length === keys.length &&
  keys.every(key => Object.hasOwn(value,key));

function calendarDate(value) {
  if (typeof value !== 'string' ||
      !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;

  const date = new Date(value + 'T00:00:00Z');

  return Number.isFinite(date.getTime()) &&
    date.toISOString().slice(0,10) === value;
}

function validDate(value) {
  if (!exactKeys(value,['exact','range'])) return false;

  if (value.exact !== null) {
    return calendarDate(value.exact) && value.range === null;
  }

  return exactKeys(value.range,['start','end']) &&
    calendarDate(value.range.start) &&
    calendarDate(value.range.end) &&
    value.range.start <= value.range.end;
}

function validTime(value) {
  if (!exactKeys(value,['exact','period'])) return false;

  const exact = value.exact === null ||
    (typeof value.exact === 'string' &&
     /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value.exact));

  const period = value.period === null ||
    ['morning','afternoon','evening'].includes(value.period);

  return exact && period &&
    (value.exact !== null || value.period !== null);
}

function preference(value, validate) {
  if (!exactKeys(value,['status','source','value'])) return false;

  if (!statuses.includes(value.status) ||
      !sources.includes(value.source)) return false;

  if (value.status === 'unknown') {
    return value.source === 'unknown' && value.value === null;
  }

  if (value.status === 'cleared') {
    return value.source === 'explicit' && value.value === null;
  }

  return value.source !== 'unknown' && validate(value.value);
}

export function validAssistantMemory(memory) {
  if (memory === undefined) return true;

  const keys = [
    'topic','intent','language','budget',
    'requestedService','candidateServiceIds',
    'hairLength','bleaching','date','time','staff',
    'recommendationPreferences','pendingClarification'
  ];

  if (object(memory) && Object.hasOwn(memory,'lastOfferedDate')) {
    if (!calendarDate(memory.lastOfferedDate)) return false;
    keys.push('lastOfferedDate');
  }
  if (!exactKeys(memory,keys)) return false;

  return (
    topics.includes(memory.topic) &&
    intents.includes(memory.intent) &&

    preference(memory.language,
      value => ['ar','en','fr'].includes(value)) &&

    preference(memory.budget,
      value => Number.isSafeInteger(value) &&
        value > 0 && value <= 100000000) &&

    preference(memory.requestedService,
      value => exactKeys(value,['serviceId','label']) &&
        nullableText(value.serviceId) &&
        nullableText(value.label) &&
        (value.serviceId !== null || value.label !== null)) &&

    Array.isArray(memory.candidateServiceIds) &&
    memory.candidateServiceIds.length <= 40 &&
    memory.candidateServiceIds.every(value => text(value)) &&

    preference(memory.hairLength,
      value => [
        'very_short','short','medium','long','very_long'
      ].includes(value)) &&

    preference(memory.bleaching,
      value => ['with','without'].includes(value)) &&

    preference(memory.date,validDate) &&
    preference(memory.time,validTime) &&

    preference(memory.staff,nullableText) &&

    preference(memory.recommendationPreferences,
      value => Array.isArray(value) &&
        value.length > 0 &&
        value.length <= recommendations.length &&
        value.every(item => recommendations.includes(item)) &&
        new Set(value).size === value.length) &&

    (
      memory.pendingClarification === null ||
      (
        exactKeys(memory.pendingClarification,['kind']) &&
        clarificationKinds.includes(
          memory.pendingClarification.kind
        )
      )
    )
  );
}
// Agenda APIs interpret offset-free timestamps as wall time in this business zone.
export const AGENDA_TIME_ZONE = 'America/Asuncion';

const businessDateTime = new Intl.DateTimeFormat('en-CA', {
  timeZone: AGENDA_TIME_ZONE,
  calendar: 'iso8601',
  numberingSystem: 'latn',
  hourCycle: 'h23',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
});

/** Google returns absolute timestamps; form fields need the establishment's wall time. */
export function toAgendaWallClock(value: string | Date): string {
  // Already offset-free: the agenda contract is that this is business wall time.
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?$/.test(value)) {
    return value.length === 16 ? `${value}:00` : value.slice(0, 19);
  }
  const instant = typeof value === 'string' ? new Date(value) : value;
  const parts = Object.fromEntries(businessDateTime.formatToParts(instant).map(({ type, value }) => [type, value]));
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}`;
}

/** UTC is only used as a neutral calendar for wall-clock arithmetic, never as the resulting zone. */
export function makeAgendaWallClockInterval(date: string, time: string, durationMinutes: number) {
  const startIso = `${date}T${time}:00`;
  const start = Date.parse(`${startIso}Z`);
  const endIso = new Date(start + durationMinutes * 60_000).toISOString().slice(0, 19);
  return { startIso, endIso };
}

export function getAgendaEventDuration(startIso: string, endIso?: string): number {
  if (!endIso) return 60;
  // Calendar events are absolute; older offset-free interval values use neutral arithmetic.
  const parse = (value: string) => Date.parse(/(?:Z|[+-]\d{2}:?\d{2})$/i.test(value) ? value : `${value}Z`);
  const duration = (parse(endIso) - parse(startIso)) / 60_000;
  return Number.isFinite(duration) && duration > 0 ? duration : 60;
}

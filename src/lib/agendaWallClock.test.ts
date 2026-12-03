import { describe, expect, it } from 'vitest';
import { getAgendaEventDuration, makeAgendaWallClockInterval, toAgendaWallClock } from './agendaWallClock';

describe('agenda wall time', () => {
  it('mantém o horário de Luque ao converter um instante remoto', () => {
    expect(toAgendaWallClock('2026-09-10T13:00:00Z')).toBe('2026-09-10T10:00:00');
    expect(toAgendaWallClock('2026-09-10T00:15:00Z')).toBe('2026-09-09T21:15:00');
    expect(toAgendaWallClock('2026-09-10T10:00')).toBe('2026-09-10T10:00:00');
  });

  it('calcula o fim em horário de relógio, inclusive ao virar o dia', () => {
    expect(makeAgendaWallClockInterval('2026-09-10', '23:45', 30)).toEqual({
      startIso: '2026-09-10T23:45:00', endIso: '2026-09-11T00:15:00',
    });
    expect(getAgendaEventDuration('2026-09-10T10:00:00-03:00', '2026-09-10T13:45:00Z')).toBe(45);
  });
});

/**
 * Narrow deterministic route for explicit administrative requests. A greeting,
 * symptoms, a payment question, a negative statement, and mixed/unknown text
 * are intentionally left to the existing leads-only safety path.
 */
export function isExplicitReceptionAppointment(text: string): boolean {
  const normalized = text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
    .replace(/[!?,.;:\s]+/g, ' ').trim()
    .replace(/^(?:oi|ola|bom dia|boa tarde|boa noite) /, '')
    .replace(/ por favor$/, '');
  return /^(?:(?:eu )?(?:quero|gostaria de|preciso) )?(?:marcar|agendar) (?:uma )?(?:consulta(?: de fisioterapia)?|avaliacao de fisioterapia)$/.test(normalized);
}

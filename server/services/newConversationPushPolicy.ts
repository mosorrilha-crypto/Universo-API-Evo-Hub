/** An explicit server-side allowlist. No tenant is enabled by default. */
export function isNewConversationPushPilot(tenantId: string): boolean {
  return (process.env.NEW_CONVERSATION_ANDROID_PUSH_TENANT_IDS || '')
    .split(',').map(id => id.trim()).includes(tenantId) && tenantId.length > 0;
}

export const PRIVATE_ATTENTION_PUSH = {
  title: 'Universo',
  body: 'Há um atendimento aguardando sua atenção. Confira no painel.',
  tag: 'universo-attention',
  url: '/',
} as const;

/** Conservative business allowlist for Monique's new studio conversations only. */
export function requestsStudioAttention(raw: string): boolean {
  const text = raw.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ').trim().replace(/\s+/g, ' ');
  if (!text) return false;
  // A promise to get back to the studio is not a request for outreach.
  if (/\b(te escribo yo|yo te escribo|te aviso|depois te aviso|eu te escrevo|eu te chamo|eu te aviso|eu entro em contato)\b/.test(text)) return false;
  const ask = /\b(quiero|quisiera|me interesa|me gustaria|puedo|podes|pueden|cuanto|cuantos|precio|costo|info|informacion|quero|gostaria|posso|quanto|preco|valor|fazem)\b/.test(text);
  const procedure = /\b(micropigmentaci(?:on|ones)|micropigmentacao|microblading|microshading|microlips|cejas|labios|pestanas|sobrancelhas|cilios|lash ?lift)\b/.test(text);
  if (ask && procedure) return true;
  return /^(?:(?:hola|buenas|ola|oi)(?: buenas tardes| buenas noches| buenos dias)? )?(?:quiero|quisiera|me gustaria|quero|gostaria de) (?:mas informacion|informacion|mas info|info|mais informacao|informacoes|(?:un|um) (?:turno|horario)|agendar(?: (?:un|um) (?:turno|horario))?|reservar (?:un|um) (?:turno|horario))(?: por favor)?$/.test(text);
}

export function privatePilotPush(payloadTag?: string) {
  const category = payloadTag?.startsWith('evolution-disconnected-') ? 'connection'
    : payloadTag === 'system-error' ? 'system'
    : payloadTag?.startsWith('agent-paused-') ? 'pause'
    : payloadTag?.startsWith('escalation-') ? 'escalation' : null;
  return category ? { ...PRIVATE_ATTENTION_PUSH, tag: 'universo-' + category } : PRIVATE_ATTENTION_PUSH;
}

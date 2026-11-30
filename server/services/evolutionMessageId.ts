/** IDs internos preservam a PK global e isolam também os objetos de mídia. */
export function evolutionMessageId(instanceName: string, providerId: string): string {
  return `evo:${encodeURIComponent(instanceName)}:${encodeURIComponent(providerId)}`;
}

/** Somente IDs da própria instância são traduzidos ao citar no WhatsApp. */
export function evolutionProviderMessageId(instanceName: string, internalId: string): string {
  const prefix = `evo:${encodeURIComponent(instanceName)}:`;
  if (!internalId.startsWith(prefix)) return internalId;
  return decodeURIComponent(internalId.slice(prefix.length));
}


/** Recupera somente identidade explícita do ID interno; não adivinha instância para IDs legados. */
export function evolutionMediaReference(internalId: string): { instanceName: string; messageKey: { id: string } } | null {
  const parts = internalId.split(':');
  if (parts.length !== 3 || parts[0] !== 'evo') return null;
  try {
    const instanceName = decodeURIComponent(parts[1]);
    const id = decodeURIComponent(parts[2]);
    if (!instanceName.trim() || !id.trim()) return null;
    return { instanceName, messageKey: { id } };
  } catch { return null; }
}

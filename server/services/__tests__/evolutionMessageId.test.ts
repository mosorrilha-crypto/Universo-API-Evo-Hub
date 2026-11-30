import { describe, expect, it } from 'vitest';
import { evolutionMessageId, evolutionProviderMessageId, evolutionMediaReference } from '../evolutionMessageId';

describe('identidade interna Evolution', () => {
  it('separa componentes ambíguos e recupera o ID original', () => {
    const first = evolutionMessageId('a:b', 'c/d');
    expect(first).not.toBe(evolutionMessageId('a', 'b:c/d'));
    expect(evolutionProviderMessageId('a:b', first)).toBe('c/d');
  });
  it('mantém citações do histórico legado', () => {
    expect(evolutionProviderMessageId('lucas', 'A57E8CF')).toBe('A57E8CF');
  });
});


it('recupera referência de mídia com instância explícita e sem fabricar telefone', () => {
  expect(evolutionMediaReference(evolutionMessageId('inst:a', 'id/123'))).toEqual({ instanceName: 'inst:a', messageKey: { id: 'id/123' } });
  for (const id of ['legacy-id', 'evo::id', 'evo:inst:', 'evo:inst:%ZZ', 'evo:a:b:c']) expect(evolutionMediaReference(id)).toBeNull();
});

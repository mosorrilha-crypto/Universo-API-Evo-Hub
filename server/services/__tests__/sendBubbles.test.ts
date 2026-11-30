/**
 * Epic 4.6 — sendBubbles precisa falar com o provedor certo (Meta Cloud API
 * ou Evolution API) conforme o canal resolvido pro tenant (Bloco 2.B /
 * resolveTenantByEvolutionInstance), sem misturar credencial de um provedor
 * com chamada do outro.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const sendWhatsAppTextMessage = vi.fn(async () => undefined);
const sendWhatsAppInteractiveButtons = vi.fn(async () => ({ messageId: 'wamid.test' }));
const markAsReadAndShowTyping = vi.fn(async () => undefined);
const sendEvolutionTextMessage = vi.fn(async () => undefined);
const showEvolutionTyping = vi.fn(async () => undefined);

vi.mock('../metaSend', () => ({ sendWhatsAppTextMessage, sendWhatsAppInteractiveButtons, markAsReadAndShowTyping }));
vi.mock('../evolutionSend', () => ({ sendEvolutionTextMessage, showEvolutionTyping }));

const { sendBubbles } = await import('../sendBubbles');

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

async function runSendBubbles(...args: Parameters<typeof sendBubbles>) {
  const promise = sendBubbles(...args);
  await vi.runAllTimersAsync();
  await promise;
}

describe('sendBubbles — canal Meta vs Evolution (Epic 4.6)', () => {
  it('sem provider (default) envia via Meta Cloud API, igual ao comportamento de sempre', async () => {
    await runSendBubbles({ phoneNumberId: 'pn-1', accessToken: 'tok-1' }, '595981234567', ['Oi!'], async () => {});
    expect(sendWhatsAppTextMessage).toHaveBeenCalledWith('pn-1', 'tok-1', '595981234567', 'Oi!');
    expect(markAsReadAndShowTyping).toHaveBeenCalled();
    expect(sendEvolutionTextMessage).not.toHaveBeenCalled();
  });

  it('provider "evolution" envia via Evolution API, nunca via Meta', async () => {
    await runSendBubbles(
      { provider: 'evolution', evolutionInstanceName: 'inst-1', evolutionApiUrl: 'https://evo.example.com', evolutionApiKey: 'key-1' },
      '595981234567',
      ['Oi!'],
      async () => {}
    );
    expect(sendEvolutionTextMessage).toHaveBeenCalledWith('inst-1', 'https://evo.example.com', 'key-1', '595981234567', 'Oi!');
    expect(showEvolutionTyping).toHaveBeenCalledWith('inst-1', 'https://evo.example.com', 'key-1');
    expect(sendWhatsAppTextMessage).not.toHaveBeenCalled();
    expect(markAsReadAndShowTyping).not.toHaveBeenCalled();
  });

  it('múltiplas bolhas via Evolution chamam sendEvolutionTextMessage uma vez por bolha, na ordem', async () => {
    await runSendBubbles(
      { provider: 'evolution', evolutionInstanceName: 'inst-1', evolutionApiUrl: 'https://evo.example.com', evolutionApiKey: 'key-1' },
      '595981234567',
      ['Primeira', 'Segunda'],
      async () => {}
    );
    expect(sendEvolutionTextMessage).toHaveBeenCalledTimes(2);
    expect(sendEvolutionTextMessage).toHaveBeenNthCalledWith(1, 'inst-1', 'https://evo.example.com', 'key-1', '595981234567', 'Primeira');
    expect(sendEvolutionTextMessage).toHaveBeenNthCalledWith(2, 'inst-1', 'https://evo.example.com', 'key-1', '595981234567', 'Segunda');
  });
});

describe('sendBubbles — botões de resposta rápida (pedido real, 20/08/2026)', () => {
  const QUICK_REPLY = {
    bodyText: '¡Tengo estos horarios libres! ¿Cuál te queda mejor?',
    buttons: [
      { id: 'horario_08:00', title: '08:00' },
      { id: 'horario_09:00', title: '09:00' },
    ],
  };

  it('canal Meta: manda a ÚLTIMA bolha como botões interativos em vez de texto puro', async () => {
    await runSendBubbles(
      { phoneNumberId: 'pn-1', accessToken: 'tok-1' },
      '595981234567',
      ['Dejame confirmarte bien: tengo libre a las 08:00, 09:00. ¿Cuál te queda mejor?'],
      async () => {},
      undefined,
      undefined,
      undefined,
      QUICK_REPLY
    );
    expect(sendWhatsAppInteractiveButtons).toHaveBeenCalledWith('pn-1', 'tok-1', '595981234567', QUICK_REPLY.bodyText, QUICK_REPLY.buttons);
    expect(sendWhatsAppTextMessage).not.toHaveBeenCalled();
  });

  it('bolhas anteriores à última continuam saindo como texto normal, só a última vira botão', async () => {
    await runSendBubbles(
      { phoneNumberId: 'pn-1', accessToken: 'tok-1' },
      '595981234567',
      ['Perfecto!', 'Dejame confirmarte bien: tengo libre a las 08:00, 09:00. ¿Cuál te queda mejor?'],
      async () => {},
      undefined,
      undefined,
      undefined,
      QUICK_REPLY
    );
    expect(sendWhatsAppTextMessage).toHaveBeenCalledTimes(1);
    expect(sendWhatsAppTextMessage).toHaveBeenCalledWith('pn-1', 'tok-1', '595981234567', 'Perfecto!');
    expect(sendWhatsAppInteractiveButtons).toHaveBeenCalledTimes(1);
  });

  it('canal Evolution: ignora quickReplyOptions e manda a última bolha como texto normal (sem suporte a botão)', async () => {
    await runSendBubbles(
      { provider: 'evolution', evolutionInstanceName: 'inst-1', evolutionApiUrl: 'https://evo.example.com', evolutionApiKey: 'key-1' },
      '595981234567',
      ['Tengo libre a las 08:00, 09:00. ¿Cuál te queda mejor?'],
      async () => {},
      undefined,
      undefined,
      undefined,
      QUICK_REPLY
    );
    expect(sendWhatsAppInteractiveButtons).not.toHaveBeenCalled();
    expect(sendEvolutionTextMessage).toHaveBeenCalledWith('inst-1', 'https://evo.example.com', 'key-1', '595981234567', 'Tengo libre a las 08:00, 09:00. ¿Cuál te queda mejor?');
  });
});

describe('Intervenção durante envio fracionado', () => {
  it('interrompe depois da digitação simulada antes do primeiro envio', async () => {
    const { AutoReplyInterruptedError } = await import('../autoReplyInterruption');
    let operatorActive = false;
    const beforeSend = vi.fn(async () => { if (operatorActive) throw new AutoReplyInterruptedError('operator_active'); });
    const promise = sendBubbles({ phoneNumberId: 'p', accessToken: 't' }, '123', ['Resposta'], async () => {}, undefined, 'informacao', 0, undefined, beforeSend);
    const assertion = expect(promise).rejects.toMatchObject({ sentBubbles: 0 });
    await vi.advanceTimersByTimeAsync(100); operatorActive = true;
    await vi.runAllTimersAsync(); await assertion;
    expect(sendWhatsAppTextMessage).not.toHaveBeenCalled();
  });
  it('para entre bolhas Evolution sem reenviar a primeira', async () => {
    const { AutoReplyInterruptedError } = await import('../autoReplyInterruption');
    let sent = 0;
    const beforeSend = async () => { if (sent) throw new AutoReplyInterruptedError('operator_intervened'); };
    const promise = sendBubbles({ provider: 'evolution', evolutionInstanceName: 'i' }, '123', ['Um', 'Dois'], async () => { sent++; }, undefined, 'informacao', 0, undefined, beforeSend);
    const assertion = expect(promise).rejects.toMatchObject({ sentBubbles: 1 });
    await vi.runAllTimersAsync(); await assertion;
    expect(sendEvolutionTextMessage).toHaveBeenCalledTimes(1);
  });
  it('cancela também os botões interativos durante a digitação', async () => {
    const { AutoReplyInterruptedError } = await import('../autoReplyInterruption');
    let allowed = true;
    const promise = sendBubbles({ phoneNumberId: 'p', accessToken: 't' }, '123', ['Escolha'], async () => {}, undefined, 'informacao', 0, { bodyText: 'Escolha', buttons: [{ id: '1', title: 'Sim' }] }, async () => { if (!allowed) throw new AutoReplyInterruptedError('operator_active'); });
    const assertion = expect(promise).rejects.toBeInstanceOf(AutoReplyInterruptedError);
    await vi.advanceTimersByTimeAsync(100); allowed = false;
    await vi.runAllTimersAsync(); await assertion;
    expect(sendWhatsAppInteractiveButtons).not.toHaveBeenCalled();
  });
});


describe('Falhas depois de entrega parcial', () => {
  it('preserva contagem se o banco falhar antes da segunda bolha', async () => {
    let checks = 0;
    const result = sendBubbles({ provider: 'evolution' }, '123', ['Primeira', 'Segunda'], async () => {}, undefined, 'informacao', 0, undefined, async () => { if (++checks === 3) throw new Error('database unavailable'); });
    const assertion = expect(result).rejects.toMatchObject({ sentBubbles: 1, deliveryUncertain: false });
    await vi.runAllTimersAsync(); await assertion;
    expect(sendEvolutionTextMessage).toHaveBeenCalledTimes(1);
  });
  it('considera incerto um envio cujo provedor respondeu com erro de transporte', async () => {
    sendEvolutionTextMessage.mockRejectedValueOnce(new Error('socket timeout'));
    const result = sendBubbles({ provider: 'evolution' }, '123', ['Primeira'], async () => {});
    const assertion = expect(result).rejects.toMatchObject({ sentBubbles: 0, deliveryUncertain: true });
    await vi.runAllTimersAsync(); await assertion;
  });
  it('não perde a entrega quando a gravação da mensagem falha', async () => {
    const result = sendBubbles({ provider: 'evolution' }, '123', ['Primeira'], async () => { throw new Error('write failed'); });
    const assertion = expect(result).rejects.toMatchObject({ sentBubbles: 1, deliveryUncertain: false });
    await vi.runAllTimersAsync(); await assertion;
  });
});


it('preserva código Meta para os handlers de restrição geográfica', async () => {
  sendWhatsAppTextMessage.mockRejectedValueOnce(Object.assign(new Error('geo restricted'), { metaErrorCode: 130497 }));
  const result = sendBubbles({ phoneNumberId: 'pn', accessToken: 'tok' }, '123', ['Oi'], async () => {});
  const assertion = expect(result).rejects.toMatchObject({ metaErrorCode: 130497 });
  await vi.runAllTimersAsync(); await assertion;
});

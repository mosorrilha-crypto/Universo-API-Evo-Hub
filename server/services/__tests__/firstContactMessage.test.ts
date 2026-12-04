import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentKnowledgeBase, FirstContactBlock } from '../knowledgeBaseStore';
import type { MediaSendConfig } from '../autoReply';

const sendWhatsAppTextMessage = vi.fn(async () => undefined);
const uploadWhatsAppMedia = vi.fn(async () => 'media-id-123');
const sendWhatsAppMediaMessage = vi.fn(async () => undefined);
const sendEvolutionTextMessage = vi.fn(async () => undefined);
const sendEvolutionMediaMessage = vi.fn(async () => undefined);
const persistOutgoingMessage = vi.fn(async (..._args: any[]) => ({}) as any);
const getKnowledgeBaseVideo = vi.fn(async () => ({ buffer: Buffer.from('fake-video-bytes'), contentType: 'video/mp4' }));
const getKnowledgeBaseDocument = vi.fn(async () => ({ buffer: Buffer.from('fake-pdf-bytes'), contentType: 'application/pdf' }));
const saveMediaImage = vi.fn(async (..._args: any[]) => undefined);
// TASK-0218: mesmo contrato real de resolveKnowledgeBaseImageBinary (Storage
// se tiver imageId, senão fallback pro Base64 legado), sem fetch() de
// verdade — sobrescrito nos testes que precisam simular Storage/ausência.
const resolveKnowledgeBaseImageBinary = vi.fn(async (_url?: string, _key?: string, _tenantId?: string, imageId?: string, mimeType?: string, legacyBase64?: string) => {
  if (imageId) return { buffer: Buffer.from('fake-storage-image-bytes'), mimeType: mimeType || 'image/jpeg' };
  if (legacyBase64) return { buffer: Buffer.from(legacyBase64.replace(/^data:[^;]+;base64,/, ''), 'base64'), mimeType: mimeType || 'image/jpeg' };
  return null;
});

vi.mock('../metaSend', () => ({ sendWhatsAppTextMessage, uploadWhatsAppMedia, sendWhatsAppMediaMessage }));
vi.mock('../evolutionSend', () => ({ sendEvolutionTextMessage, sendEvolutionMediaMessage }));
vi.mock('../conversationStore', () => ({ persistOutgoingMessage }));
vi.mock('../knowledgeBaseVideoStore', () => ({ getKnowledgeBaseVideo }));
vi.mock('../knowledgeBaseImageStore', () => ({ resolveKnowledgeBaseImageBinary }));
vi.mock('../knowledgeBaseDocumentStore', () => ({ getKnowledgeBaseDocument }));
vi.mock('../mediaImageStore', () => ({ saveMediaImage }));

const { hasFirstContactMessage, sendFirstContactMessage } = await import('../firstContactMessage');

const TENANT_ID = 'tenant-clic-piscinas';
const PHONE = '595981111111';
const META_CONFIG: MediaSendConfig = { provider: 'meta', phoneNumberId: 'pnid-1', accessToken: 'token-1', supabaseUrl: 'https://fake.supabase.co', supabaseKey: 'fake-key' };
const EVOLUTION_CONFIG: MediaSendConfig = { provider: 'evolution', evolutionInstanceName: 'inst-1', evolutionApiUrl: 'https://evo.example.com', evolutionApiKey: 'evo-key', supabaseUrl: 'https://fake.supabase.co', supabaseKey: 'fake-key' };

const textBlock = (text: string, id = 'b-text'): FirstContactBlock => ({ id, type: 'text', text });
const imageBlock = (id = 'b-image'): FirstContactBlock => ({ id, type: 'image', imageBase64: 'data:image/jpeg;base64,QQ==', imageMimeType: 'image/jpeg' });
const videoBlock = (id = 'b-video'): FirstContactBlock => ({ id, type: 'video', videoId: 'video-1', videoMimeType: 'video/mp4', videoFileName: 'piscinas.mp4' });
const fileBlock = (id = 'b-file'): FirstContactBlock => ({ id, type: 'file', fileId: 'file-1', fileMimeType: 'application/pdf', fileName: 'catalogo.pdf' });

beforeEach(() => {
  vi.clearAllMocks();
  getKnowledgeBaseVideo.mockResolvedValue({ buffer: Buffer.from('fake-video-bytes'), contentType: 'video/mp4' });
  getKnowledgeBaseDocument.mockResolvedValue({ buffer: Buffer.from('fake-pdf-bytes'), contentType: 'application/pdf' });
  resolveKnowledgeBaseImageBinary.mockImplementation(async (_url?: string, _key?: string, _tenantId?: string, imageId?: string, mimeType?: string, legacyBase64?: string) => {
    if (imageId) return { buffer: Buffer.from('fake-storage-image-bytes'), mimeType: mimeType || 'image/jpeg' };
    if (legacyBase64) return { buffer: Buffer.from(legacyBase64.replace(/^data:[^;]+;base64,/, ''), 'base64'), mimeType: mimeType || 'image/jpeg' };
    return null;
  });
});

describe('hasFirstContactMessage', () => {
  it('false quando a base não tem firstContactBlocks nenhum', () => {
    expect(hasFirstContactMessage(null)).toBe(false);
    expect(hasFirstContactMessage({} as AgentKnowledgeBase)).toBe(false);
    expect(hasFirstContactMessage({ firstContactBlocks: [] } as AgentKnowledgeBase)).toBe(false);
  });

  it('false quando todo bloco existente está vazio pro seu próprio tipo', () => {
    const kb: AgentKnowledgeBase = { firstContactBlocks: [{ id: '1', type: 'text', text: '   ' }, { id: '2', type: 'image' }] };
    expect(hasFirstContactMessage(kb)).toBe(false);
  });

  it('true quando pelo menos um bloco tem conteúdo', () => {
    expect(hasFirstContactMessage({ firstContactBlocks: [textBlock('Oi!')] } as AgentKnowledgeBase)).toBe(true);
    expect(hasFirstContactMessage({ firstContactBlocks: [imageBlock()] } as AgentKnowledgeBase)).toBe(true);
    expect(hasFirstContactMessage({ firstContactBlocks: [videoBlock()] } as AgentKnowledgeBase)).toBe(true);
    expect(hasFirstContactMessage({ firstContactBlocks: [fileBlock()] } as AgentKnowledgeBase)).toBe(true);
  });
});

describe('sendFirstContactMessage', () => {
  it('manda os blocos na ordem exata do array: texto > vídeo > texto', async () => {
    const kb: AgentKnowledgeBase = {
      firstContactBlocks: [
        textBlock('Bem-vindo à Clic Piscinas!', 'b1'),
        videoBlock('b2'),
        textBlock('Qualquer dúvida, é só chamar.', 'b3'),
      ],
    };

    await sendFirstContactMessage(TENANT_ID, PHONE, kb, META_CONFIG);

    expect(sendWhatsAppTextMessage).toHaveBeenCalledTimes(2);
    expect(uploadWhatsAppMedia).toHaveBeenCalledTimes(1); // 1 vídeo
    expect(persistOutgoingMessage).toHaveBeenCalledTimes(3);

    const order = [
      sendWhatsAppTextMessage.mock.invocationCallOrder[0], // bloco 1 (texto)
      uploadWhatsAppMedia.mock.invocationCallOrder[0], // bloco 2 (vídeo)
      sendWhatsAppTextMessage.mock.invocationCallOrder[1], // bloco 3 (texto)
    ];
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(sendWhatsAppTextMessage).toHaveBeenNthCalledWith(1, 'pnid-1', 'token-1', PHONE, 'Bem-vindo à Clic Piscinas!');
    expect(sendWhatsAppTextMessage).toHaveBeenNthCalledWith(2, 'pnid-1', 'token-1', PHONE, 'Qualquer dúvida, é só chamar.');
  });

  it('manda a legenda do vídeo (videoCaption) junto na mesma mensagem de mídia, via Meta e Evolution', async () => {
    const kbMeta: AgentKnowledgeBase = { firstContactBlocks: [{ ...videoBlock(), videoCaption: 'Así entregamos nuestras piscinas' }] };
    await sendFirstContactMessage(TENANT_ID, PHONE, kbMeta, META_CONFIG);
    expect(sendWhatsAppMediaMessage).toHaveBeenCalledWith('pnid-1', 'token-1', PHONE, 'media-id-123', 'video/mp4', 'Así entregamos nuestras piscinas');
    expect(persistOutgoingMessage.mock.calls[0][2]).toMatchObject({ text: '🎥 Así entregamos nuestras piscinas' });

    vi.clearAllMocks();
    getKnowledgeBaseVideo.mockResolvedValue({ buffer: Buffer.from('fake-video-bytes'), contentType: 'video/mp4' });
    const kbEvolution: AgentKnowledgeBase = { firstContactBlocks: [{ ...videoBlock(), videoCaption: 'Así entregamos nuestras piscinas' }] };
    await sendFirstContactMessage(TENANT_ID, PHONE, kbEvolution, EVOLUTION_CONFIG);
    expect(sendEvolutionMediaMessage).toHaveBeenCalledWith('inst-1', 'https://evo.example.com', 'evo-key', PHONE, Buffer.from('fake-video-bytes').toString('base64'), 'video/mp4', 'piscinas.mp4', 'Así entregamos nuestras piscinas');
  });

  it('vídeo sem legenda manda caption undefined e usa o texto de registro padrão', async () => {
    const kb: AgentKnowledgeBase = { firstContactBlocks: [videoBlock()] };
    await sendFirstContactMessage(TENANT_ID, PHONE, kb, META_CONFIG);
    expect(sendWhatsAppMediaMessage).toHaveBeenCalledWith('pnid-1', 'token-1', PHONE, 'media-id-123', 'video/mp4', undefined);
    expect(persistOutgoingMessage.mock.calls[0][2]).toMatchObject({ text: '🎥 Vídeo de primeiro contato' });
  });

  it('manda um bloco de arquivo (ex: catálogo em PDF) via Meta', async () => {
    const kb: AgentKnowledgeBase = { firstContactBlocks: [fileBlock()] };

    await sendFirstContactMessage(TENANT_ID, PHONE, kb, META_CONFIG);

    expect(getKnowledgeBaseDocument).toHaveBeenCalledWith('https://fake.supabase.co', 'fake-key', TENANT_ID, 'file-1');
    expect(uploadWhatsAppMedia).toHaveBeenCalledWith('pnid-1', 'token-1', Buffer.from('fake-pdf-bytes'), 'application/pdf', 'catalogo.pdf');
    expect(sendWhatsAppMediaMessage).toHaveBeenCalledTimes(1);
    expect(persistOutgoingMessage).toHaveBeenCalledTimes(1);
    expect(persistOutgoingMessage.mock.calls[0][2]).toMatchObject({ type: 'file' });
  });

  it('pula blocos sem conteúdo, mas manda os demais', async () => {
    const kb: AgentKnowledgeBase = {
      firstContactBlocks: [{ id: '1', type: 'text', text: '' }, imageBlock('2')],
    };

    await sendFirstContactMessage(TENANT_ID, PHONE, kb, META_CONFIG);

    expect(sendWhatsAppTextMessage).not.toHaveBeenCalled();
    expect(uploadWhatsAppMedia).toHaveBeenCalledTimes(1);
    expect(persistOutgoingMessage).toHaveBeenCalledTimes(1);
  });

  it('usa as funções de envio da Evolution quando o provider é evolution', async () => {
    const kb: AgentKnowledgeBase = { firstContactBlocks: [textBlock('Oi!')] };

    await sendFirstContactMessage(TENANT_ID, PHONE, kb, EVOLUTION_CONFIG);

    expect(sendEvolutionTextMessage).toHaveBeenCalledWith('inst-1', 'https://evo.example.com', 'evo-key', PHONE, 'Oi!');
    expect(sendWhatsAppTextMessage).not.toHaveBeenCalled();
  });

  it('bloco que falha em TODAS as tentativas (ex: erro de rede persistente) não derruba os blocos seguintes da sequência', async () => {
    uploadWhatsAppMedia
      .mockRejectedValueOnce(new Error('timeout na Evolution API'))
      .mockRejectedValueOnce(new Error('timeout na Evolution API'))
      .mockRejectedValueOnce(new Error('timeout na Evolution API')); // as 3 tentativas de retry esgotam
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const kb: AgentKnowledgeBase = {
      firstContactBlocks: [
        textBlock('Bem-vindo!', 'b1'),
        videoBlock('b2'), // falha aqui — uploadWhatsAppMedia rejeita nas 3 tentativas
        textBlock('Lo que queda a cargo del cliente sería...', 'b3'),
      ],
    };

    await sendFirstContactMessage(TENANT_ID, PHONE, kb, META_CONFIG);

    expect(uploadWhatsAppMedia).toHaveBeenCalledTimes(3); // esgotou as 3 tentativas de retry
    expect(sendWhatsAppTextMessage).toHaveBeenCalledTimes(2); // blocos 1 e 3, mesmo com o 2 falhando
    expect(sendWhatsAppTextMessage).toHaveBeenNthCalledWith(2, 'pnid-1', 'token-1', PHONE, 'Lo que queda a cargo del cliente sería...');
    expect(persistOutgoingMessage).toHaveBeenCalledTimes(2); // só os 2 que realmente enviaram, nunca o vídeo que falhou
    expect(consoleErrorSpy).toHaveBeenCalledWith(expect.stringContaining('tentativa 3/3'));
    expect(consoleErrorSpy).toHaveBeenCalledWith(expect.stringContaining('desistindo'));
    consoleErrorSpy.mockRestore();
  });

  it('achado real (18/08/2026, Clic Piscinas, contato "Ariel"): bloco com falha TRANSITÓRIA (blip de rede que se recupera) é reenviado com sucesso em vez de descartado — antes não existia retry nenhum e a saudação inicial simplesmente sumia', async () => {
    sendWhatsAppTextMessage.mockRejectedValueOnce(new Error('fetch failed'));
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const kb: AgentKnowledgeBase = { firstContactBlocks: [textBlock('¡Hola! Bem-vindo à Clic Piscinas!', 'b1')] };

    await sendFirstContactMessage(TENANT_ID, PHONE, kb, META_CONFIG);

    expect(sendWhatsAppTextMessage).toHaveBeenCalledTimes(2); // 1ª tentativa falhou, 2ª foi
    expect(persistOutgoingMessage).toHaveBeenCalledTimes(1); // só grava depois do envio ter sucesso de verdade
    expect(consoleErrorSpy).toHaveBeenCalledWith(expect.stringContaining('tentativa 1/3'));
    consoleErrorSpy.mockRestore();
  });

  it('achado real (15/08/2026, Clic Piscinas): salva o binário do vídeo sob o MESMO id da mensagem gravada, pro painel conseguir tocar de volta (antes só abria no WhatsApp real do lead, nunca no painel)', async () => {
    const kb: AgentKnowledgeBase = { firstContactBlocks: [videoBlock()] };
    await sendFirstContactMessage(TENANT_ID, PHONE, kb, META_CONFIG);

    expect(saveMediaImage).toHaveBeenCalledTimes(1);
    const [supabaseUrlArg, supabaseKeyArg, savedMessageId, savedBase64, savedMimeType] = saveMediaImage.mock.calls[0];
    expect(supabaseUrlArg).toBe('https://fake.supabase.co');
    expect(supabaseKeyArg).toBe('fake-key');
    expect(savedBase64).toBe(Buffer.from('fake-video-bytes').toString('base64'));
    expect(savedMimeType).toBe('video/mp4');

    expect(persistOutgoingMessage).toHaveBeenCalledTimes(1);
    // customId é o 7º argumento de persistOutgoingMessage (tenantId, phone, message, sentBy, replyTo, forwardedFrom, customId).
    expect(persistOutgoingMessage.mock.calls[0][6]).toBe(savedMessageId);
  });

  it('não quebra e não grava nada quando o vídeo configurado não é encontrado no Storage — mas continua pros próximos blocos', async () => {
    getKnowledgeBaseVideo.mockResolvedValueOnce(null);
    const kb: AgentKnowledgeBase = { firstContactBlocks: [videoBlock('1'), textBlock('Depois do vídeo que sumiu', '2')] };

    await sendFirstContactMessage(TENANT_ID, PHONE, kb, META_CONFIG);

    expect(uploadWhatsAppMedia).not.toHaveBeenCalled();
    expect(sendWhatsAppTextMessage).toHaveBeenCalledTimes(1);
    expect(persistOutgoingMessage).toHaveBeenCalledTimes(1);
  });

  // TASK-0218: bloco de imagem migrado pro Storage (imageId em vez de
  // imageBase64 legado) — o binário deve vir de resolveKnowledgeBaseImageBinary.
  it('manda um bloco de imagem via Storage (imageId) e salva o binário sob o id da mensagem, pro painel', async () => {
    const kb: AgentKnowledgeBase = { firstContactBlocks: [{ id: '1', type: 'image', imageId: 'image-storage-1', imageMimeType: 'image/png' }] };

    await sendFirstContactMessage(TENANT_ID, PHONE, kb, META_CONFIG);

    expect(resolveKnowledgeBaseImageBinary).toHaveBeenCalledWith(
      'https://fake.supabase.co', 'fake-key', TENANT_ID, 'image-storage-1', 'image/png', undefined, 'firstContactMessage:image'
    );
    expect(uploadWhatsAppMedia).toHaveBeenCalledWith('pnid-1', 'token-1', Buffer.from('fake-storage-image-bytes'), 'image/png', 'primeiro-contato.jpg');
    expect(saveMediaImage).toHaveBeenCalledTimes(1);
    const [, , savedMessageId, , savedMimeType] = saveMediaImage.mock.calls[0];
    expect(savedMimeType).toBe('image/png');
    expect(persistOutgoingMessage.mock.calls[0][6]).toBe(savedMessageId);
  });

  it('não quebra e não grava nada quando a imagem configurada (imageId) não é encontrada no Storage — mas continua pros próximos blocos', async () => {
    resolveKnowledgeBaseImageBinary.mockResolvedValueOnce(null);
    const kb: AgentKnowledgeBase = { firstContactBlocks: [{ id: '1', type: 'image', imageId: 'image-missing' }, textBlock('Depois da imagem que sumiu', '2')] };

    await sendFirstContactMessage(TENANT_ID, PHONE, kb, META_CONFIG);

    expect(uploadWhatsAppMedia).not.toHaveBeenCalled();
    expect(saveMediaImage).not.toHaveBeenCalled();
    expect(sendWhatsAppTextMessage).toHaveBeenCalledTimes(1);
    expect(persistOutgoingMessage).toHaveBeenCalledTimes(1);
  });

  it('não quebra e não grava nada quando o arquivo configurado não é encontrado no Storage', async () => {
    getKnowledgeBaseDocument.mockResolvedValueOnce(null);
    const kb: AgentKnowledgeBase = { firstContactBlocks: [fileBlock()] };

    await sendFirstContactMessage(TENANT_ID, PHONE, kb, META_CONFIG);

    expect(uploadWhatsAppMedia).not.toHaveBeenCalled();
    expect(persistOutgoingMessage).not.toHaveBeenCalled();
  });

  it('não faz nada quando firstContactBlocks está ausente/vazio', async () => {
    await sendFirstContactMessage(TENANT_ID, PHONE, {}, META_CONFIG);
    await sendFirstContactMessage(TENANT_ID, PHONE, { firstContactBlocks: [] }, META_CONFIG);

    expect(sendWhatsAppTextMessage).not.toHaveBeenCalled();
    expect(uploadWhatsAppMedia).not.toHaveBeenCalled();
    expect(persistOutgoingMessage).not.toHaveBeenCalled();
  });
});

describe('Primeiro contato interrompido pelo operador', () => {
  it('não repete nem avança blocos após interrupção', async () => {
    const { AutoReplyInterruptedError } = await import('../autoReplyInterruption');
    const kb = { firstContactBlocks: [{ type: 'text', text: 'Primeiro' }, { type: 'text', text: 'Segundo' }] } as AgentKnowledgeBase;
    const guard = async () => { if (sendEvolutionTextMessage.mock.calls.length) throw new AutoReplyInterruptedError('operator_intervened'); };
    await expect(sendFirstContactMessage('tenant-a', '123', kb, { provider: 'evolution', evolutionInstanceName: 'i' } as MediaSendConfig, guard)).rejects.toBeInstanceOf(AutoReplyInterruptedError);
    expect(sendEvolutionTextMessage).toHaveBeenCalledTimes(1);
  });
  it('revalida após upload e não entrega mídia se o operador assumir', async () => {
    const { AutoReplyInterruptedError } = await import('../autoReplyInterruption');
    const kb = { firstContactBlocks: [{ type: 'image', imageBase64: 'aGVsbG8=' }] } as AgentKnowledgeBase;
    let uploaded = false;
    uploadWhatsAppMedia.mockImplementationOnce(async () => { uploaded = true; return 'media'; });
    await expect(sendFirstContactMessage('tenant-a', '123', kb, { phoneNumberId: 'p', accessToken: 't' } as MediaSendConfig, async () => { if (uploaded) throw new AutoReplyInterruptedError('operator_active'); })).rejects.toBeInstanceOf(AutoReplyInterruptedError);
    expect(sendWhatsAppMediaMessage).not.toHaveBeenCalled();
  });
});

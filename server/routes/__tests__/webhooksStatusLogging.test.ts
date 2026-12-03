import express from 'express';
import crypto from 'node:crypto';
import type { Server } from 'http';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createWebhooksRouter } from '../webhooks';
import { persistDeliveryReceipt } from '../../services/messageDeliveryStore';
import { initDb } from '../../services/db';
import { createFakeSupabase } from '../../services/__tests__/fakeSupabase';

vi.mock('../../services/messageDeliveryStore', async importOriginal => {
  const original = await importOriginal<typeof import('../../services/messageDeliveryStore')>();
  return { ...original, persistDeliveryReceipt: vi.fn(async () => true) };
});

let server: Server;
let baseUrl: string;
const secret = 'local-test-hmac';
const channel = '123456789';
const recipient = '595981111111';

beforeAll(async () => {
  initDb(createFakeSupabase({
    tenant_meta_credentials: [{ tenant_id: '11111111-1111-1111-1111-111111111111', phone_number_id: channel }],
  }));
  const app = express();
  app.use(express.json());
  app.use(createWebhooksRouter({ metaWebhookVerifyToken: 'verify-token', metaAppSecret: secret, metaPhoneNumberId: channel }));
  await new Promise<void>(resolve => { server = app.listen(0, '127.0.0.1', () => resolve()); });
  const address = server.address();
  baseUrl = 'http://127.0.0.1:' + (typeof address === 'object' && address ? address.port : 0);
});
afterAll(() => { server.close(); });
beforeEach(() => vi.clearAllMocks());

function postStatus(status: string, signed = true) {
  const payload = JSON.stringify({
    object: 'whatsapp_business_account',
    entry: [{ changes: [{ value: { metadata: { phone_number_id: channel }, statuses: [
      { id: 'wamid.TESTE123', status, recipient_id: recipient, ...(status === 'failed' ? { errors: [{ code: 131053 }] } : {}) },
    ] } }] }],
  });
  const signature = crypto.createHmac('sha256', secret).update(payload).digest('hex');
  return fetch(baseUrl + '/webhook', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(signed ? { 'x-hub-signature-256': 'sha256=' + signature } : {}) },
    body: payload,
  });
}

describe('Meta verified delivery receipts', () => {
  it('persists and logs a signed provider failure without printing the recipient', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      expect((await postStatus('failed')).status).toBe(200);
      expect(persistDeliveryReceipt).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ status: 'failed', id: 'wamid.TESTE123' }));
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('Falha reportada'), { status: 'failed', messageId: 'wamid.TESTE123', codes: [131053] });
      expect(JSON.stringify(warn.mock.calls)).not.toContain(recipient);
    } finally { warn.mockRestore(); }
  });

  it('does not trust an unsigned delivery status', async () => {
    expect((await postStatus('delivered', false)).status).toBe(403);
    expect(persistDeliveryReceipt).not.toHaveBeenCalled();
  });

  it('records sent as submitted rather than delivered', async () => {
    expect((await postStatus('sent')).status).toBe(200);
    expect(persistDeliveryReceipt).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ status: 'submitted' }));
  });
});

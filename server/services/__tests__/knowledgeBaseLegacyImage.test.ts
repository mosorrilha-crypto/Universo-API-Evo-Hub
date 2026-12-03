import { beforeEach, describe, expect, it, vi } from 'vitest';

const mock = vi.hoisted(() => {
  const query = { select: vi.fn(), eq: vi.fn(), maybeSingle: vi.fn() };
  return { query, tenant: { from: vi.fn() }, platform: { from: vi.fn() }, objectConfig: vi.fn() };
});
vi.mock('../db', () => ({
  getDb: () => mock.tenant,
  getPlatformDb: () => mock.platform,
}));
vi.mock('../objectStorage', () => ({ getObjectStorageConfig: mock.objectConfig }));
vi.mock('../legacySupabaseStorage', () => ({ getLegacySupabaseStorageObject: vi.fn() }));

import {
  expandLegacyKnowledgeBaseImageReferences,
  getKnowledgeBaseImage,
  resolveKnowledgeBaseImageBinary,
} from '../knowledgeBaseImageStore';

const id = 'legacy-kb-' + 'a'.repeat(64);
const raw = 'data:image/png;base64,YWJj';

beforeEach(() => {
  vi.clearAllMocks();
  mock.tenant.from.mockReturnValue(mock.query);
  mock.platform.from.mockReturnValue(mock.query);
  mock.query.select.mockReturnValue(mock.query);
  mock.query.eq.mockReturnValue(mock.query);
  mock.query.maybeSingle.mockResolvedValue({ data: { base64_data: raw, mime_type: 'image/png' }, error: null });
});

describe('legacy KB image references', () => {
  it('fetches only the image with an authenticated tenant scope, not the raw catalogue', async () => {
    expect(await getKnowledgeBaseImage(undefined, undefined, 'tenant-a', id)).toEqual({
      buffer: Buffer.from('abc'), contentType: 'image/png',
    });
    expect(mock.tenant.from).toHaveBeenCalledExactlyOnceWith('knowledge_base_legacy_images');
    expect(mock.query.select).toHaveBeenCalledExactlyOnceWith('base64_data,mime_type');
    expect(mock.query.eq).toHaveBeenNthCalledWith(1, 'tenant_id', 'tenant-a');
    expect(mock.query.eq).toHaveBeenNthCalledWith(2, 'image_id', id);
    expect(mock.platform.from).not.toHaveBeenCalled();
    expect(mock.objectConfig).not.toHaveBeenCalled();
  });

  it('explicit public-catalog scope still requires the resolved owner and exact ID', async () => {
    const result = await resolveKnowledgeBaseImageBinary(undefined, undefined, 'tenant-b', id, undefined, undefined, 'catalog', 'platform');
    expect(result?.buffer.toString()).toBe('abc');
    expect(mock.platform.from).toHaveBeenCalledExactlyOnceWith('knowledge_base_legacy_images');
    expect(mock.tenant.from).not.toHaveBeenCalled();
    expect(mock.query.eq).toHaveBeenNthCalledWith(1, 'tenant_id', 'tenant-b');
    expect(mock.query.eq).toHaveBeenNthCalledWith(2, 'image_id', id);
  });

  it('keeps existing inline data working before the database migration', async () => {
    const result = await resolveKnowledgeBaseImageBinary(undefined, undefined, 'tenant-a', undefined, 'image/png', raw, 'manual');
    expect(result?.buffer.toString()).toBe('abc');
    expect(mock.tenant.from).not.toHaveBeenCalled();
    expect(mock.platform.from).not.toHaveBeenCalled();
  });

  it('materializes migrated references only for the explicit cross-tenant copy', async () => {
    const input = { products: [{ exampleImageId: id, variants: [{ exampleImageId: id }] }], firstContactBlocks: [{ imageId: id }] };
    const output = await expandLegacyKnowledgeBaseImageReferences(input, 'source-tenant');
    expect(output).toEqual({
      products: [{ exampleImageBase64: raw, exampleImageMimeType: 'image/png', variants: [{ exampleImageBase64: raw, exampleImageMimeType: 'image/png' }] }],
      firstContactBlocks: [{ imageBase64: raw, imageMimeType: 'image/png' }],
    });
    expect(input.products[0].exampleImageId).toBe(id);
    expect(mock.platform.from).toHaveBeenCalledTimes(1);
  });
});

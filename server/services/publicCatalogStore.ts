import { getPlatformDb } from './db';
import { buildCatalogThumbnail } from './catalogImageThumbnail';
import { isLegacyKnowledgeBaseImageRef, resolveKnowledgeBaseImageBinary } from './knowledgeBaseImageStore';
import {
  resolveProductPrice,
  resolveProductPriceAmount,
  resolveVariantPrice,
  resolveVariantPriceAmount,
  type AgentProduct,
  type ProductVariant,
  type BeforeAfterPair,
  type AgentKnowledgeBase,
  getRuntimeKnowledgeBaseForPlatform,
} from './knowledgeBaseStore';

export interface PublicBeforeAfterPair {
  id: string;
  beforeImageUrl: string;
  afterImageUrl: string;
  caption?: string;
}

export interface PublicCatalogVariant {
  code: string;
  description?: string;
  /** Miniatura pública e comprimida da foto exclusiva da variação. */
  imageUrl?: string;
  /** Template de WhatsApp específico do efeito/modelo; não expõe dados internos do agente. */
  whatsappMessage?: string;
  beforeAfter?: PublicBeforeAfterPair[];
  dimensions?: string;
  litros?: number;
  price: string;
  priceAmount?: number;
  durationMinutes?: number;
}

export interface PublicCatalogProduct {
  name: string;
  category?: string;
  description?: string;
  price: string;
  priceAmount?: number;
  currency: string;
  durationMinutes?: number;
  variants?: PublicCatalogVariant[];
  /** Miniatura comprimida (data URI JPEG) — nunca a foto original (`exampleImageBase64`), que pode chegar a alguns MB e é privada/interna. */
  imageUrl?: string;
  beforeAfter?: PublicBeforeAfterPair[];
}

export interface PublicCatalog {
  tenant: {
    name: string;
    slug: string;
    currency: string;
    locale: string;
  };
  contact: {
    whatsappNumber?: string;
    instagramUrl?: string;
    locationMapsUrl?: string;
    addressLabel?: string;
    hoursLabel?: string;
    /** Texto pré-preenchido do botão geral de WhatsApp ("Escribinos por WhatsApp"). Ausente = frontend usa o texto padrão. */
    whatsappMessageGeneral?: string;
    /** Template do texto pré-preenchido do botão "Consultar por WhatsApp" de cada produto — `{produto}` é trocado pelo nome do produto. Ausente = frontend usa o texto padrão. */
    whatsappMessageProduct?: string;
  };
  products: PublicCatalogProduct[];
  /**
   * Pixel do Meta pro frontend rastrear visita/clique de WhatsApp nesta
   * página — mesmo `capi_dataset_id` já usado pelo CAPI server-side
   * (metaCapiService.ts) pro evento "Schedule"/"Purchase", reaproveitado
   * aqui pra fechar o funil desde o clique no anúncio: sem isso, uma
   * campanha que manda tráfego pra este catálogo (em vez de Clique-para-
   * WhatsApp direto) não tinha nenhum sinal de conversão pra otimizar,
   * só visualização de página. Ausente = tenant sem CAPI configurado,
   * frontend simplesmente não carrega pixel nenhum.
   */
  pixelId?: string;
}

/**
 * Os dados de contato públicos ficam em colunas explícitas do tenant, não
 * hardcoded no frontend ou misturados às regras internas da Base de
 * Conhecimento. Assim cada cliente poderá administrar seu próprio catálogo.
 */

function normalizeSlug(slug: string): string | null {
  const normalized = slug.trim().toLowerCase();
  return /^[a-z0-9][a-z0-9-]{0,79}$/.test(normalized) ? normalized : null;
}

/** Credenciais do Storage + tenant, pra resolver a foto original (Storage ou fallback legado) antes de comprimir. */
export interface CatalogImageContext {
  supabaseUrl: string | undefined;
  supabaseKey: string | undefined;
  tenantId: string;
}

// IDs for separated images are immutable. This cache holds compressed thumbnails
// only, bounds memory on the existing Render instance, and coalesces parallel
// loads. Native Storage refs keep their original resolution behavior.
const legacyThumbnailCache = new Map<string, { expires: number; value: Promise<string | undefined> }>();
const LEGACY_THUMBNAIL_CACHE_MAX = 128;
const LEGACY_THUMBNAIL_CACHE_TTL_MS = 15 * 60_000;

async function resolveThumbnail(
  ctx: CatalogImageContext,
  imageId: string | undefined,
  mimeType: string | undefined,
  legacyBase64: string | undefined
): Promise<string | undefined> {
  const load = async () => {
    const args = [ctx.supabaseUrl, ctx.supabaseKey, ctx.tenantId, imageId, mimeType,
      legacyBase64, 'publicCatalogStore:thumbnail'] as const;
    const resolved = isLegacyKnowledgeBaseImageRef(imageId)
      ? await resolveKnowledgeBaseImageBinary(...args, 'platform')
      : await resolveKnowledgeBaseImageBinary(...args);
    return buildCatalogThumbnail(resolved?.buffer);
  };
  if (!isLegacyKnowledgeBaseImageRef(imageId)) return load();
  const key = JSON.stringify([ctx.tenantId, imageId]);
  const now = Date.now();
  const hit = legacyThumbnailCache.get(key);
  if (hit && hit.expires > now) return hit.value;
  legacyThumbnailCache.delete(key);
  if (legacyThumbnailCache.size >= LEGACY_THUMBNAIL_CACHE_MAX) {
    const oldest = legacyThumbnailCache.keys().next().value;
    if (oldest !== undefined) legacyThumbnailCache.delete(oldest);
  }
  const value = load();
  legacyThumbnailCache.set(key, { expires: now + LEGACY_THUMBNAIL_CACHE_TTL_MS, value });
  const forget = () => { if (legacyThumbnailCache.get(key)?.value === value) legacyThumbnailCache.delete(key); };
  void value.then((thumbnail) => { if (!thumbnail) forget(); }, forget);
  return value;
}

async function publicBeforeAfterPair(ctx: CatalogImageContext, pair: BeforeAfterPair): Promise<PublicBeforeAfterPair | null> {
  const [beforeImageUrl, afterImageUrl] = await Promise.all([
    resolveThumbnail(ctx, pair.beforeImageId, pair.beforeImageMimeType, pair.beforeImageBase64),
    resolveThumbnail(ctx, pair.afterImageId, pair.afterImageMimeType, pair.afterImageBase64),
  ]);
  if (!beforeImageUrl || !afterImageUrl) return null;
  return {
    id: pair.id,
    beforeImageUrl,
    afterImageUrl,
    caption: pair.caption?.trim() || undefined,
  };
}

async function publicBeforeAfterPairs(ctx: CatalogImageContext, pairs?: BeforeAfterPair[]): Promise<PublicBeforeAfterPair[] | undefined> {
  if (!pairs?.length) return undefined;
  const converted = await Promise.all(pairs.map((pair) => publicBeforeAfterPair(ctx, pair)));
  const valid = converted.filter((pair): pair is PublicBeforeAfterPair => pair !== null);
  return valid.length ? valid : undefined;
}

async function publicVariant(ctx: CatalogImageContext, variant: ProductVariant): Promise<PublicCatalogVariant> {
  const currentPrice = resolveVariantPrice(variant);
  const amount = resolveVariantPriceAmount(variant);
  return {
    code: variant.code,
    description: variant.description?.trim() || undefined,
    imageUrl: await resolveThumbnail(ctx, variant.exampleImageId, variant.exampleImageMimeType, variant.exampleImageBase64),
    whatsappMessage: variant.whatsappMessage?.trim() || undefined,
    beforeAfter: await publicBeforeAfterPairs(ctx, variant.beforeAfter),
    dimensions: variant.dimensions,
    litros: variant.litros,
    price: currentPrice,
    priceAmount: amount > 0 ? amount : undefined,
    durationMinutes: variant.durationMinutes,
  };
}

export async function toPublicCatalogProduct(product: AgentProduct, tenantCurrency: string, ctx: CatalogImageContext): Promise<PublicCatalogProduct> {
  const currentPrice = resolveProductPrice(product);
  const amount = resolveProductPriceAmount(product);
  return {
    name: product.name,
    category: product.category,
    description: product.description,
    price: currentPrice,
    priceAmount: amount > 0 ? amount : undefined,
    currency: product.currency || tenantCurrency,
    durationMinutes: product.durationMinutes,
    variants: product.variants ? await Promise.all(product.variants.map((variant) => publicVariant(ctx, variant))) : undefined,
    imageUrl: await resolveThumbnail(ctx, product.exampleImageId, product.exampleImageMimeType, product.exampleImageBase64),
    beforeAfter: await publicBeforeAfterPairs(ctx, product.beforeAfter),
  };
}

export async function toPublicCatalog(
  tenant: { id: string; name: string; slug: string; currency: string; locale: string },
  products: AgentProduct[],
  storage: { supabaseUrl: string | undefined; supabaseKey: string | undefined },
): Promise<PublicCatalog> {
  const ctx: CatalogImageContext = { supabaseUrl: storage.supabaseUrl, supabaseKey: storage.supabaseKey, tenantId: tenant.id };
  return {
    tenant: {
      name: tenant.name,
      slug: tenant.slug,
      currency: tenant.currency,
      locale: tenant.locale,
    },
    contact: {},
    // `active:false` é a mesma regra usada pelo agente: produto pausado não
    // deve ser ofertado ao público nem continuar aparecendo no atendimento.
    products: await Promise.all(
      products
        .filter((product) => product.active !== false)
        .map((product) => toPublicCatalogProduct(product, tenant.currency, ctx)),
    ),
  };
}

export async function getPublicCatalogBySlug(slug: string, storage: { supabaseUrl: string | undefined; supabaseKey: string | undefined }): Promise<PublicCatalog | null> {
  const normalizedSlug = normalizeSlug(slug);
  if (!normalizedSlug) return null;

  const { data: tenant, error } = await getPlatformDb()
    .from('tenants')
    .select('id, name, slug, currency, locale, public_catalog_enabled, public_whatsapp_phone, public_instagram_url, public_location_maps_url, public_address, public_hours_label, public_whatsapp_message_general, public_whatsapp_message_product')
    .eq('slug', normalizedSlug)
    .maybeSingle();
  if (error) throw error;
  if (!tenant?.slug || tenant.public_catalog_enabled !== true) return null;

  // A rota pública não possui JWT de operador, por isso usa a variante de
  // plataforma explicitamente permitida. Ela conserva o mesmo fallback
  // tipado→legado do agente e evita catálogo público defasado depois de uma
  // publicação administrativa.
  const runtimeKnowledgeBase = await getRuntimeKnowledgeBaseForPlatform(tenant.id);
  const knowledgeBase = runtimeKnowledgeBase.knowledgeBase;
  if (!knowledgeBase) return null;

  const catalog = await toPublicCatalog(tenant, knowledgeBase.products || [], storage);
  catalog.contact = {
    whatsappNumber: tenant.public_whatsapp_phone || undefined,
    instagramUrl: tenant.public_instagram_url || undefined,
    locationMapsUrl: tenant.public_location_maps_url || knowledgeBase.locationMapsUrl || undefined,
    addressLabel: tenant.public_address || undefined,
    hoursLabel: tenant.public_hours_label || undefined,
    whatsappMessageGeneral: tenant.public_whatsapp_message_general || undefined,
    whatsappMessageProduct: tenant.public_whatsapp_message_product || undefined,
  };

  // Só o dataset_id (Pixel ID) vai pro cliente — nunca o capi_access_token,
  // que é um segredo server-side (usado só por metaCapiService.ts).
  const { data: metaCredentials } = await getPlatformDb().from('tenant_meta_credentials').select('capi_dataset_id').eq('tenant_id', tenant.id).maybeSingle();
  catalog.pixelId = metaCredentials?.capi_dataset_id || undefined;

  return catalog;
}

/**
 * Só o Pixel ID, sem tocar em produtos/imagens — a busca do catálogo
 * completo (`getPublicCatalogBySlug`) comprime miniaturas por produto/variante
 * antes de responder, o que pode levar segundos numa conexão ruim. Nesse
 * meio-tempo o evento PageView do Pixel ficava esperando o payload inteiro,
 * então quem clicava no anúncio e saía antes de a página terminar de carregar
 * nunca era contado como "visualização da página de destino" mesmo tendo
 * chegado nela — achado real (28/08/2026): 20 cliques no link, só 5
 * visualizações confirmadas no mesmo dia. Essa consulta é rápida (só
 * `tenants` + `tenant_meta_credentials`) pra o frontend poder disparar o
 * Pixel bem mais cedo, em paralelo com o fetch pesado do catálogo completo.
 */
export async function getPublicCatalogPixelId(slug: string): Promise<string | null> {
  const normalizedSlug = normalizeSlug(slug);
  if (!normalizedSlug) return null;

  const { data: tenant, error } = await getPlatformDb()
    .from('tenants')
    .select('id, public_catalog_enabled')
    .eq('slug', normalizedSlug)
    .maybeSingle();
  if (error) throw error;
  if (!tenant?.id || tenant.public_catalog_enabled !== true) return null;

  const { data: metaCredentials } = await getPlatformDb().from('tenant_meta_credentials').select('capi_dataset_id').eq('tenant_id', tenant.id).maybeSingle();
  return metaCredentials?.capi_dataset_id || null;
}

export { normalizeSlug };

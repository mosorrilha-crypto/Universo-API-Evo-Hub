/**
 * TASK-0093 — exemplos aprovados por humano, gerados só quando um operador
 * clica "Aprovar e enviar" num escalonamento (server/routes/conversations.ts,
 * .../approve-and-resolve). Nunca escrito automaticamente pela IA e nunca
 * reescreve a Base de Conhecimento — é um few-shot curto injetado no
 * contexto dinâmico (Camada 4) de mensagens futuras parecidas, sempre
 * reversível (basta apagar a linha).
 */
import { getDb } from './db';

export interface ApprovedReplyExample {
  id: string;
  customerMessage: string;
  approvedReply: string;
  reviewerReason?: string;
  createdAt: string;
}

export interface SaveApprovedReplyExampleInput {
  escalationId: string;
  customerMessage: string;
  approvedReply: string;
  reviewerReason?: string;
  actorId?: string;
}

export async function saveApprovedReplyExample(tenantId: string, input: SaveApprovedReplyExampleInput): Promise<void> {
  const { error } = await getDb().from('tenant_approved_reply_examples').insert({
    tenant_id: tenantId,
    escalation_id: input.escalationId,
    customer_message: input.customerMessage.slice(0, 900),
    approved_reply: input.approvedReply.slice(0, 900),
    reviewer_reason: input.reviewerReason?.slice(0, 500) || null,
    created_by: input.actorId || null,
    created_at: new Date().toISOString(),
  });
  if (error) throw error;
}

const DEFAULT_CANDIDATE_LIMIT = 20;
const MAX_PROMPT_EXAMPLES = 2;
const MAX_EXAMPLE_QUESTION_CHARS = 360;
const MAX_EXAMPLE_REPLY_CHARS = 600;
const EXAMPLE_MATCH_STOP_WORDS = new Set(['que', 'como', 'para', 'por', 'com', 'uma', 'uns', 'das', 'dos', 'the', 'and', 'for', 'you', 'are', 'del', 'las', 'los', 'una', 'uno', 'con', 'por', 'qual', 'quais', 'what', 'when', 'where']);

/** Exemplos mais recentes do tenant, pro contexto dinâmico do especialista — nunca cacheado junto do systemInstruction, pra um exemplo novo valer já na próxima mensagem. */
export async function listRecentApprovedReplyExamples(tenantId: string, limit = DEFAULT_CANDIDATE_LIMIT): Promise<ApprovedReplyExample[]> {
  const { data, error } = await getDb()
    .from('tenant_approved_reply_examples')
    .select('id, customer_message, approved_reply, reviewer_reason, created_at')
    .eq('tenant_id', tenantId)
    .order('created_at', { ascending: false })
    .limit(limit);
  if (error) throw error;
  return ((data || []) as any[])
    .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))
    .slice(0, limit)
    .map((row) => ({
      id: row.id,
      customerMessage: row.customer_message,
      approvedReply: row.approved_reply,
      reviewerReason: row.reviewer_reason || undefined,
      createdAt: row.created_at,
    }));
}

function tokenizeExampleText(value: string): Set<string> {
  return new Set(
    value.normalize('NFD')
      .replace(/\p{Diacritic}/gu, '')
      .toLocaleLowerCase('pt-BR')
      .split(/[^\p{L}\p{N}]+/u)
      .filter((token) => token.length >= 3 && !EXAMPLE_MATCH_STOP_WORDS.has(token))
  );
}

/** Seleciona até dois exemplos próximos da conversa e limita o custo do contexto. */
export function formatApprovedReplyExamplesForPrompt(examples: ApprovedReplyExample[], query?: string): string {
  if (!examples.length) return '';
  const queryTokens = tokenizeExampleText(query || '');
  const hasQuery = Boolean(query?.trim());
  if (hasQuery && !queryTokens.size) return '';
  const ranked = examples
    .map((example, index) => {
      const exampleTokens = tokenizeExampleText(example.customerMessage);
      const matches = [...queryTokens].filter((token) => exampleTokens.has(token)).length;
      return { example, matches, index };
    })
    .filter((candidate) => hasQuery ? candidate.matches > 0 : true)
    .sort((a, b) => b.matches - a.matches || a.index - b.index)
    .slice(0, MAX_PROMPT_EXAMPLES)
    .map(({ example }) => example);
  if (!ranked.length) return '';

  const truncate = (value: string, maxChars: number) => (
    value.length <= maxChars ? value : `${value.slice(0, maxChars - 1)}…`
  );
  const items = ranked
    .map((example) => `- Cliente: "${truncate(example.customerMessage, MAX_EXAMPLE_QUESTION_CHARS)}" → Aprovada: "${truncate(example.approvedReply, MAX_EXAMPLE_REPLY_CHARS)}"`)
    .join('\n');
  return `Exemplos aprovados por um humano próximos desta conversa (use como referência; adapte, não copie):\n${items}`;
}

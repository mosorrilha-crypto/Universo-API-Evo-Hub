# Imagens da Base de Conhecimento: rollout e verificação de egress

## O que muda em 0114

Produtos, variantes, antes/depois e imagem da mensagem inicial passam de Base64
inline para referências `legacy-kb-…` nas versões ativas (publicadas e rascunhos)
do catálogo e materiais. As versões arquivadas não mudam. O blob original fica
separado no Postgres e só é lido quando alguém usa a imagem. A chave e as políticas
isolam as empresas; bytes idênticos são deduplicados dentro da mesma empresa.
Imagens já no R2 ou no Storage legado continuam usando o resolver existente.

| Fluxo | Leitura depois de 0114 |
| --- | --- |
| Agente/CRM/automação que só consulta textos, preços ou regras | `knowledge_base_documents`, com referências curtas |
| Anexo de exemplo pelo atendimento ou agente, Primeiro Contato | Binário apenas da imagem selecionada, por ID já associado ao item |
| Editor administrativo, pré-visualização e PDF | Dados sem inline + GET autenticado por imagem, com cache privado separado por tenant |
| Catálogo público | Só miniatura JPEG ao público; miniaturas de blobs separados têm cache de 15 minutos por processo/tenant/ID |
| Copiar base entre empresas | Operação excepcional de SaaS Admin mantém compatibilidade e lê os blobs migrados; não é uma leitura frequente |
| Upload novo de exemplo | Continua armazenado no R2 com referência curta |

O antigo fallback inline continua funcionando no servidor novo, antes da
migração. Valores fora do formato documentado (JPEG/PNG/WebP e limite) ficam
intactos para revisão manual. Uma imagem legada desvinculada do editor não é
apagada fisicamente, pois outra versão publicada/arquivada pode usá-la. A
migração não move arquivos antigos do Supabase Storage para R2, não exige
credenciais ou serviços novos, e não elimina o egress da leitura explícita do
binário legado.

## Ordem segura

1. Testar em ambiente isolado: deploy do leitor compatível sem a migração;
   pré-visualização e exemplo legado ainda devem funcionar.
2. Capturar baseline por empresa/rota/horário, sem selecionar Base64: usar
   predicados e agregações para medir no banco o tamanho do JSON. Anotar tráfego
   faturado por produto e tempo/volume do mesmo intervalo. Reservar backup de
   dados e conferir que o leitor compatível é a versão efetivamente ativa.
3. Aprovar e aplicar 0114 no ambiente escolhido, **só depois do leitor
   compatível**. Não juntar migration e binário antigo em um rollout automático.
4. Conferir que o catálogo ativo tem referências onde havia imagens inline,
   que o runtime não recebeu originais e que o PDF, editor, catálogo público,
   exemplo manual e primeiro contato continuam funcionando com números/contas
   de teste em ambiente isolado. Conferir que o catálogo/antes-depois mantém a
   mesma ordem. Medir depois da atualização do painel de egress.
5. Se necessário, primeiro executar
   [rollback-kb-legacy-images-0114.sql](rollback-kb-legacy-images-0114.sql)
   no banco autorizado e verificar o JSON inline; só depois voltar o aplicativo
   antigo. O rollback para se algum blob não estiver disponível e não apaga a
   tabela. Um deploy posterior precisa reinstalar a trigger via nova migração
   corretiva, pois a 0114 já constará no histórico. IDs R2 originais são
   preservados; o rollback não recoloca um Base64 redundante quando já havia
   referência R2 para a mesma propriedade.

## O que medir

- Tamanho lógico dos JSONs publicados de catálogo e materiais antes/depois.
- Egress PostgREST da Supabase em janelas comparáveis e percentis de bytes,
  separados por rota e recurso. A amostragem do backend para na faixa de 2 MiB
  por corpo e não representa, sozinha, todos os bytes faturados.
- Egress de Storage separado de PostgREST, latência do catálogo, erros de
  resolução, e hits frios após deploy. Reporte redução de payload separadamente da fatura, que depende do mix de tráfego e das leituras reais. Uma 304 do navegador não evita uma consulta do
  servidor, mas a consulta agora não inclui os bytes da imagem.

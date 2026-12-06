# Piloto “Hoje” no Atendimento

“Hoje” abre dentro da fila de conversas. Não precisa entrar no CRM para
ver os próximos passos; não faz busca periódica, não chama IA e não envia
mensagens, confirma pagamentos nem cria agendamentos. O operador escolhe
abrir a conversa correspondente, consultar o CRM se for um lead sem
conversa ou conferir o módulo Agenda quando tiver acesso.

- **Responder:** sinaliza perguntas ou pedidos reconhecíveis e anexos que
  pedem revisão, não todas as conversas sem resposta. Olha até 120
  conversas ativas atualizadas nas últimas 24 horas. Uma resposta da
  equipe pode retirar a conversa da próxima leitura; agradecimentos,
  reações e pedidos claros para aguardar não são tarefas urgentes.
- **Retorno combinado:** tarefas manuais abertas, para hoje ou atrasadas,
  com responsável da própria tarefa ou do contato. Tarefas concluídas,
  futuras, sem prazo válido e registros sem título não são presumidos.
- **Confirmar horário ou sinal:** estados explícitos já registrados no
  Universo para as próximos sete dias ou até 48h anteriores. Uma
  pré-reserva válida não é um agendamento confirmado; um comprovante
  pendente não é pagamento verificado. Um vínculo de evento indica
  registro no Universo, não uma consulta em tempo real ao Google.
  Itens com pagamento já confirmado, estados sem prova verificável,
  pré-reservas vencidas e clientes sem dados para checar ficam fora.

Cada seção devolve até 12 cartões ordenados; quando houver mais, indica
que o recorte não é toda a fila. Somente abrir “Hoje” ou usar “Atualizar”
consulta a lista. Nenhum histórico bruto, comprovante ou mídia cruza a
API. A seção de Agenda exige operador com papel de gerente ou superior e
o entitlement existente `booking.calendar`.

## Ativação e rollback

1. Aplicar a migração aditiva
   `20261206002000_atendimento_today_pilot.sql` pelo fluxo de migrations
   do Supabase, **antes** de ativar o piloto. É uma função read-only:
   `SECURITY INVOKER`, RLS existente, claim de tenant e origem do JWT
   interno obrigatórios. Não usa o cliente de plataforma.
2. Publicar a aplicação com o flag vazio. Sem configuração, a rota
   autenticada responde 404 e a fila não mostra o botão.
3. Ativar `ATENDIMENTO_TODAY_TENANT_IDS` para o tenant aprovado, conferir
   em mobile e desktop e medir o tráfego da rota somente ao abri-la.
   Esvaziar o flag é o primeiro rollback: desativa rota e interface, sem
   restaurar dados ou mexer nos demais fluxos do Atendimento.

Compilação e semântica da migration podem ser testadas com o script
`scripts/validation/atendimentoTodayPilot.mjs` usando PGlite 0.3.x num
diretório temporário. Informe `PGLITE_MODULE` como URL do módulo.

## Prévia móvel na sessão de gerência

- Em uma empresa com o Hoje ativo, inclua seu ID em `ATENDIMENTO_MOBILE_PREVIEW_TENANT_IDS` apenas para o ensaio. Deixe `ATENDIMENTO_MOBILE_TENANT_IDS` vazio para a equipe continuar no visual anterior.
- No celular, entre com conta de gerência e abra **Atendimento → Hoje → Testar visual móvel**. O controle não aparece para operadores, outras empresas nem no desktop de tela larga com mouse. A preferência só vale naquela aba e naquela empresa; **Voltar ao visual anterior**, recarregar ou trocar de empresa encerra a prévia.
- Confira **Hoje → Conversas → contato de teste**. Com o teclado aberto, o campo e o botão de enviar devem estar acessíveis e os atalhos não devem cobrir a digitação. Ao fechar, confira o atalho e a opção de retorno. Não é necessário enviar mensagem para validar o teclado; se testar entrega, use apenas um número autorizado.
- Valide os avisos do Android separadamente. A prévia não ativa notificações, não envia mensagens, não grava preferências no banco e não introduz polling.
- Só depois do aceite no aparelho vale decidir liberar o visual para a equipe. Remover o ID da configuração de prévia esconde a opção de gerência no próximo acesso.

Na prévia móvel da gerência, abra uma conversa depois de buscar, filtrar e rolar a lista. Ao voltar, confira a posição e os filtros. Faça o mesmo em **Hoje** com **Pendências antigas** carregadas: o retorno mantém os cartões e não consulta a fila novamente. Use **Atualizar Hoje** quando precisar refazer a revisão. Os motivos nos cartões deixam claro quando ainda se trata de uma sugestão ou de sinal não confirmado.

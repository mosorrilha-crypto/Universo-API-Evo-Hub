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

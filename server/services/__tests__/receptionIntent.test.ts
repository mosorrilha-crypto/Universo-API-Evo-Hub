import { describe, expect, it } from 'vitest';
import { isExplicitReceptionAppointment } from '../receptionIntent';

describe('recepção: somente pedido inequívoco de agendamento', () => {
  it.each(['Quero agendar uma consulta', 'Olá! Gostaria de marcar uma avaliação de fisioterapia, por favor.', 'agendar consulta'])('encaminha %s', (text) => {
    expect(isExplicitReceptionAppointment(text)).toBe(true);
  });
  it.each(['Oi!', 'Preciso falar com o Daniel', 'Minha coluna dói', 'Não quero marcar consulta', 'Quero marcar uma consulta ou só tirar uma dúvida', 'Quero agendar consulta, já fiz o pagamento', 'Quero remarcar uma consulta', 'Quero marcar uma reunião'])('não presume intenção em %s', (text) => {
    expect(isExplicitReceptionAppointment(text)).toBe(false);
  });
});

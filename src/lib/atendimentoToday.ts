export type TodayReplyReason = 'price_question' | 'schedule_question' | 'customer_question' | 'message_review' | 'attachment_review';
export type TodayFollowUpReason = 'overdue' | 'due_today';
export type TodayBookingReason = 'hold_waiting_deposit' | 'proof_review_no_calendar' | 'proof_review_with_calendar'
  | 'deposit_verified_no_calendar' | 'deposit_verified_with_calendar';

export interface TodayCard<Reason extends string = TodayReplyReason | TodayFollowUpReason | TodayBookingReason> {
  id: string;
  phone: string;
  name: string;
  responsible: string | null;
  at: string;
  reason: Reason;
  hasConversation: boolean;
  title?: string;
  dateOnly?: boolean;
  heldUntil?: string | null;
}

export interface AtendimentoTodaySnapshot {
  generatedAt: string;
  bookingsAvailable: boolean;
  reply: TodayCard<TodayReplyReason>[];
  followUp: TodayCard<TodayFollowUpReason>[];
  booking: TodayCard<TodayBookingReason>[];
  more: { reply: boolean; followUp: boolean; booking: boolean };
}

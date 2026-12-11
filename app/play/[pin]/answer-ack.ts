// Answer-ack handling for the player client.
//
// socket.io-client drops a pending ack callback that has no timeout when the
// socket disconnects, so an answer sent just before a Wi-Fi drop used to
// leave `submitting` stuck true and every answer tile disabled for the rest
// of the game. The emit now carries a timeout: on a disconnect or a slow
// network the callback fires with an error and the player can tap again.

/** Long enough for a congested venue network, short enough that a lost tap recovers well inside a question. */
export const ANSWER_ACK_TIMEOUT_MS = 5000;

export const ANSWER_LOST_MESSAGE = 'Connection hiccup — tap your answer again.';

export const ANSWER_OFFLINE_MESSAGE = 'Reconnecting — tap your answer once back on air.';

/**
 * Submitting state is scoped to the question that initiated it so a pending
 * ack from an earlier question can never disable tiles on the next question.
 */
export function isSubmittingForQuestion(
  submittingQuestion: number | null,
  phase: string | undefined,
  questionIndex: number | undefined,
): boolean {
  return (
    phase === 'question' &&
    submittingQuestion !== null &&
    questionIndex !== undefined &&
    submittingQuestion === questionIndex
  );
}

export interface AnswerAckResponse {
  ok: boolean;
  error?: string;
  reason?: string;
}

export type AnswerAckOutcome =
  /** Server accepted the answer; its `personal` confirmation follows. */
  | { kind: 'accepted' }
  /**
   * The server already holds an answer for this player: an earlier tap whose
   * ack was lost did arrive. Keep the lock; `personal` carries the real choice.
   */
  | { kind: 'already-answered' }
  /** No ack (timeout or disconnect): unlock so the player can tap again. */
  | { kind: 'lost'; message: string }
  /** Server rejected the answer (paused, expired, …): unlock and show why. */
  | { kind: 'rejected'; message: string };

export function classifyAnswerAck(
  err: Error | null | undefined,
  res: AnswerAckResponse | undefined,
): AnswerAckOutcome {
  if (err || !res) return { kind: 'lost', message: ANSWER_LOST_MESSAGE };
  if (res.ok) return { kind: 'accepted' };
  if (res.reason === 'already-answered') return { kind: 'already-answered' };
  return { kind: 'rejected', message: res.error ?? 'Could not submit' };
}

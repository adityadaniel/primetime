import { describe, expect, it } from 'vitest';
import { ANSWER_LOST_MESSAGE, classifyAnswerAck } from './answer-ack';

describe('classifyAnswerAck', () => {
  it('treats an ack timeout or disconnect as a lost answer the player can retry', () => {
    expect(classifyAnswerAck(new Error('operation has timed out'), undefined)).toEqual({
      kind: 'lost',
      message: ANSWER_LOST_MESSAGE,
    });
    expect(classifyAnswerAck(new Error('socket has been disconnected'), undefined)).toEqual({
      kind: 'lost',
      message: ANSWER_LOST_MESSAGE,
    });
  });

  it('accepts an ok ack', () => {
    expect(classifyAnswerAck(null, { ok: true })).toEqual({ kind: 'accepted' });
  });

  it('keeps the lock when a retry finds the earlier answer already landed', () => {
    expect(
      classifyAnswerAck(null, {
        ok: false,
        reason: 'already-answered',
        error: 'Already answered',
      }),
    ).toEqual({ kind: 'already-answered' });
  });

  it('surfaces other server rejections', () => {
    expect(classifyAnswerAck(null, { ok: false, reason: 'expired', error: 'Time is up' })).toEqual({
      kind: 'rejected',
      message: 'Time is up',
    });
    expect(classifyAnswerAck(null, { ok: false })).toEqual({
      kind: 'rejected',
      message: 'Could not submit',
    });
  });
});

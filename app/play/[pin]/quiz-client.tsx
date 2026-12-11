'use client';

import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { useSocket } from '@/lib/socket';
import type { AnswerIndex, PublicGameState } from '@/lib/types';
import { useSfx } from '@/lib/use-sfx';
import { useSocketListener } from '@/lib/use-socket-listener';
import {
  ANSWER_ACK_TIMEOUT_MS,
  ANSWER_LOST_MESSAGE,
  ANSWER_OFFLINE_MESSAGE,
  type AnswerAckResponse,
  classifyAnswerAck,
  isSubmittingForQuestion,
} from './answer-ack';
import { type PersonalLike, PlayerView } from './player-views';

type Personal = PersonalLike;

function flashToast(setToast: (s: string | null) => void, msg: string) {
  setToast(msg);
  window.setTimeout(() => setToast(null), 3500);
}

export default function QuizClient({ pin }: { pin: string }) {
  const socket = useSocket();
  const sfx = useSfx();
  const [state, setState] = useState<PublicGameState | null>(null);
  const [personal, setPersonal] = useState<Personal | null>(null);
  const [me, setMe] = useState<{ id: string; nickname: string } | null>(null);
  const [submittingQuestion, setSubmittingQuestion] = useState<number | null>(null);
  // Optimistic answer lock: under load the server's personal confirmation can
  // lag well behind the tap, and a button that only locks on confirmation
  // reads as dead. The tap locks the UI instantly; a rejected ack rolls back.
  // Tagged with the question it belongs to so it expires with the question.
  const [pendingAnswer, setPendingAnswer] = useState<{
    question: number;
    option: AnswerIndex;
  } | null>(null);
  // An answer error belongs to the question it was raised on. Tagging it
  // keeps a late timeout from writing "tap again" under the next question.
  const [error, setError] = useState<{ question: number; message: string } | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [evicted, setEvicted] = useState<string | null>(null);
  const [muted, setMutedState] = useState<boolean>(() => sfx.isMuted());

  const prevPhaseRef = useRef<string>('');
  const prevAnsweredRef = useRef(false);
  const playerIdRef = useRef<string | null>(null);
  const lastTickSecRef = useRef(-1);
  const urgentArmedRef = useRef(false);
  const pendingQuestionRef = useRef<number | null>(null);

  const submitting = isSubmittingForQuestion(
    submittingQuestion,
    state?.phase,
    state?.questionIndex,
  );

  // The optimistic lock only stands in during the question phase of its own
  // question, until the server's hasAnswered arrives. Reveal and later phases
  // must render server truth (correct/awarded/rank), never the local guess.
  const lockPending =
    state?.phase === 'question' &&
    pendingAnswer !== null &&
    pendingAnswer.question === state.questionIndex &&
    !personal?.hasAnswered;
  const optimisticPersonal: Personal | null =
    lockPending && pendingAnswer
      ? { ...personal, hasAnswered: true, lastAnswer: pendingAnswer.option }
      : personal;
  // Hide the error once the server confirms an answer for this question:
  // "tap your answer again" next to LOCKED would read as stuck again.
  const visibleError =
    error && error.question === state?.questionIndex && !personal?.hasAnswered
      ? error.message
      : null;

  useEffect(() => {
    if (!state) return;
    const phase = state.phase;
    if (phase === prevPhaseRef.current) return;

    sfx.stopAllLoops();

    if (phase === 'lobby') sfx.startLobbyAmbience();
    if (phase === 'question') sfx.startQuestionTension();
    if (phase === 'reveal') {
      if (personal && !personal.hasAnswered) sfx.sfxTimeUp();
      else if (personal?.lastCorrect) sfx.sfxCorrect();
      else sfx.sfxWrong();
    }
    if (phase === 'leaderboard') sfx.sfxLeaderboardSweep();
    if (phase === 'final') {
      sfx.sfxFinalFanfare();
      setTimeout(() => sfx.startFinalLoop(), 700);
    }

    prevPhaseRef.current = phase;
  }, [state, state?.phase, personal, personal?.lastCorrect, personal?.hasAnswered, sfx]);

  useEffect(() => {
    if (state?.phase !== 'question' || !state?.endsAt) return;
    // While paused, hold all timing audio: the server clock (endsAt) is
    // frozen-in-time but Date.now() keeps moving, so without this guard the
    // urgent crossfade fires the moment we cross the threshold relative to
    // wall-clock and the urgent loop runs through a paused game.
    if (state.paused) {
      sfx.stopUrgentTickLoop();
      sfx.stopQuestionTension();
      return;
    }
    urgentArmedRef.current = false;
    lastTickSecRef.current = -1;
    let cancelled = false;
    // Re-start the question bed on resume if we still have headroom — it was
    // stopped by the paused branch above. If remaining time already sits in
    // the urgent window, skip the bed and arm urgent immediately.
    const msLeftAtMount = Math.max(0, (state.endsAt ?? 0) - Date.now());
    if (msLeftAtMount > 3000) {
      sfx.startQuestionTension();
    } else if (msLeftAtMount > 0) {
      urgentArmedRef.current = true;
      sfx.crossfadeToUrgent();
    }
    const id = window.setInterval(() => {
      if (cancelled) return;
      const msLeft = Math.max(0, (state.endsAt ?? 0) - Date.now());
      const sec = Math.ceil(msLeft / 1000);
      if (sec !== lastTickSecRef.current && sec > 0 && sec <= 3) {
        if (!urgentArmedRef.current) {
          urgentArmedRef.current = true;
          sfx.crossfadeToUrgent().then(() => {
            // Late unmute / late resume can leave us already past the trigger
            // when the loop finally starts; the Promise resolution is the only
            // place we know the urgent buffer is actually playing.
          });
        }
      }
      if (sec === 0 && lastTickSecRef.current !== 0) {
        sfx.stopUrgentTickLoop();
      }
      lastTickSecRef.current = sec;
    }, 100);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, [state?.phase, state?.endsAt, state?.paused, sfx]);

  // The lock-in sound stays tied to the server's confirmation (which the
  // server now sends to this socket immediately on answer): a confirmation
  // chime must not fire for an answer the server then rejects. The visual
  // lock above is the optimistic part.
  useEffect(() => {
    if (personal?.hasAnswered && !prevAnsweredRef.current) {
      sfx.sfxLockIn();
    }
    prevAnsweredRef.current = !!personal?.hasAnswered;
  }, [personal?.hasAnswered, sfx]);

  useEffect(() => {
    return () => {
      sfx.stopAllLoops();
    };
  }, [sfx]);

  async function toggleMute() {
    const next = !sfx.isMuted();
    await sfx.unlockAudio();
    sfx.setMuted(next);
    setMutedState(next);
    if (!next) {
      if (state?.phase === 'lobby') sfx.startLobbyAmbience();
      if (state?.phase === 'question') sfx.startQuestionTension();
      if (state?.phase === 'final') sfx.startFinalLoop();
    }
  }

  useEffect(() => {
    if (!pin) return;
    const id = sessionStorage.getItem(`bc:player:${pin}`);
    const nick = sessionStorage.getItem(`bc:nick:${pin}`);
    if (id && nick) {
      playerIdRef.current = id;
      setMe({ id, nickname: nick });
    }
  }, [pin]);

  const onState = (s: PublicGameState) => {
    if (s.pin !== pin) return;
    if (s.phase !== 'question' || pendingQuestionRef.current !== s.questionIndex) {
      pendingQuestionRef.current = null;
      setSubmittingQuestion((q) => (s.phase === 'question' && q === s.questionIndex ? q : null));
    }
    setState(s);
  };
  const onDisconnect = () => {
    // Clear in-flight lock immediately on socket drop instead of keeping
    // LOCKING… stuck until the 5s ack timeout expires.
    setSubmittingQuestion(null);
    setPendingAnswer(null);
    if (pendingQuestionRef.current !== null) {
      setError({ question: pendingQuestionRef.current, message: ANSWER_LOST_MESSAGE });
      pendingQuestionRef.current = null;
    }
  };
  const onPersonal = (p: Personal) => setPersonal(p);
  const onReconnected = (e: { nickname: string }) => {
    if (me && e.nickname.toLowerCase() === me.nickname.toLowerCase()) {
      flashToast(setToast, 'Reconnected — score restored');
    }
  };

  const rejoin = () => {
    if (!socket || !pin || !me) return;
    socket.emit(
      'player:join',
      pin,
      me.nickname,
      playerIdRef.current ?? me.id,
      (res: {
        ok: boolean;
        error?: string;
        code?: string;
        playerId?: string;
        reconnected?: boolean;
      }) => {
        if (!res.ok) {
          setEvicted(res.error ?? "You're no longer in this game.");
          return;
        }
        setEvicted(null);
        if (res.playerId) {
          playerIdRef.current = res.playerId;
          sessionStorage.setItem(`bc:player:${pin}`, res.playerId);
        }
      },
    );
  };

  useSocketListener(
    socket,
    Boolean(pin && me),
    {
      state: onState,
      personal: onPersonal,
      'event:reconnected': onReconnected,
      disconnect: onDisconnect,
    },
    rejoin,
    [socket, pin, me],
  );

  function submit(i: AnswerIndex) {
    if (!socket || !pin || !state) return;
    if (state.phase !== 'question' || state.paused) return;
    if (personal?.hasAnswered || pendingAnswer?.question === state.questionIndex) return;
    const question = state.questionIndex;
    // Never buffer player:answer while offline: Socket.IO flushes its send
    // buffer on reconnect before rejoin() rebinds socketToPlayer, causing
    // the server to reject the answer with "Not in game".
    if (!socket.connected) {
      setError({ question, message: ANSWER_OFFLINE_MESSAGE });
      return;
    }
    pendingQuestionRef.current = question;
    setPendingAnswer({ question, option: i });
    setSubmittingQuestion(question);
    setError(null);
    // Timeout-bound ack: without it a disconnect between tap and ack drops
    // the callback, `submitting` never clears, and the tiles stay disabled
    // for the rest of the game (see answer-ack.ts).
    socket
      .timeout(ANSWER_ACK_TIMEOUT_MS)
      .emit('player:answer', pin, i, (err: Error | null, res?: AnswerAckResponse) => {
        if (pendingQuestionRef.current === question) {
          pendingQuestionRef.current = null;
        }
        setSubmittingQuestion((q) => (q === question ? null : q));
        const outcome = classifyAnswerAck(err, res);
        if (outcome.kind === 'accepted' || outcome.kind === 'already-answered') return;
        // Only roll back this tap's own lock, never a later question's.
        setPendingAnswer((p) => (p?.question === question ? null : p));
        setError({ question, message: outcome.message });
      });
  }

  if (!me) {
    return (
      <main className="min-h-screen grid place-items-center px-6">
        <div className="max-w-md text-center">
          <p className="chyron mb-3" style={{ color: 'var(--vermilion)' }}>
            NO CREDENTIAL FOUND
          </p>
          <p className="font-editorial text-xl mb-4">Looks like you arrived without checking in.</p>
          <Link
            href="/join"
            className="ink-border stamp ticker text-[12px] tracking-widest px-4 py-3 inline-block"
            style={{ background: 'var(--vermilion)', color: 'var(--bone)' }}
          >
            ↩ HEAD TO /JOIN
          </Link>
        </div>
      </main>
    );
  }

  if (evicted) {
    return (
      <main className="min-h-screen grid place-items-center px-6">
        <div className="max-w-md text-center">
          <p className="chyron mb-3" style={{ color: 'var(--vermilion)' }}>
            SIGNAL LOST
          </p>
          <p className="font-editorial text-xl mb-4">{evicted}</p>
          <Link
            href="/join"
            className="ink-border stamp ticker text-[12px] tracking-widest px-4 py-3 inline-block"
            style={{ background: 'var(--vermilion)', color: 'var(--bone)' }}
          >
            ↩ REJOIN
          </Link>
        </div>
      </main>
    );
  }

  return (
    <PlayerView
      state={state}
      personal={optimisticPersonal}
      lockPending={lockPending}
      nickname={me.nickname}
      pin={pin}
      submitting={submitting}
      error={visibleError}
      toast={toast}
      muted={muted}
      onToggleMute={toggleMute}
      onAnswer={submit}
    />
  );
}

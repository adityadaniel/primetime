# Implicit state machines audit

**Date:** 2026-11-21 · **Pinned to commit:** `ed6f26b` (all `file:line` references are against this commit; drift-check with `git diff --stat ed6f26b..HEAD -- lib/game.ts server.ts app/play app/host`)

**Scope:** the whole repo, with most of the depth on the real-time quiz (`lib/game.ts`, the `host:*` / `player:*` / `display:*` handlers in `server.ts`, and the three quiz clients). Word Cloud, Q&A, WonderWall and the non-realtime flows are covered in condensed form.

**What counts as an implicit state machine here:** a lifecycle whose states exist only as a combination of booleans, nullable fields, timers in module-level Maps and scattered `if` guards, so that nothing in the code lists the states or the legal transitions. Each one below is included only because writing it down would remove a specific defect, race, unreachable state or duplicated guard.

## Evidence tiers

Every finding carries one of these labels.

| Label | Meaning |
|---|---|
| **Executed** | Reproduced by running a byte-identical copy of `lib/game.ts` with its four imports stubbed (`config`, `pin-allocator`, `profanity`, `session-repo`). `node_modules` was not installed in the working tree, so the repo's own Vitest suite was not run. The script is in the appendix. |
| **Read** | Follows from code I read line by line; not executed. |
| **Sub-audit** | Reported by a delegated read-only review. Marked "spot-checked" where I re-read the cited lines myself. |

## Ranked summary

Rows 1–8 are the quiz, ordered by what a room full of players would notice first. Rows 9–15 are the other features, in section order. Finding numbers in brackets refer to the numbered findings in section 1.3, which are numbered separately from these rows.

| # | Machine | What goes wrong today | Evidence | What the explicit version removes |
|---|---|---|---|---|
| 1 | Quiz host seat (findings 1–4) | Any socket that knows the PIN can emit `host:attach` and become the host: advance, kick, and un-pause. A second control tab steals the seat, and closing it ends the game 60 s later while the first tab still looks live. | Read | A `claim` transition with an ownership guard, and an ack that tells a console it is not the host. |
| 2 | Quiz player presence (finding 5) | A player who is away longer than 30 s mid-game and then returns has their player record and score deleted, and is then refused entry. | Executed | Separate `away` and `gone` states; deletion only happens in the lobby. |
| 3 | Quiz round completion (findings 9–10) | A question locks early when someone who already answered disconnects or is kicked, cutting off players who are still thinking. | Executed | An explicit "expected answerers" set per round, re-evaluated on every membership change. |
| 4 | Quiz host advance (findings 11–12) | `host:advance` means "next step from wherever you are". If the auto-lock lands just before the host's click, the reveal is skipped. A double click on NEXT QUESTION opens and immediately locks the next question with zero answers. | Executed (engine) · Read (button) | Events that carry intent (`from` phase and question index), so a stale click is rejected. |
| 5 | Player answer submission, client (finding 17) | If the ack for an answer is lost, `submitting` stays `true` and every answer tile is disabled for the rest of the game until a reload. | Read | A submission state keyed by question, with a timeout. |
| 6 | Quiz game lifetime (findings 3, 14–16) | A game is never removed from memory; its DB row stays `active` forever if the server restarts mid-game; after a restart the host console and projector render a fake lobby for a game that no longer exists. | Executed · Read | A `disposed` terminal state, a boot-time sweep, and an attach ack. |
| 7 | Quiz persistence (finding 13) | Joins and answers that happen before the session row is written are dropped; a game that ends in that window is never finalized. | Executed (code path only) · partially tracked in `plans/004` / MID-429 | A `pending → ready \| failed` state with a write buffer. |
| 8 | Quiz kick (finding 7) | A kicked player gets no signal, stays in the Socket.IO room, and in the lobby is silently re-admitted on their next reconnect. | Read | A `kicked` membership state the server remembers and the client renders. |
| 9 | Word Cloud player identity | After a server restart every returning player is refused with `duplicate_nickname` against their own restored row. | Sub-audit, spot-checked | One id scheme (the DB id), as Q&A already uses. |
| 10 | Word Cloud join (client) | The join effect appears to re-trigger itself on every ack, re-joining and re-broadcasting in a loop. | Sub-audit, read statically — confirm in a browser first | A `joining → joined` state instead of a dependency on the `me` object. |
| 11 | Q&A ended session | `ENDED` blocks ten functions but not moderation, highlight, labels or host-reply edits; a host can approve a question onto the board after ending. | Sub-audit, spot-checked | One capability table per session status. |
| 12 | Password reset token | Check-then-act: two concurrent requests can both consume the same token. | Sub-audit, spot-checked | A conditional update as the `issued → used` transition. |
| 13 | Quiz launch (builder) | A rejected `host:create` sends the host to `/host/undefined/control` and opens a projector on `/host/undefined/display`. | Sub-audit, spot-checked | A `launching → launched \| failed` state that reads the ack's `ok`. |
| 14 | PIN ownership | Three separate lookups disagree, and quiz PINs are allocated without checking the database, so a new quiz can shadow a live room or lose its own history. | Sub-audit, spot-checked | One `resolvePin` and one allocator. |
| 15 | WonderWall review | `reviewPost` never reads the current status, and the wall's own status enum never leaves `DRAFT`. The display invariant itself holds. | Sub-audit, spot-checked | A transition table checked inside the existing transaction. |

Rows 9–15 are detailed in sections 2–5.

---

## 1. Real-time quiz

### 1.1 Where the state lives today

The quiz is one logical machine split across three places that do not reference each other's invariants.

| Concern | Encoded as | Location |
|---|---|---|
| Phase | `GameSession.phase: GamePhase` | `lib/game.ts:44`, `lib/types.ts:32` |
| Question clock | `questionStartedAt`, `questionEndsAt` (stay set after the question ends) | `lib/game.ts:49-50`, `:402-403` |
| Auto-lock timer | `lockTimers: Map<pin, Timeout>` | `server.ts:369`, `:2739-2754` |
| Dead timer field | `questionTimer` — cleared in two places, never assigned | `lib/game.ts:51`, `:184-187`, `:381-386` |
| Pause | four optional fields: `pausedAt`, `pauseReason`, `pauseResumeBy`, `pauseRemainingMs` | `lib/game.ts:52-55` |
| Host grace timer | `hostGraceTimers: Map<pin, Timeout>` | `server.ts:370`, `:2724-2732` |
| Host grace duration | `HOST_GRACE_MS = 60_000`, defined twice | `lib/game.ts:25`, `server.ts:371` |
| Host seat | `hostSocketId?: string` | `lib/game.ts:41`, `:140-145` |
| Player presence | `Player.connected` + `disconnectedAt`, with expiry computed lazily | `lib/types.ts:28-29`, `lib/game.ts:254-258` |
| Round completion | recomputed inline from `answers` and `players` | `lib/game.ts:504-508` |
| Persistence | `sessionDbId: string \| null` + `sessionDbFailed` + `finalized?` | `lib/game.ts:58-62` |
| End reason | `endedReason?: 'host-left'` | `lib/game.ts:56` |
| Game registry | `games: Map` with `set` and no `delete` | `lib/game.ts:65`, `:116` |

`lib/game.ts` has good unit coverage (`lib/game.test.ts`, ~90 cases). The timer half in `server.ts` is reachable only through `npm run smoke` and Playwright, which is why the defects below cluster at the seam between the two files.

### 1.2 The phase machine as the code actually implements it

```mermaid
stateDiagram-v2
    [*] --> lobby: host create
    lobby --> question: host start or advance, needs host socket, not paused, at least one player
    question --> reveal: host advance
    question --> reveal: lock timer at endsAt plus 50 ms
    question --> reveal: last expected answer arrives
    question --> reveal: late answer finds the clock expired
    reveal --> leaderboard: host advance, more questions left
    reveal --> final: host advance, last question
    leaderboard --> question: host advance, index plus 1
    lobby --> final: host grace expired
    question --> final: host grace expired
    reveal --> final: host grace expired
    leaderboard --> final: host grace expired
    final --> final: never disposed
```

Transition labels use the socket event names without their colon (`host:create`, `host:start`, `host:advance`). Pause is a second region layered over every non-final phase: `running ⇄ paused`. It is entered only by the host socket disconnecting (`server.ts:2714-2733`) and left only by a `host:attach` (`server.ts:776-780`) or by the grace timer ending the game.

Observations that fall straight out of drawing it:

- **`'locked'` is declared but unreachable.** `GamePhase` lists it (`lib/types.ts:32`); no code assigns it and no client renders it. `lockQuestion` goes straight to `'reveal'` (`lib/game.ts:406-410`). *Read; a repo-wide search finds the literal only in the type.* Either delete it, or use it: a real `locked` state ("answers closed, result not yet shown") is exactly what findings 11 and 12 need, and what the host button already calls it (`LOCK ANSWERS`, `control-views.tsx:209`).
- **Four different triggers cause `question → reveal`,** in three functions across two files (`advance`, `submitAnswer` ×2 via `lockQuestion` / `maybeExpireQuestion`, and the `scheduleAutoLock` callback). None of them say which question they meant to lock.
- **Entering `question` has an obligation the engine cannot express.** Whoever moves the game into `question` must also call `scheduleAutoLock(pin)`. Three call sites remember to (`server.ts:779`, `:790`, `:800`). This is correct today, by convention only; a fourth entry point that forgets leaves a question that never times out except through a late answer.
- **Clock fields outlive their phase.** `publicState` sends `startedAt` / `endsAt` in every phase (`lib/game.ts:643-644`), so each client re-guards with `phase === 'question'` (`control-views.tsx:130`, `quiz-client.tsx:80`, and so on). While paused, `endsAt` is the stale pre-pause value and `Countdown` keeps counting down against `Date.now()` behind the overlay (`components/Countdown.tsx:33-43`).

### 1.3 Findings by machine

#### A. Host seat — `vacant → held → grace → (held | abandoned)`

Encoded as one optional string plus a timer Map.

1. **The claim transition has no guard.** `host:attach` sets `hostSocketId` to the calling socket for any PIN (`server.ts:766-782`, `lib/game.ts:140-145`). Every other host command is gated on `game.hostSocketId === socket.id` (`server.ts:786`, `:796`, `:806`), so claiming the seat is the whole of the authorization. PINs are shown on the projector. A participant can take over, advance, kick, and cancel a pause. Word Cloud and Q&A already solve this with `isHostAuthorized` (`server.ts:686-695`); the quiz cannot use it because `GameSession` has no `hostUserId`, and `host:create` never passes one (`server.ts:754` calls `createGame(validated, tier)`, so `lib/game.ts:90-93` resolves it to `null`). A side effect is that every persisted `GameSession.hostUserId` is `null`, so game history cannot be attributed to an account. **Read.**
2. **A second control tab steals the seat, and closing it ends the game.** Tab 2's `host:attach` overwrites `hostSocketId`. Tab 1 stays connected but its commands now hit `return` with no ack. When tab 2 closes, `detachSocket` clears the seat, the game pauses, and the grace timer ends it after 60 s (`server.ts:2724-2731`) because tab 1 only re-attaches on a `connect` event (`control/page.tsx:45-47`). **Read.**
3. **Attach has no ack, and `null` state renders as a lobby.** `host:attach` and `display:attach` return silently for an unknown PIN (`server.ts:768`, `:813`). All three clients default a missing state to `'lobby'` (`control-views.tsx:31`, `display-views.tsx:13`, `player-views.tsx:49`). After a deploy or crash the host sees `LOBBY · STANDBY` with a START GAME button that does nothing, and the projector shows a join screen for a dead PIN. Players are the exception: their rejoin does have an ack and lands on the `SIGNAL LOST` screen (`quiz-client.tsx:187-190`). **Read.**
4. **The grace duration is two constants.** The countdown players see comes from `lib/game.ts:25` via `pauseResumeBy`; the timer that actually ends the game comes from `server.ts:371`. Changing one silently desynchronizes the overlay from reality. **Read.**

*Explicit shape:* a `HostSeat` union (`vacant | held{socketId} | grace{resumeBy}`), a guarded `HOST_ATTACH{socketId, userId}` event that returns `granted | not-owner | no-such-game | superseded`, and a `host:superseded` notice to the displaced socket.

#### B. Player presence — `connected → away → gone`, plus `kicked`

Encoded as `connected: boolean` and a timestamp; "expired" is never stored, only derived inside `isWithinReconnectGrace`.

5. **Returning after the grace window mid-game destroys the player.** In `joinPlayer`, an existing disconnected player past grace is deleted (`lib/game.ts:328-329`) *before* the phase check that then rejects the join (`:341`). The delete is meant to free a nickname in the lobby; mid-game it erases a score. **Executed:** with a 1000-point player, rejoin returned `{"ok":false,"error":"Game already started"}`, the leaderboard dropped to one player, and `exportAnswersCsv` no longer contained their rows (their `AnswerRecord` remains, orphaned). Thirty seconds is a phone lock screen.
6. **The nickname is the only reconnect credential.** The client stores `bc:player:${pin}` (`app/join/page.tsx:92`, `quiz-client.tsx:192`) but never sends it. Within the grace window, anyone who submits a disconnected player's nickname inherits their score (`lib/game.ts:320-337`). **Read.**
7. **Kick is not a state.** `kickPlayer` deletes the player and socket mapping (`lib/game.ts:360-367`); the server emits nothing to the kicked socket and does not remove it from the `pin:` room (`server.ts:804-809`). The kicked client keeps receiving `state` and keeps rendering. In the lobby its next `connect` runs `rejoin` (`quiz-client.tsx:174-208`), which succeeds as a brand-new player. Mid-game its taps fail with `Not in game`. **Read.**
8. **`reapStalePlayers` is dead code** (`lib/game.ts:260-270`, no callers). It is the remnant of an eager expiry that was never wired up. **Read.**

*Explicit shape:* `presence: 'connected' | 'away' | 'kicked'` on the player, a reconnect token issued in the join ack and required on rejoin, deletion permitted only while `phase === 'lobby'`, and a `kicked` event the client renders as a terminal screen.

#### C. Round completion — "is everyone in?"

Encoded as one inline expression evaluated only inside `submitAnswer`:

```ts
// lib/game.ts:504-505
const allAnswered =
  records.length >= Array.from(game.players.values()).filter((p) => p.connected).length;
```

The left side counts answers from everyone who ever answered; the right side counts whoever is connected now.

9. **Early lock.** A answers and disconnects; B answers; C is connected and still thinking. `2 >= 2` locks the question. **Executed:** phase became `reveal` with 2 of 3 answers. The same happens when a player who answered is kicked — their record stays in `answers` and still appears in the distribution (**Executed:** distribution `[0,0,1,0]` after the kick, lock on the next answer).
10. **No re-evaluation on membership change.** When the only unanswered player disconnects or is kicked, nothing re-checks, and the room waits out the full timer. **Executed:** phase stayed `question`.

*Explicit shape:* each round owns an `expected: Set<playerId>`. `PLAYER_AWAY`, `PLAYER_KICKED` and `ANSWER` all run the same `isRoundComplete(round)` check: every expected player who is still connected has answered.

#### D. Host advance — relative commands against a moving phase

11. **Auto-lock races the host's click.** `advance()` acts on whatever phase it finds (`lib/game.ts:420-445`). If the lock timer or the last answer moves the game to `reveal` a moment before the host's `LOCK ANSWERS` arrives, the click is interpreted as `reveal → leaderboard`. **Executed:** `reveal → leaderboard` in consecutive calls; the room gets the reveal for one event-loop turn.
12. **Double click burns a question.** The advance button has no pending or disabled state (`control-views.tsx:186-193`, `control/page.tsx:140-143`). **Executed:** from `leaderboard`, two advances produced `question(q1) → reveal(q1)` with zero answers recorded.

*Explicit shape:* `HOST_ADVANCE { from: GamePhase, questionIndex: number }`. The reducer rejects the event unless both match, and acks the result so the button can show a pending state. This is a small wire change that does not need the full refactor.

#### E. Persistence — `pending → ready | failed`, then `finalized`

13. **Writes during `pending` are dropped, and finalize is skipped without retry.** `recordPlayerJoin` and `recordAnswer` are guarded by `if (game.sessionDbId)` (`lib/game.ts:350`, `:492`); `finalizePersist` returns early on a null id without setting `finalized` (`:199-202`), and nothing calls it again. **Executed (code path only):** with a create that never resolves — the same stub `lib/game.test.ts` uses — `endByHostLeft` left `sessionDbId: null, finalized: undefined`. This proves the path, not how often production hits it; the e2e suite already polls for the row before joining players (`tests/e2e/quiz-lifecycle.spec.ts:74-78`). `plans/004-await-session-record.md` (MID-429) added `sessionDbFailed` to distinguish failure from pending; the pending-window drop and the missed finalize remain.
14. **Nothing retires an `active` row.** The only status writers are `createSessionRecord` (`'active'`, `lib/session-repo.ts:20`) and `finalizeSession`. A restart mid-game leaves the row `active` permanently, and `GameSession.startedAt` (`prisma/schema.prisma:121`) is never written by anything. **Read.**

*Explicit shape:* a persistence state on the session (`pending{queue} | ready{id} | failed`), flushing the queue when the row arrives, plus a boot-time `UPDATE … SET status = 'abandoned' WHERE status = 'active'`, which is safe because no in-memory game survives a restart.

#### F. Game lifetime — no way out of `final`

15. **Games are never disposed.** `games` has no `delete`. **Executed:** a finished game is still returned by `getGame`, and every game created in the process is still held. Each holds its quiz, answers and players, and its PIN stays in the active set registered at `lib/game.ts:69`. Word Cloud's equivalent is already tracked as F13 / MID-121 in `docs/techdebt.md`; the quiz one is not.
16. **CSV export depends on that leak.** `/host/:pin/results.csv` and `answers.csv` read the in-memory game and require `phase === 'final'` (`server.ts:2816-2871`), so disposing games needs the export to read from Postgres first, and a restart already loses the export.

*Explicit shape:* `final{endedAt}` gains a scheduled `dispose` effect (for example 30 minutes after `endedAt`, or immediately once persistence is `finalized`), which clears both timer Maps and the pending-broadcast entry for that PIN.

#### G. Client machines

17. **Answer submission can stick.** `submitting` is set on tap and cleared only in the ack callback (`quiz-client.tsx:215-218`). The emit has no `.timeout()`, and in Socket.IO an un-timed ack is never invoked if the connection closes after the packet is sent (the pinned 4.8.1 was not installed to confirm against source). Tiles are `disabled={answered || submitting}` (`player-views.tsx:233`), and `submitting` is not tied to a question, so one lost ack disables every later question until reload. `error` has the same shape: it is cleared only on the next tap (`quiz-client.tsx:216`), so `Time is up` from one question is still on screen during the next. **Read.** `pendingAnswer` right next to it is already done properly — it is tagged with its question index and expires with it (`quiz-client.tsx:29-32`, `:46-50`).
18. **"Not restored yet" and "no credential" are the same value.** `me` starts `null` and is filled from `sessionStorage` in an effect (`quiz-client.tsx:23`, `:157-162`), and `null` renders `NO CREDENTIAL FOUND` (`:226-244`). That screen is in the server-rendered HTML and the first paint of every legitimate player. **Read.**
19. **There is no connection state.** No client tracks `socket.connected`. A disconnected player sees the last state with a countdown still running locally. **Read.**
20. **The audio cue machine is written three times, plus three partial copies.** The phase-change effect and the clock effect are near-identical in `quiz-client.tsx:56-126`, `control/page.tsx:58-113` and `display/page.tsx:46-102`, each with its own `prevPhaseRef` / `lastTickSecRef` / `urgentArmedRef`. The mute and unlock handlers re-derive "which loop belongs to this phase" a fourth time (`quiz-client.tsx:150-154`, `control/page.tsx:129-133`, `display/page.tsx:113-115`) and omit the pause and urgent cases the effects handle, so un-muting during a pause starts the question bed. **Read.**

*Explicit shape:* one `PlayerSession` union for the player page —

```ts
type PlayerSession =
  | { status: 'restoring' }
  | { status: 'anonymous' }                        // no stored credential → /join
  | { status: 'joining'; me: Me }
  | { status: 'live'; me: Me; link: 'online' | 'reconnecting' }
  | { status: 'evicted'; reason: 'kicked' | 'expired' | 'game-gone' | 'host-left' };
```

— a `Submission` keyed by question (`idle | sending{question, option, sentAt} | rejected{question, error}`), and a single `useQuizAudio(state, role)` hook whose only inputs are `(phase, paused, endsAt, role)`.

### 1.4 Proposed shape for the engine

The repo already has the right instinct: `lib/game.ts` is a pure-ish module with unit tests, and Word Cloud has a transition predicate. The missing step is to put the timers and the side effects behind the same function, so `server.ts` becomes an interpreter. No library is needed.

```ts
// lib/game-machine.ts — sketch, not a drop-in
type Clock =
  | { kind: 'running'; startedAt: number; endsAt: number }
  | { kind: 'frozen'; elapsedMs: number; remainingMs: number };   // while paused

type Round =
  | { phase: 'lobby' }
  | { phase: 'question'; index: number; clock: Clock; expected: Set<string> }
  | { phase: 'reveal'; index: number }
  | { phase: 'leaderboard'; index: number }
  | { phase: 'final'; reason: 'completed' | 'host-left'; endedAt: number };

type GameEvent =
  | { type: 'HOST_ATTACH'; socketId: string; userId: string | null }
  | { type: 'HOST_DETACH'; socketId: string }
  | { type: 'HOST_GRACE_EXPIRED' }
  | { type: 'HOST_ADVANCE'; from: Round['phase']; questionIndex: number }
  | { type: 'CLOCK_EXPIRED'; questionIndex: number }
  | { type: 'ANSWER'; playerId: string; option: AnswerIndex }
  | { type: 'PLAYER_JOIN'; socketId: string; nickname: string; token?: string }
  | { type: 'PLAYER_DETACH'; socketId: string }
  | { type: 'PLAYER_KICK'; playerId: string };

type Effect =
  | { type: 'armLockTimer'; at: number; questionIndex: number }
  | { type: 'cancelLockTimer' }
  | { type: 'armHostGrace'; at: number }
  | { type: 'cancelHostGrace' }
  | { type: 'persist'; op: PersistOp }
  | { type: 'broadcast'; reason: BroadcastReason; coalesce: boolean }
  | { type: 'notify'; socketId: string; event: string; payload: unknown }
  | { type: 'dispose'; at: number };

function transition(game: Game, event: GameEvent, now: number):
  { ok: true; effects: Effect[] } | { ok: false; reason: RejectReason };
```

What this buys, concretely:

- Entering `question` *returns* `armLockTimer`; no caller can forget it. `lockTimers` and `hostGraceTimers` shrink to an effect interpreter of about twenty lines.
- `CLOCK_EXPIRED` and `HOST_ADVANCE` carry the question they refer to, so a stale timer or a stale click is a rejected event instead of an accidental extra step (findings 11, 12).
- The pause clock is a different variant, so `endsAt` cannot be read while frozen, and there is one grace constant.
- Timer behaviour becomes unit-testable with a fake `now`, alongside the existing `lib/game.test.ts` cases. Today it is covered only by smoke and Playwright.
- Dead surface goes away: `'locked'` (or it becomes real), `questionTimer`, `clearTimer`, `reapStalePlayers`, the duplicate `HOST_GRACE_MS`.

### 1.5 Suggested order of work

Each row is one focused PR, in line with AGENTS.md rule 11. Rows 1–5 are point fixes that do not need the refactor; they are listed first because they are user-visible and small.

| # | Change | Fixes | Size |
|---|---|---|---|
| 1 | Store `hostUserId` on `GameSession`, pass it from `host:create`, gate `host:attach` on it, add an ack. Anonymous hosts need a host token returned in the create ack and required on attach — see the note below | 1, 2 (partly), 3 | S–M |
| 2 | In `joinPlayer`, only delete an expired player while in `lobby`; otherwise reconnect them | 5 | S |
| 3 | Per-round `expected` set; re-evaluate completion on detach and kick | 9, 10 | S |
| 4 | `host:advance` carries `{from, questionIndex}` and acks; button shows pending | 11, 12 | S |
| 5 | Player client: `Submission` keyed by question with `.timeout()`; `PlayerSession` union; attach acks on control and display with a "game not found" screen | 3, 17, 18, 19 | M |
| 6 | `kicked` state: server emit + `socket.leave`, client terminal screen, block same-socket rejoin | 7 | S |
| 7 | Reconnect token issued on join, required on rejoin | 6 | S |
| 8 | Extract `transition()` + effects; move both timers behind it; delete dead surface | structural; 4, 8 | M–L |
| 9 | Dispose after `final`; serve CSV from Postgres; boot sweep of `active` rows; persistence queue | 13–16 | M |
| 10 | `useQuizAudio(state, role)` | 20 | S |

Row 1 cannot simply reuse `isHostAuthorized` as it stands. For a session with no `hostUserId` that function falls back to `hostSocketId === socket.id` (`server.ts:691-693`), and the quiz clears `hostSocketId` on disconnect, so an anonymous host could never reclaim the seat. The quiz hosts in `scripts/smoke.ts` and `tests/e2e/helpers/socket.ts:11` connect without a session cookie, so they are exactly that case and would break without the token.

Row 8 should be preceded by characterization tests for the timer paths, since `server.ts` has no unit coverage to catch a regression.

### 1.6 Adjacent observation (not a state-machine issue)

`/host/:pin/results.csv` and `/host/:pin/answers.csv` are answered by the raw HTTP handler before the request reaches Next (`server.ts:276-285`), so the Auth.js middleware never sees them and the handlers do no auth of their own (`server.ts:2816-2871`). Anyone with the PIN can download both files once the game is in `final`. The contents are nicknames, scores and per-answer timings. **Read.** Row 9 above is a natural place to move these behind an authenticated route.

---

## 2. Word Cloud

All findings in this section are **Sub-audit**; the ones marked *spot-checked* I re-read myself. Nothing here was executed.

### 2.1 Session status — already explicit, with gaps around it

`LOBBY → LIVE ⇄ PAUSED → ENDED` is a real transition table (`lib/wordcloud.ts:185-195`). The gaps are in what the table does not govern.

- **Handlers outside the table ignore the status.** `wordcloud:player:join` creates players after `ENDED` (`server.ts:973-1076`), and `wordcloud:host:remove` mutates the cloud after `ENDED` (`server.ts:1158-1187`), against "ENDED (frozen)" in `docs/wordcloud-prd.md:35`.
- **The status write is fire-and-forget.** Memory changes and the room is told (`server.ts:1223-1226`) before the DB write, which only logs on failure (`:1228-1230`). *Spot-checked.* A failed `ENDED` write leaves the row `LIVE`: the CSV route answers 409 (`app/host/wordcloud/[pin]/answers.csv/route.ts:34`) and a restart revives the session.
- **Status of the items already in `docs/techdebt.md`:**
  - **F11 (PAUSED persisted as LIVE) is fixed.** `server.ts:1228` passes the status through and `lib/wordcloud-repo.ts:132-153` writes it unmapped. *Spot-checked.* The techdebt entry can be dropped.
  - **Double validation — still true** (`server.ts:1215`, then `:1223-1224`). *Spot-checked.*
  - **Overloaded `wordcloud:player:rejected` — still true, but the consequence is different from the one recorded.** Every emit targets the acting socket, and the host control page registers no listener for it (`app/host/wordcloud/[pin]/control/page.tsx:114-119`), so host-side rejections are dropped silently, not cross-delivered.
  - **F13 (Maps never cleaned) — still true.** `wordCloudStates` and `wcLastSubmitAt` have no `.delete`.

### 2.2 Player identity — two id schemes for one player

- **Every returning player is locked out after a server restart.** A live player's id is random (`lib/wordcloud.ts:113`); after hydration it is `wcp_<last 7 of the DB id>` (`lib/wordcloud-hydrate.ts:37`). The reconnect path looks up the id the client stored (`server.ts:1020-1042`), misses, falls through to `addPlayerToCloud`, and gets `duplicate_nickname` against the player's own hydrated row. The client shows the terminal `SIGNAL LOST` screen (`app/play/[pin]/wordcloud/page.tsx:139-142`). *Spot-checked.* Q&A does not have this problem because it keys participants by DB id (`server.ts:1396-1414`); that is the fix model.
- **`evicted` is never cleared.** A later successful join does not reset it (`wordcloud/page.tsx:145-152`), so one transient `persistence_failed` strands the player.
- **The join effect appears to re-run on its own result.** The join ack calls `setMe((prev) => ({ ...prev, id }))`, which always produces a new object (`wordcloud/page.tsx:148`); `me` is in the listener's dependency list (`:168`); and `useSocketListener` calls `onConnect` immediately when the socket is already connected (`lib/use-socket-listener.ts:29-32`). Read statically, each ack triggers another join, and each join broadcasts `wordcloud:state` to the room (`server.ts:1039`). *Spot-checked by reading; not observed running.* This is surprising enough that it should be confirmed in a browser's WebSocket frame view before anyone acts on it. The quiz client has the same structure without the loop, because its `rejoin` does not call `setMe`.

### 2.3 Word submission — `counted → persisted → broadcast` with awaits in between

- **The trash check is read before the insert and not re-read after.** `wasTrashed` is sampled at `server.ts:1124`, the insert awaits at `:1126`, and `word:added` is emitted at `:1148`. A trash landing in that window is undone on every client until the next full state.
- **The count is captured before the await** (`server.ts:1114`) and assigned by clients after it, so two same-word submits finishing out of order leave clients one low.
- **A banned word is inserted, then rolled back, then rejected as `session_not_live`** (`server.ts:1124-1144`); each retry adds a `removed=true` row and the player sees a generic failure.

*Explicit shape:* treat a submit as `validate → reserve → persist → commit | rollback`, re-reading state after the await before emitting, and reject banned words before the insert.

---

## 3. Q&A

All findings in this section are **Sub-audit**; the ones marked *spot-checked* I re-read myself. Nothing here was executed. Q&A is the best-structured of the four features: both lifecycles have transition tables (`lib/qa.ts:125-142`), control events are serialized per PIN (`server.ts:1882-1905`), and reconnect survives a restart.

### 3.1 Session — `OPEN ⇄ CLOSED → ENDED`, where `ENDED` is not terminal for everything

- **"Ended" is enforced function by function, and the list has holes.** Ten lib functions check for `ENDED` (`lib/qa.ts:205`, `:281`, `:337`, `:490`, `:507`, `:557`, `:585`, `:674`, `:698`, `:733`). `transitionQuestion` does not (`lib/qa.ts:386-413`, *spot-checked*), so approve, dismiss, restore, answered and archive all work after the session ends; neither does `highlightQuestion` (`:632-648`, *spot-checked*), label assign/unassign (`:356-377`), `editHostReply` (`:612-628`, while `addHostReply` is guarded), or display settings (`server.ts:1815-1844`). After ending, a host can still approve an in-review question onto the public board. The control UI says `BOARD IS VIEW ONLY` (`control-client.tsx:727`) and `lib/qa-hydrate.ts:11-12` says "no transitions allowed, view-only". Whether post-end moderation is intended is a product call; the code and its own labels currently disagree.
- **Submit guards are not re-checked after the insert.** Guards run at `server.ts:1490-1497`, the insert awaits at `:1527`, and the question is added and broadcast at `:1539-1559`. The control queue covers only the six session-control events, so a close or end landing mid-insert still admits the question.
- **`submissionsOpen` is stored but fully derived** from the status (writers at `lib/qa.ts:186`, `:716`, `lib/qa-hydrate.ts:33`, `server.ts:1874`), and "ENDED implies voting closed" is written three times (`lib/qa.ts:717`, `lib/qa-repo.ts:137`, `lib/qa-hydrate.ts:34`). No invalid combination is reachable today.

*Explicit shape:* one `canMutate(state, action)` capability table keyed by session status, consulted by every mutating function, so "what is allowed after ENDED" is a single row someone can read and decide.

### 3.2 Question status

- **`dismissedAt` is never cleared.** Returning to `LIVE` clears only `answeredAt` and `archivedAt` (`lib/qa.ts:397-408`, *spot-checked*; duplicated in `lib/qa-repo.ts:243-257`). A dismissed, restored, approved question exports as `LIVE` with a dismissal time (`lib/qa-csv.ts:95`). The fix belongs in the transition function: timestamps as a function of the target status.
- **The repo validates no transition** (`lib/qa-repo.ts:231-261` is an unconditional update); legality lives only in memory.
- **A moderated participant edit is two separate writes** (`server.ts:1656-1658`). If the status write fails, the DB keeps the new text at `LIVE`, which hydration would publish unreviewed. A code comment at `:1662-1664` accepts this.
- **Decision vs code:** `DECISIONS.md:223-224` says participants can edit anything not `WITHDRAWN`; `lib/qa.ts:514` allows only `IN_REVIEW` and `LIVE`, and the client matches the code.
- **Suspected, not traced:** failed-write rollbacks restore a pre-await snapshot of `highlightedQuestionId` and question status (`server.ts:1594-1597`, `:1668-1669`, `:2155-2161`, `:2289`), which would overwrite a concurrent change in memory while the DB keeps it. Needs a DB failure plus an interleave.

### 3.3 Host seat and host client

- **Host displacement is silent**, as in the quiz. A second attach overwrites the slot (`server.ts:1285`); the old tab gets `forbidden` on every action and no further `qa:host:state`, yet still shows as attached (`control-client.tsx:86`), and its next reconnect steals the slot back.
- **Pending flags can stick.** `controlPending` and `displaySettingsPending` clear only inside the ack (`control-client.tsx:471`, `:497`, `:511`, *spot-checked*); a connection drop mid-request disables close, voting and end until reload. This is the same shape as quiz finding 17.
- **`confirmEnd` stays armed indefinitely** (`control-client.tsx:491`, reset only in the end ack at `:498`), so a single click much later ends the session.
- **`qaStates` and `qaLastSubmitAt` are never deleted** — the same leak as Word Cloud F13 and quiz finding 15, not yet in `docs/techdebt.md`.

---

## 4. WonderWall

All findings in this section are **Sub-audit**; the ones marked *spot-checked* I re-read myself. Nothing here was executed.

### 4.1 Post review — `PENDING → APPROVED ⇄ HIDDEN`, `→ REJECTED`

Encoded as `status` plus `canDisplay`, `position`, two reason fields and five audit timestamps (`prisma/schema.prisma:406-476`).

- **The display invariant holds.** Every write site sets `canDisplay === (status === 'APPROVED')` (`lib/wonderwall-repo.ts:332-333`, `:469-470`, `:484-485`, `:497-498`, `:509-510`, `:523-524`). No path projects an unapproved post. *Spot-checked.*
- **`canDisplay` is derived state kept in sync by convention.** There is no DB `CHECK`, and readers already disagree on the predicate: `canDisplay` alone at repo `:355`, `:369`, `:388`, `:718`; both fields at `:161`, `:250`, `:653`.
- **Transitions are serialized but not validated.** `reviewPost` switches on the *action* and never reads `post.status` (`lib/wonderwall-repo.ts:448-530`). *Spot-checked.* The only legality table is which buttons the control client renders (`control-client.tsx:542-583`), so a stale second tab or a crafted owner request wins instead of being rejected:
  - `restore` on a `PENDING` post puts it on air without an approve.
  - `restore` on a `REJECTED` post yields `APPROVED` with `rejectionReason` still set (restore does not clear it; approve does).
  - a stale `reject` takes an approved post off air; a repeated `approve` re-tops the post and reshuffles the wall.
- **`FAILED` is unreachable.** The route whitelist is `approve | reject | hide | restore` (`app/api/wonderwall/[pin]/posts/[postId]/route.ts:28`, *spot-checked*) and that route is `reviewPost`'s only caller, so the `fail` branch, the `failureReason` plumbing, the FAILED badge and the CSV column are dead.

*Explicit shape:* copy the house pattern — a `Record<PostStatus, Set<PostStatus>>` beside `reviewPost`, checked inside the existing serializable transaction, with `canDisplay` either dropped in favour of the status or pinned by a `CHECK (can_display = (status = 'APPROVED'))`.

### 4.2 Wall lifecycle — a four-state enum with one reachable state

`WonderWallSession.status` is `DRAFT | LIVE | ENDED | ARCHIVED` (`schema.prisma:399-404`), and the only write anywhere in production code is the `create` that leaves it at `DRAFT` (`lib/wonderwall-repo.ts:142`). *Spot-checked by search.* Consequences: the `ENDED`/`ARCHIVED` guard in `submitPost` is dead (`:317-319`), a wall can never be closed (the only stop is the 200-post cap, a non-transactional count-then-create at `:320-323`), the control page shows `DRAFT` while on air (`control/page.tsx:82`), and wall PINs are never released.

### 4.3 Enrichment pipelines — `not started → in flight → ok | failed`

Height measurement is a free-string `measureStatus` plus `measuredAt` (`schema.prisma:462`); content fetch is a row whose absence means "never started".

- **Orphaned `PENDING`.** The "started" write and the result write are separate (`lib/wonderwall-repo.ts:577`, `:583`); a crash between them leaves `Measuring…` on the control surface until the next approve or restore. `measuredAt` means "started" in one state and "finished" in the others.
- **No in-flight dedupe.** The route guard is `measureStatus !== 'OK'` (`posts/[postId]/route.ts:162`), so approving during a measurement launches a second Chromium; last writer wins.
- **The failure reason is discarded.** `measureEmbedHeight` returns a discriminated reason (`lib/wonderwall-measure.ts:87-95`); only the status is stored, and the UI labels every failure `MAY NEED LOGIN TO DISPLAY`, including launch errors and timeouts (`control-client.tsx:496-503`).
- **Content can regress from OK to FAILED.** The content fetch is unguarded (`route.ts:168`), so every hide → restore re-calls Apify; the upsert resets to `PENDING` and a failure overwrites a previously good result (`lib/wonderwall-content.ts:23`, `:48-55`).

*Explicit shape:* one `Enrichment` union persisted as-is — `idle | running{startedAt} | ok{at, value} | failed{at, reason}` — with "start" as a conditional update (`WHERE status <> 'running'`) and a stale-`running` timeout.

### 4.4 Control-client mutation state

One `busyId` covers three kinds of mutation (`control-client.tsx:86-90`): acting on post B while A is in flight overwrites it, and A's `finally` clears it, re-enabling B mid-request and lifting the poll guard (`:107`, `:116`, `:182`). `HeightFitPreview` has no `key` (`:539`), so an unsaved drag on one post can carry to another post with the same stored height.

---

## 5. Non-realtime flows

**Sub-audit**, with the first three *spot-checked*.

1. **Reset token — `issued → used | expired` is check-then-act.** The route reads the token and checks `used` / `expires` (`app/api/auth/reset/[token]/route.ts:31-36`), spends a bcrypt cost-12 hash, then does an unconditional `update` (`:40-50`). Two concurrent POSTs both pass and both set a password. *Spot-checked.* Fix: `updateMany({ where: { id, used: false, expires: { gt: now } } })` and require `count === 1` inside the transaction. Sibling tokens for the same user are also not invalidated on issue or on use, so older links keep working for their full 30 minutes.
2. **Quiz launch has no failure state.** `launch()` sets `launching`, emits `host:create`, and reads `res.pin` unconditionally (`app/host/quiz/new/page.tsx:197-212`). The server can ack `{ ok: false, reason: 'invalid-quiz' }` (`server.ts:762`) — for instance for a title over 100 characters (`server.ts:209-211`), which the client does not check and the input does not limit (`page.tsx:325-330`). The result is a projector window on `/host/undefined/display` and a push to `/host/undefined/control`, which, per quiz finding 3, would render as a live-looking lobby (that page was not opened to confirm). `launching` is never reset and the emit has no timeout. *Spot-checked.*
3. **PIN ownership has no single authority.** *Spot-checked.* Three hand-written fan-outs disagree: `allocatePin` checks four tables (`lib/pin-allocator.ts:35-48`); `lookup-pin` checks four with "quiz wins" and does not look at `GameSession.status` (`app/api/lookup-pin/route.ts:21-37`); `/play/[pin]` checks three and omits WonderWall (`app/play/[pin]/page.tsx:9-17`). Quiz PINs are allocated by the synchronous path, which checks memory only (`lib/game.ts:76`, `lib/pin-allocator.ts:53-61`) — and the only in-memory set registered is the quiz's own (`lib/game.ts:69` is the sole `registerActivePinsProvider` call), while `GameSession.pin` is `@unique` and rows are never deleted. So a new quiz can draw a PIN that
   - already has an old `GameSession` row: the insert rejects, `sessionDbFailed` is set, and that game's history is silently lost; or
   - belongs to a live Word Cloud, Q&A or WonderWall room: both rows then exist and `lookup-pin` routes that room's participants to the quiz permanently.

   The odds per launch are roughly (rows ever created) / 900 000 and only grow, since PINs are never retired. *Explicit shape:* one `resolvePin(pin) → { activity, status } | null` used by all three call sites, and a quiz allocation that goes through `allocatePin`.
4. **Auth forms: `pending` is not cleared when `fetch` throws.** No `try/finally` in `app/reset/page.tsx:22-28`, `app/reset/[token]/ResetTokenClient.tsx:29-34`, `app/signup/SignUpClient.tsx:49-60`; the submit button stays disabled after a network error.
5. **Quiz builder has no `loading` or `dirty` state.** If loading `?quiz=<id>` fails, `savedId` stays `null`, so SAVE creates a duplicate (`app/host/quiz/new/page.tsx:77-110`, `:235-236`); a late success overwrites edits made in the meantime. `save()` has `try/finally` with no `catch`, so a network error gives no feedback (`:222-259`).
6. **`/join` has no timeout on the `player:join` ack** (`app/join/page.tsx:79-97`); `pending` stays set until it arrives.

---

## 6. Patterns already in the repo worth copying

These are the house style the fixes above should follow, rather than introducing a state-machine library.

| Pattern | Where |
|---|---|
| Transition table as `Record<Status, ReadonlySet<Status>>` with one `isValidTransition` | `lib/wordcloud.ts:185-195`, `lib/qa.ts:125-142` |
| State tagged with the thing it belongs to, so it expires by itself | `pendingAnswer { question, option }` in `quiz-client.tsx:29-32` |
| Discriminated-union results instead of nullable fields | `MeasureResult` (`lib/wonderwall-measure.ts:29-31`), `ApifyFetchResult` (`lib/wonderwall-apify.ts:24`), `ErrorState` (`app/signup/SignUpClient.tsx:9-13`) |
| Literal types that make the invariant unrepresentable when violated | `WonderWallPublicPost` with `status: 'APPROVED'; canDisplay: true` (`lib/wonderwall-repo.ts:38-49`) |
| Validate the whole precondition inside the transaction | `reorderApprovedPosts` (`lib/wonderwall-repo.ts:643-671`) |
| In-flight ref + `try/catch/finally` on a submit | `app/play/[pin]/wonderwall/page.tsx:129-161` |

## Appendix: reproduction script

Run from a scratch directory containing unmodified copies of `lib/game.ts` and `lib/types.ts`, with these stubs beside them: `config.ts` exporting `{ playerCap: 50 }`, `pin-allocator.ts` returning random six-digit PINs, `profanity.ts` exporting `isClean = () => true`, and `session-repo.ts` whose `createSessionRecord` never resolves (the same behaviour as the `vi.mock` at the top of `lib/game.test.ts`). Executed with `npx tsx`.

```ts
import * as g from './game';

const quiz = { title: 't', questions: [0, 1, 2].map((i) => ({
  id: `q${i}`, type: 'multiple' as const, text: `Q${i}`, options: ['a', 'b', 'c', 'd'],
  correct: 0 as const, timeLimit: 20, doublePoints: false })) };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const join = (game: g.GameSession, names: string[], prefix: string) =>
  names.map((n, i) => { const r = g.joinPlayer(game.pin, `${prefix}${i}`, n); return r.ok ? r.player.id : ''; });

async function main() {
  { // Finding 5: rejoin after grace mid-game deletes the player, then rejects
    g.setReconnectGraceForTesting(20);
    const game = g.createGame(quiz, { playerCap: 10 });
    const [ana] = join(game, ['Ana', 'Ben'], 's');
    g.startGame(game);
    g.submitAnswer(game, ana, 0);              // Ana: 1000 points
    g.detachSocket('s0');
    await sleep(40);
    console.log(g.joinPlayer(game.pin, 's0b', 'Ana'));   // { ok: false, error: 'Game already started' }
    console.log(g.leaderboard(game));                    // Ben only
    console.log(g.exportAnswersCsv(game).includes('Ana'), game.answers.get(0)!.length);   // false 1 — rows gone, record orphaned
    g.setReconnectGraceForTesting(30_000);
  }
  { // Finding 9: early lock when an answerer disconnects
    const game = g.createGame(quiz, { playerCap: 10 });
    const [a, b] = join(game, ['A', 'B', 'C'], 'x');
    g.startGame(game);
    g.submitAnswer(game, a, 0); g.detachSocket('x0');
    g.submitAnswer(game, b, 1);
    console.log(game.phase);                             // 'reveal' — C never answered
  }
  { // Finding 9 (kick variant): kicked player's answer still counts
    const game = g.createGame(quiz, { playerCap: 10 });
    const [a, b] = join(game, ['A', 'B', 'C'], 'k');
    g.startGame(game);
    g.submitAnswer(game, a, 2); g.kickPlayer(game.pin, a);
    console.log(g.distribution(game));                   // [0, 0, 1, 0]
    g.submitAnswer(game, b, 0);
    console.log(game.phase);                             // 'reveal'
  }
  { // Finding 10: last unanswered player leaves; nothing re-evaluates
    const game = g.createGame(quiz, { playerCap: 10 });
    const [a] = join(game, ['A', 'B'], 'm');
    g.startGame(game);
    g.submitAnswer(game, a, 0); g.detachSocket('m1');
    console.log(game.phase);                             // 'question'
  }
  { // Finding 11: auto-lock lands just before the host's click
    const game = g.createGame(quiz, { playerCap: 10 });
    join(game, ['A', 'B'], 'r'); g.startGame(game);
    g.lockQuestion(game);                                // timer / all-answered path
    console.log(g.advance(game));                        // 'leaderboard' — reveal skipped
  }
  { // Finding 12: double click from the leaderboard
    const game = g.createGame(quiz, { playerCap: 10 });
    join(game, ['A', 'B'], 'd'); g.startGame(game);
    g.advance(game); g.advance(game);                    // → reveal → leaderboard
    console.log(g.advance(game), g.advance(game));       // 'question' 'reveal'
    console.log(game.answers.get(game.questionIndex)!.length);   // 0
  }
  { // Findings 13, 15: finalize skipped while pending; game never disposed
    const game = g.createGame(quiz, { playerCap: 10 });
    join(game, ['Y'], 'p'); g.startGame(game);
    g.endByHostLeft(game);
    console.log(game.sessionDbId, game.finalized, !!g.getGame(game.pin));   // null undefined true
    console.log(g.listGames().length);                   // 7 — every game this script created is still held
  }
  process.exit(0);
}
main();
```

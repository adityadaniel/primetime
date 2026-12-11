# Mid-Game Player Disconnect Risk Audit

**Date:** 2026-12-11 · **Pinned to commit:** `a1ea9fb` (all `file:line` references are against this commit)

**Scope:** Real-time player disconnect, reconnect, and mid-game recovery paths across `server.ts`, `lib/game.ts`, `lib/socket.ts`, `lib/use-socket-listener.ts`, `app/join/page.tsx`, `app/play/[pin]/*`, and shared Socket.IO transport/HTTP lifecycle.

**Related:** Overlaps with and extends the reconnect/lifecycle defects catalogued in `docs/reviews/2026-11-21-implicit-state-machines-audit.md`.

---

## Summary Table

| # | Severity | Activity | Summary | Key Locations |
|---|---|---|---|---|
| 1 | Critical | Quiz | Half-open socket race permanently evicts reconnecting player with `"Nickname taken"` | `lib/game.ts:320-339`, `server.ts:302-311`, `app/play/[pin]/quiz-client.tsx:174-196` |
| 2 | Critical | Quiz | 30s reconnect grace permanently deletes & locks out mid-game players (and loses host-pause asymmetry) | `lib/game.ts:24-25, 254-258, 328-341, 555-605`, `app/play/[pin]/quiz-client.tsx:187-190` |
| 3 | Critical | Quiz | Dropped `player:answer` ack permanently disables answering for the rest of the game; send-buffer race on reconnect | `app/play/[pin]/quiz-client.tsx:210-224`, `app/play/[pin]/player-views.tsx:207` |
| 4 | Critical | WordCloud (shared server) | Infinite `wordcloud:player:join` + full-room broadcast loop saturates shared Node server | `app/play/[pin]/wordcloud/page.tsx:148, 155-166`, `lib/use-socket-listener.ts:28-31` |
| 5 | Critical | Quiz / Shared server | Uncaught `URIError` in `matchResultsCsv` / `matchAnswersCsv` crashes entire Node process | `server.ts:276-285, 2802-2814` |
| 6 | High | Quiz | Uncoalesced `O(N²)` broadcasts on `disconnect` and `player:join` trigger cascading reconnect storms | `server.ts:708-728, 852, 2735`, `app/join/page.tsx:83`, `app/play/[pin]/quiz-client.tsx:206` |
| 7 | High | Quiz | Premature question auto-lock when players disconnect mid-question (numerator/denominator bug) | `lib/game.ts:504-508` |
| 8 | High | Quiz / Shared | No client disconnect UX, no `connectionStateRecovery`, no mobile wake-up handling, websocket-first timeout penalty | `lib/socket.ts:18-23`, `server.ts:302-311`, `app/play/[pin]/quiz-client.tsx` |
| 9 | High | Quiz | Unauthenticated `host:attach` and multi-tab host closes pause/end the game for all players | `server.ts:766-782, 2714-2733` |
| 10 | Medium | Shared | Strict Socket.IO `allowRequest` origin allowlist breaks LAN / local-IP / Tailscale unless env vars match | `server.ts:185-198, 301-311` |
| 11 | Medium | Quiz | Tab-scoped `sessionStorage` without `try/catch`, unguarded SSR DB query on `/play/[pin]` reload, no `/join` emit timeout | `app/join/page.tsx:83-99`, `app/play/[pin]/quiz-client.tsx:157-162`, `app/play/[pin]/page.tsx:5-19` |
| 12 | Medium | Quiz | Cross-game `personal` event leakage on singleton socket; silent `host:kick`; dead `reapStalePlayers` & unbounded `games` Map | `lib/socket.ts:17`, `server.ts:804-809, 844`, `app/play/[pin]/quiz-client.tsx:167`, `lib/game.ts:64, 260-270` |

---

## Critical Risks

### 1. Stale half-open socket race permanently evicts reconnecting players with `"Nickname taken"`
- **Where:** `lib/game.ts:320-339`, `server.ts:302-311, 839`, `app/play/[pin]/quiz-client.tsx:174-196`
- **Mechanism:**
  - Socket.IO defaults to `pingInterval: 25_000` + `pingTimeout: 20_000`. On a silent network drop (Wi-Fi → cellular handoff, NAT drop, mobile sleep without TCP FIN), the server keeps the old socket `s1` marked `existing.connected = true` for up to **45 seconds**.
  - Meanwhile, the player's phone reconnects with a new socket `s2` (or reloads the page) within 1–3s and emits `player:join(pin, me.nickname)`.
  - Even though the client stores `bc:player:${pin}` (`playerId`) in `sessionStorage`, `quiz-client.tsx` never sends `playerId` and `joinPlayer()` only matches by `nickname`.
  - Because `s1` has not timed out yet, `lib/game.ts:325` hits `if (existing.connected) return { ok: false, error: 'Nickname taken' }`.
  - `quiz-client.tsx:188` immediately calls `setEvicted('Nickname taken')`, trapping the player on a terminal **"SIGNAL LOST"** screen with no retry.
- **Fix:** Pass `playerId` (or a per-join reconnect token) in `player:join` (matching WordCloud/Q&A). When `existing.id === providedPlayerId`, forcibly detach/evict the stale socket `s1` and rebind `s2`, even if `existing.connected` is still `true`. Clear `evicted` on recovery or retry transient errors.

### 2. 30-second reconnect grace permanently deletes mid-game players (and breaks host-pause asymmetry)
- **Where:** `lib/game.ts:24-25, 254-258, 328-341, 555-605`, `app/play/[pin]/quiz-client.tsx:187-190`
- **Mechanism:**
  - `RECONNECT_GRACE_MS` is `30_000` (30s). If a player's phone auto-locks while the host speaks on a reveal/leaderboard screen, they switch apps for >30s, or Wi-Fi / Cloudflare Tunnel blips for >30s:
    1. `joinPlayer()` sees `!isWithinReconnectGrace(existing)` and deletes the player from `game.players` (`lib/game.ts:329`), wiping their score/streak and silently dropping them from `exportResultsCsv()` / `exportAnswersCsv()`.
    2. It then hits `if (game.phase !== 'lobby') return { ok: false, error: 'Game already started' }` (`lib/game.ts:341`).
    3. The client enters the terminal `evicted` state; its `REJOIN` link navigates to `/join`, which also fails with `"Game already started"`.
  - **Asymmetry with host pause:** `HOST_GRACE_MS` is `60_000` (60s). A shared 35s Wi-Fi/tunnel outage lets the host resume cleanly while every player whose socket dropped >30s earlier is permanently evicted.
- **Fix:** Only enforce the 30s slot-expiry grace during `phase === 'lobby'` (where freeing capacity for new joiners matters). Once `phase !== 'lobby'`, no new players can join anyway — retain `game.players` entries for the lifetime of the game and allow `playerId`-authenticated reconnects at any time before `final`.

### 3. Dropped `player:answer` ack permanently disables answering for the rest of the game
- **Where:** `app/play/[pin]/quiz-client.tsx:210-224`, `app/play/[pin]/player-views.tsx:207`
- **Mechanism:**
  - `submit()` sets `setSubmitting(true)` and calls `socket.emit('player:answer', ...)` without `.timeout(...)`.
  - `setSubmitting(false)` is only called inside the ack callback (`quiz-client.tsx:218`) — never on `disconnect`, `connect`, or question/phase changes.
  - If the socket drops mid-flight, Socket.IO never invokes the ack callback. `submitting` stays `true` forever, and `player-views.tsx:207` (`disabled={answered || submitting}`) permanently disables all answer tiles for every subsequent question until a full page reload.
  - **Send-buffer race:** If a player taps while `socket.connected === false`, Socket.IO buffers `player:answer` and flushes it on reconnect before `rejoin()` (`player:join`) rebinds `socketToPlayer` on the server → rejected with `"Not in game"`.
- **Fix:**
  1. Guard `submit()` when `!socket.connected`.
  2. Use `socket.timeout(5000).emit('player:answer', ...)` to roll back `submitting` and `pendingAnswer` on timeout.
  3. Reset `submitting` and `pendingAnswer` whenever `state?.questionIndex`, `state?.phase`, or socket disconnect/reconnect changes.

### 4. Infinite `wordcloud:player:join` loop can saturate the shared server and drop all players
- **Where:** `app/play/[pin]/wordcloud/page.tsx:148, 155-166`, `lib/use-socket-listener.ts:28-31`, `server.ts:1039`
- **Mechanism:**
  - Inside `join()`'s ack callback, `setMe((prev) => (prev ? { ...prev, id: ok.playerId } : prev))` always creates a new object reference.
  - `me` is in `useSocketListener`'s dependency array (`[socket, pin, me, wordsPerPlayer, showToast]`).
  - Each ack re-runs `useSocketListener`'s effect; because `socket.connected` is `true`, it immediately calls `join()` again → server executes the reconnect path and broadcasts `wcEmitState(state)` to the entire room → ack calls `setMe(...)` again → infinite emit/broadcast loop for every WordCloud player.
  - Because Quiz, WordCloud, and Q&A share a single Node.js process (`server.ts`), an active WordCloud session can starve the event loop and cause ping timeouts across all rooms.
- **Fix:** Only update `me` when `prev.id !== ok.playerId` (return `prev` unchanged otherwise), or replace `me` in `useSocketListener` deps with stable primitive deps (`[socket, pin, me?.nickname, wordsPerPlayer, showToast]`).

### 5. Uncaught `URIError` in CSV route matchers can crash the entire Node server and drop every live game
- **Where:** `server.ts:276-285, 2802-2814` (contrast with `lib/serve-upload.ts:34-38`)
- **Mechanism:**
  - `matchResultsCsv` and `matchAnswersCsv` run synchronously at the top of `http.createServer`'s request listener and call `decodeURIComponent(m[1])` without `try/catch`.
  - A single malformed request (e.g., `GET /host/%ZZ/results.csv` from a crawler/scanner on `live.theprimetime.id`) throws an uncaught `URIError` and terminates the Node process.
  - Because active Quiz sessions live exclusively in the in-memory `games` Map (`lib/game.ts:64`) with no DB hydration path, a process crash instantly destroys all active games (`"Game not found"` on reconnect).
- **Fix:** Wrap `decodeURIComponent` in `try/catch` (returning `null` on error) and add a top-level request error guard in `createServer`.

---

## High Risks

### 6. Uncoalesced `O(N²)` broadcasts on `disconnect` and `player:join` trigger cascading reconnect storms
- **Where:** `server.ts:708-728, 852, 2735`, `app/join/page.tsx:83`, `app/play/[pin]/quiz-client.tsx:206`
- **Mechanism:**
  - `player:answer` coalesces broadcasts (`scheduleBroadcast(..., 250ms)`), but `player:join` (`server.ts:852`) and `disconnect` (`server.ts:2735`) still invoke synchronous uncoalesced `broadcast(pin, 'membership')`.
  - Joining via `/join` → `router.push('/play/[pin]')` emits `player:join` twice on the same socket, triggering two full-room broadcasts per player.
  - When 120–150 players hit a brief venue Wi-Fi or Cloudflare Tunnel hiccup and reconnect together:
    - 150 disconnects + 150 reconnects = 300 full `broadcast()` calls → ~90,000 `state`/`personal` emits + ~22,500 `event:reconnected` emits + 300 `leaderboard()` sorts in ~1–2 seconds.
    - This spikes event-loop delay and uplink congestion, causing further `pingTimeout` drops in a self-reinforcing reconnect loop.
- **Fix:**
  - On `player:join`, emit `state` + `personal` directly to the joining/reconnecting socket immediately, and call `scheduleBroadcast(pin, 'membership')` for the rest of the room.
  - On `disconnect`, use `scheduleBroadcast(pin, 'membership')` (reserve immediate `broadcast` for `event.type === 'host'` pause/end transitions).
  - Avoid the duplicate `player:join` when `/play/[pin]` mounts on the already-joined singleton socket (or provide a lightweight targeted sync event).

### 7. Premature question auto-lock when players disconnect mid-question (including a counting bug)
- **Where:** `lib/game.ts:504-508`
- **Mechanism:**
  ```ts
  const allAnswered =
    records.length >= Array.from(game.players.values()).filter((p) => p.connected).length;
  ```
  - **Bug A (numerator/denominator mismatch):** `records` includes answers from players who answered and then disconnected. With 3 players (A, B, C), if A answers, A disconnects, and B answers: `records.length` (2) `>= connected.length` (2: B & C) → locks the question immediately while connected player C has not answered yet.
  - **Bug B (transient drop forfeiture):** If a player briefly disconnects during a 20s question and everyone else answers in 3s, the question locks immediately before the dropped player can reconnect inside their grace window.
- **Fix:** Check `connectedPlayers.every((p) => answeredIds.has(p.id))` (with `connectedPlayers.length > 0`), rather than comparing raw `records.length` against `connected.length`.

### 8. No connection-status UX, no mobile wake-up handling, and suboptimal Socket.IO transport settings
- **Where:** `lib/socket.ts:18-23`, `server.ts:302-311`, `app/play/[pin]/quiz-client.tsx`
- **Mechanism:**
  - **Invisible disconnect:** `quiz-client.tsx` does not listen for `disconnect`, `connect_error`, or `reconnect_attempt`. The local `Countdown` keeps ticking and answer tiles appear clickable while the socket is dead.
  - **No `connectionStateRecovery`:** Socket.IO v4.8.1 supports `connectionStateRecovery`, which transparently restores brief drops with the same socket ID and missed packets without firing `disconnect` / `player:join`. It is not enabled on `new Server(...)`.
  - **Websocket-first timeout penalty:** `transports: ['websocket', 'polling']` forces every reconnect on WS-hostile venue Wi-Fi/proxies to wait through the WebSocket connection timeout (default 20s) before falling back to polling, consuming most of the 30s grace window.
  - **No `visibilitychange` / `online` / `pageshow` nudges:** On iOS Safari / Android Chrome, waking a phone from sleep can leave Socket.IO sitting in exponential backoff or holding a zombie socket for seconds while the question timer runs out.
- **Fix:**
  - Enable `connectionStateRecovery` on `new Server(...)` (e.g., `maxDisconnectionDuration: 2 * 60 * 1000`).
  - Render a non-destructive `"RECONNECTING…"` banner on `disconnect` and guard submissions until `connect` + `rejoin` succeeds.
  - Add `visibilitychange` / `online` listeners to call `socket.connect()` if disconnected (or trigger a state sync).
  - Use `['polling', 'websocket']` or a shorter client connect `timeout` (e.g., `5000`ms) so fallback on captive Wi-Fi does not burn 20s.

### 9. Unauthenticated `host:attach` and multi-tab host disconnects disrupt all players
- **Where:** `server.ts:766-782, 2714-2733`
- **Mechanism:**
  - Unlike WordCloud/Q&A (`isHostAuthorized`), Quiz `host:attach` has no auth or ownership check — any socket knowing the projected 6-digit PIN can emit `host:attach(pin)` to steal `game.hostSocketId`, pause/end the game, or kick players.
  - Accidentally opening `/host/[pin]/control` in a second tab and closing that second tab makes `detachSocket` clear `game.hostSocketId` and pause the game for all players (ending it after 60s), while the original tab's controls silently stop working.
- **Fix:** Track `hostUserId` (or a host token) on `GameSession` and authorize `host:attach` via `isHostAuthorized`, or track a set of authorized host sockets so closing a duplicate tab does not pause the room.

---

## Medium Risks

### 10. Socket.IO `allowRequest` origin allowlist breaks LAN / local-IP / Tailscale unless env vars match
- **Where:** `server.ts:185-198, 301-311` vs `DEPLOYMENT.md` §1
- **Mechanism:** `buildSocketAllowedOrigins()` only permits `http://localhost:4321`, `NEXT_PUBLIC_SITE_URL`, and `NEXTAUTH_URL`. In LAN mode (`http://192.168.x.x:4321`) or `http://127.0.0.1:4321` without matching env vars, WebSocket handshakes and reconnects carrying an `Origin` header are rejected by `allowRequest`.
- **Fix:** Allow same-host origin matching `req.headers.host` (or log a clear startup warning if LAN IP mode is used without `NEXT_PUBLIC_SITE_URL`).

### 11. Fragile client identity persistence (`sessionStorage`) + unguarded DB call on `/play/[pin]` reload
- **Where:** `app/join/page.tsx:83-99`, `app/play/[pin]/quiz-client.tsx:157-162`, `app/play/[pin]/page.tsx:5-19`
- **Mechanism:**
  - `sessionStorage` is tab-scoped and lost if a mobile user re-scans the QR code into a new tab or the OS discards the tab; `sessionStorage.setItem` also lacks `try/catch`.
  - If a player hard-refreshes `/play/[pin]` during a Postgres hiccup (even for an in-memory quiz with `ENABLE_SESSION_PERSISTENCE=false`), `detectSessionType()` in `app/play/[pin]/page.tsx` has no `try/catch` and throws an HTTP 500 instead of falling through to `<QuizClient />`.
  - In `app/join/page.tsx:83-99`, `socket.emit('player:join', ...)` also has no `.timeout(...)`, leaving the form stuck on `JOINING…` if the socket drops mid-join.
- **Fix:** Mirror player credentials to `localStorage` (with PIN scoping and `try/catch`), wrap `detectSessionType()` Prisma queries in `try/catch`, and add `.timeout(...)` to `/join`'s socket emit.

### 12. Cross-game `personal` event leakage, silent `host:kick`, and unbounded in-memory Maps
- **Where:** `lib/socket.ts:17`, `server.ts:804-809, 844`, `app/play/[pin]/quiz-client.tsx:167`, `lib/game.ts:64, 260-270`
- **Mechanism:**
  - `player:join` never leaves previous `pin:*` rooms on the singleton socket, and `onPersonal` (`quiz-client.tsx:167`) does not filter by `pin` — switching games in the same tab lets the old game overwrite `personal` state.
  - `host:kick` (`server.ts:804-809`) removes the player from `game.players` but never calls `socket.leave('pin:' + pin)` or emits an eviction notice; the player stays in the UI until their next answer fails with `"Not in game"`.
  - `reapStalePlayers` is dead code (only called in tests), and finished `games` entries are never evicted from memory.

---

## Recommended Fix Priority

1. **Immediate (highest player-facing impact):**
   - **#1** Authenticate `player:join` reconnects with `playerId` and force-replace stale connected sockets.
   - **#2** Stop deleting/blocking mid-game players after 30s (`phase !== 'lobby'`).
   - **#3** Add `.timeout()` to `player:answer` (and `/join`) and reset `submitting`/`pendingAnswer` on disconnect/question change.
   - **#4** Fix the WordCloud `setMe` infinite rejoin loop (affects the shared server).
   - **#5** Wrap `decodeURIComponent` in `matchResultsCsv` / `matchAnswersCsv`.
2. **Next (resilience under load & flaky venue Wi-Fi):**
   - **#6** Coalesce `membership` broadcasts on `player:join` and `disconnect`, and eliminate the duplicate `/join` → `/play/[pin]` join broadcast.
   - **#7** Fix the `allAnswered` check in `submitAnswer()` to verify every connected player is in `answeredIds`.
   - **#8** Enable Socket.IO `connectionStateRecovery`, add a visible `"RECONNECTING…"` banner, and add `visibilitychange`/`online` reconnect nudges.
3. **Hardening:**
   - **#9–#12** Authorize `host:attach`, add `try/catch` in `app/play/[pin]/page.tsx`, handle `host:kick` socket eviction, and clean up ended games.

# @cad0p/pi-heartbeat

Non-blocking timers and heartbeats for [pi](https://github.com/badlogic/pi-mono) agents.

`pi-heartbeat` replaces blocking `sleep` waits with timers that return immediately, so the agent can pause work without freezing the session.

## What is pi?

[Pi](https://github.com/badlogic/pi-mono) is an AI coding agent CLI (`@earendil-works/pi-coding-agent`).

You run AI models in an interactive terminal, and the agent executes tools/commands while you chat with it. In that environment, `bash` calls like `sleep 60` block the active turn and prevent interaction until the command finishes.

This extension gives the agent non-blocking waiting primitives (`timer`, `heartbeat`) so it can schedule follow-ups and return to idle immediately.

## Why this extension?

Without this extension, waits are usually implemented with shell `sleep`, polling loops, or long-running turns. That causes:

- blocked chat while waiting
- poor UX for long builds/deploys
- brittle polling logic in bash

With `pi-heartbeat`:

- waits are non-blocking
- timers can be canceled
- follow-up messages include explicit context about what to check next

## Install

```bash
pi install npm:@cad0p/pi-heartbeat
```

Or add to your `settings.json`:

```json
{
  "packages": ["npm:@cad0p/pi-heartbeat"]
}
```

## Prerequisites

- [pi](https://github.com/badlogic/pi-mono) installed and working
- A pi session where the agent can call tools
- Extension installed via `pi install` or `settings.json`

## Tools

### `timer`

One-shot wake-up after `N` seconds.

```text
timer(seconds: 60, message: "Check if build #42 finished — run gh run view 42")
timer(seconds: 120, message: "Retry deploy check", id: "deploy-check-2")
```

- returns immediately (non-blocking)
- wakes the agent once when the timer expires
- supports multiple simultaneous timers
- optional `id` for named cancellation; an `id` whose timer is still armed is refused, so no wait disappears unsaid
- may not wait longer than what keeps the model's prompt cache, 30 minutes for most models (see [Limits](#limits))

### `cancel_timer`

The agent takes back a timer it set, for one: to set it anew under the same `id`. It answers like `/cancel-timer <id>`.

```text
cancel_timer(id: "deploy-check-2")
```

### `heartbeat`

Periodic wake-up every `N` seconds until stopped.

```text
heartbeat(action: "start", interval_seconds: 30, message: "Check deploy status")
heartbeat(action: "status")
heartbeat(action: "stop")
```

- wakes the agent repeatedly with the provided message
- only one heartbeat can be active at a time
- starting a new heartbeat replaces the previous one
- an interval may not be longer than that either

### `/cancel-timer`

Manual timer/heartbeat control from chat.

```text
/cancel-timer            # list active timers
/cancel-timer <id>       # cancel specific timer
/cancel-timer heartbeat  # stop heartbeat
/cancel-timer all        # cancel all timers + heartbeat
```

Use this when you need immediate control without waiting for the next trigger.

### Surviving `/reload`

Armed timers and the heartbeat survive `/reload`: a timer keeps its original deadline, a fire that lands during the reload is delivered once by the reloaded session that adopts it (a detach no reload adopts is retired after 5 minutes, and the next start or reload re-arms the work from the session's log instead), a heartbeat keeps at most one queued tick, and ids continue (`timer-N+1`, next heartbeat number). Replacing the session (`new`, `resume`, `/fork`) clears them as before; a quit keeps them, and the next process re-arms them the way it does after a crash (see "Surviving a restart").

The code being reloaded from decides this. The first `/reload` after updating from an older version still clears timers and the heartbeat; every later reload keeps them.

If the extension is loaded twice into the same session, the second copy keeps its timers separate from the first, and those timers do not survive `/reload`.

### Surviving a restart

Armed work is also written to the session, one custom entry per action, so a new pi process can pick it up. Custom entries never reach the model. When a process opens the session — after a crash, a `kill -9` or a reboot, or a `resume` — it replays them:

- a timer **still due** re-arms for its remaining time, counted from when it was armed: a restart never extends a wait
- a timer that **came due while pi was not running** wakes the agent once, with every overdue timer in one message:

  ```text
  ⏰ timer-27 fired 35 min late (due 14:05; pi was not running): check CI
  ⏰ 2 timers fired while pi was not running:
  - timer-27: 35 min late, due 14:05: check CI
  - timer-31: 1 h 20 min late, due 2026-10-26 14:20: check deploy
  ```

  A due date that is not today is written out in full, a gap of days reads as days, oldest first, and there is no age bound: press Esc to stop the turn. The `fire` is written before the wake, so a crash during that turn does not fire it again.
- a **heartbeat** resumes: one catch-up ping if a tick was missed, then its normal interval from the last tick it recorded. The number continues (`#2` after `#1`); the tick count itself picks up where it left off after a `/reload`, and after a crash from the last tick the session recorded, since a tick is not written on every pass
- ids continue (`timer-N+1`, next heartbeat number), so a new timer cannot replace a re-armed one

Replacing the session (`new`, `resume`, `/fork`) writes one `clear` naming the timers and the heartbeat that process was holding, and only those — so the replacement session revives nothing, while a second pi process on the same session file cannot cancel a timer the first one is still counting down unless both use the same timer id, auto ids included (both continue `timer-N+1` from the same log). A **quit writes no `clear`**: pi reports Ctrl+C, Ctrl+D, SIGHUP and SIGTERM as `quit`, so an interrupted process leaves its armed work to the next process exactly like a crash. The trade-off is that a deliberate `/quit` followed by reopening the session revives that work too: stop the heartbeat or cancel the timer before quitting if it should not come back. The same trade-off covers subagent child sessions, whose teardown in the parent's process is also a `quit`: a child's armed records stay in its transcript, a resume in that process restores nothing, and only a process that opens that file after the owner process has died re-arms them. An explicit `heartbeat stop`, `cancel_timer` or `/cancel-timer all` writes its own record, so it wins over both the quit and the reopen. The heartbeat is one per session file, so a second process that starts one replaces the first one's in the log; a stop only ends the heartbeat its own process started, so it never erases the one another process started after it. A `/fork` writes that `clear` into the parent file, so reopening the parent revives nothing either, and the fork empties its own copy of the parent's log before replaying it.

The replay reads every branch of the session file in the order the actions were written, not only the branch you are on. Navigating the tree (`/tree`, a rewind to an earlier entry) never cancels a running timer, so it does not change what a restart restores either: a timer that fired or was cancelled, or a heartbeat that was stopped, stays that way even if its record is now on an abandoned branch, and a timer still pending or a heartbeat still running there resumes, after a restart or a late `/reload` alike.

Durability is at-least-once where a repeat is the safe failure and at-most-once where it is not. A `clear` cut off by a crash can re-arm one cancelled timer, a `fire` cut off the same way can repeat one wake, a torn `arm` is a timer that never existed, and a torn last line is repaired before the first record of the new process is written. In the other direction the `fire` is durable *before* its wake is delivered, so a crash inside that window loses the one wake instead of repeating it.

Work whose recorded owner is still alive (another pi process, or the same pid before a restart) is never taken from it. The one exception is a `/reload` whose detach grace expired: the record names this very process and nothing else is counting the timer down, so the reload reclaims it — and only records that pass that test.

Two cases where nothing re-arms, both deliberate: a second copy of the extension on the same session neither replays nor writes (the copy that owns the session key does), and a registry entry written by a newer version is replaced rather than read, so that activation keeps its timers in memory only. Two pi processes opening the same session file at the same instant are not reconciled: both replay and both arm, and the later `arm` for an id wins on disk.

### Background work

While timers are armed, the heartbeat runs, or a heartbeat tick or one-shot timer fires during a `/reload` gap and waits to be delivered, the session has background work. The extension registers itself as the `pi-heartbeat` provider of `@cad0p/pi-background-work`, so consumers such as `bg_wait` see it. Items are `timer:<id>`, `heartbeat:<n>`, `pending:<seq>` for a queued tick or timer, and `pending:legacy-<i>` for one queued before sequence numbers existed. The extension also registers a display provider, so the package's `bg-work` footer describes the work instead of counting it: one timer reads `timer-1 0:42`, several read `2 timers: timer-1 0:42, timer-2 1:05`, and a running heartbeat leads with the time to its next tick (`heartbeat 4:30 · 2 timers: …`). A queued wake folds into the timer or heartbeat that owes it; a wake that cannot be attributed reads `wake queued`. Timer ids must be 1-200 as counted by the schema library that compiles the tool schema, and at most 250 UTF-16 units, with no edge whitespace and no control characters. The library's count is neither UTF-16 units nor exactly UAX #29 grapheme clusters, so the tool's 200 and the manager's 250 measure different things: an id can pass the schema and still be refused by the manager, whose refusal names the units it counts and whose 250-unit check is what keeps `timer:<id>` inside the package's 256-unit budget. The provider skips any armed id the package would still reject, so one bad id does not fail a listing.

### In Pi Roam and bb

`pc/` is the same for the two apps a [piercloud](https://piercloud.net) runs: a Pi Roam plugin and bb's durable half. The wakes, the countdown and the answers of `/cancel-timer` come from `src/words.ts`, so they read as they do here. In a Pi Roam of your own, install it with `pi-roam plugin install npm:@cad0p/pi-heartbeat`. What is armed in a chat stands above the message box, in the block [pi-subagents-tintinweb](https://github.com/cad0p/pi-subagents-tintinweb) draws there on a piercloud: a row each, with a cross that cancels it. Without that block it's one line under the message box; a press opens the list, with a cancel for each. `scripts/pack-pc.sh` makes the archive that every release carries. The checks for it need Node 26: `pnpm run test:pc`.

## When to Use

| Scenario | Before (blocks) | After (non-blocking) |
|----------|------------------|----------------------|
| Wait for build | `sleep 60 && gh run view 42` | `timer(60, 'Check build #42')` |
| Monitor deploy | `while true; do sleep 30; check; done` | `heartbeat(start, 30, 'Check deploy')` |
| Rate-limited API | `sleep 10` between calls | `timer(10, 'Resume API calls')` |

## How It Works

```text
User: "Start the build and let me know when it's done"

Agent: calls timer(seconds: 60, message: "Check build status")
       -> tool returns immediately
       -> agent tells user "I'll check in 60s"
       -> session stays interactive

[60 seconds later]

Timer fires -> pi triggers a new agent turn
-> agent wakes with the timer message in context
-> agent runs the follow-up check
-> if needed, schedules another timer/heartbeat
```

## vs. sleep

|  | `sleep 60` | `timer(60)` |
|---|---|---|
| Chat blocked? | ✅ Yes | ❌ No |
| User can interact? | ❌ No | ✅ Yes |
| Cancellable? | Kill process | `cancel_timer`, `/cancel-timer` |
| Multiple waits? | Sequential | Concurrent |
| Wake-up context? | Shell state only | Explicit message/context |

## Limits

New timers and heartbeats are capped by `maxBackgroundWait` from `@cad0p/pi-background-work`, which [works it out per model](https://github.com/cad0p/pi-background-work#the-wait-follows-the-models-prompt-cache) from how long the provider keeps the prompt cache: **30 minutes** for a lifetime of 5 or 30 minutes, 54 minutes for one of an hour. The CLI, Pi Roam and bb use the same function. For a model whose lifetime pi doesn't know, the cap is `maxBackgroundWait` in `background-work.json` — the project's `.pi/` or the agent directory's (`~/.pi/agent/background-work.json` by default), in minutes, 30 when it isn't set. In Pi Roam on a piercloud the project's file counts once the person let that folder bring settings; in the other apps only the agent directory's does. The cap is the line between background work, which a session waits on, and scheduled work, which comes from outside, so a longer wait belongs there. Whatever the cap, no wait is accepted beyond 2,147,483 s (~24.8 days): Node's timer limit, above which a delay fires after 1 ms instead.

The policy is read on every call, so an edit applies without a restart. A file that is missing, unreadable or invalid falls back to the package's default, never to no limit. A wait equal to the cap is accepted; a longer one is refused with a tool error naming the limit and what sets it. Work restored from a session's log is not re-checked, so a timer or heartbeat armed before the cap, or by an older version, still comes back.

- `timer`
  - range: **1 second – the cap** (1800 seconds for most models)
  - supports multiple simultaneous timers
  - optional named `id` for cancellation
- `heartbeat`
  - interval: **10 seconds – the cap**
  - only one active heartbeat at a time

## Sleep Interceptor

This package also intercepts `sleep` in bash and blocks it only when `sleep` is the **only or last command** in a call.

- `sleep 60` → **blocked** (only command)
- `npm run build && sleep 60` → **blocked** (`sleep` is last)
- `sleep 5 && npm start` → **allowed** (`sleep` is a startup delay before real work)
- `sleep 3600` → **blocked** with the default 30-minute cap, and the message says the wait is over that cap, so `timer` would refuse it too

Pi Roam does the same, with the same words, in a chat that has the timers. bb doesn't.

Disable interception in the CLI with:

```bash
PI_SLEEP_INTERCEPTOR=0
```

## Best Practices

- Put actionable context in timer messages (what to check, what command to run)
- Choose reasonable intervals (don’t poll every 10s for long operations)
- Stop heartbeats when done (they continue until explicitly stopped)
- Use chained timers for progressive backoff: `30s -> 60s -> 120s`

## Development

```bash
npm test           # vitest run
npm run typecheck  # tsc --noEmit
npm run lint       # eslint
```

## License

MIT

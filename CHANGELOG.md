# Changelog

All notable changes to this project will be documented in this file.

## [calver-released]

<!-- USER-EDITABLE SECTION START -->
<!-- Add your curated release notes here. -->
<!-- USER-EDITABLE SECTION END -->

### 💼 Other

- A timer's wake says whether a run was going (closes #55) ([#58](https://github.com/cad0p/pi-heartbeat/pull/58))

### ⚙️ Miscellaneous Tasks

- A new build starts pi-config's own-packages run (closes #63)


## [0.1.0] - 2026-12-29

<!-- USER-EDITABLE SECTION START -->
**New: it's also a Pi Roam plugin.** `pi-roam plugin install npm:@cad0p/pi-heartbeat`. The agent gets the same tools there, and what is armed stands under the message box.

**What you must know if you come from 0.0.1:**

- **The longest wait is shorter for most models:** 30 minutes instead of an hour, because a longer wait outlives the model's prompt cache. Models with a one-hour cache get 54 minutes. A longer wait is refused with a sentence that says the limit. For a model whose cache pi doesn't know, `maxBackgroundWait` in `background-work.json` sets it.
- **Timers and the heartbeat now survive** `/reload`, a quit, a crash and a restart. A timer that came due while pi was closed wakes the agent once when you open the session again. Stop the heartbeat before you quit if you don't want it back. The first `/reload` after this update still clears them, as before.
- **An id that is armed is refused** instead of silently replacing the first timer. The new tool `cancel_timer` takes one back. Ids can't start or end with a space and have a longest length.
- **The extension no longer adds text to the system prompt.** The tools' descriptions and the skill say what the agent needs.
- Node 22.19 or newer, which pi needs too. The oldest pi stays 0.84.

Also new: armed timers count as background work for `@cad0p/pi-background-work`, so `bg_wait` and its footer see them.
<!-- USER-EDITABLE SECTION END -->

### 🚀 Features

- Declare engines node >=22.19.0 (pi's minimum) ([#6](https://github.com/cad0p/pi-heartbeat/pull/6))
- Armed timers and heartbeat survive /reload (closes #8) ([#9](https://github.com/cad0p/pi-heartbeat/pull/9))
- Report armed timers and the heartbeat as background work (closes #11) ([#12](https://github.com/cad0p/pi-heartbeat/pull/12))
- Describe armed timers and the heartbeat in the background-work footer (closes #13) ([#14](https://github.com/cad0p/pi-heartbeat/pull/14))
- *(timer)* Armed work survives a crash, and an overdue timer wakes once (closes #7) ([#18](https://github.com/cad0p/pi-heartbeat/pull/18))
- *(pc)* What is armed, in sight in Pi Roam (closes #35)
- A timer name that is armed is refused in the CLI too (closes #37)
- An agent in the CLI cancels its own timer (closes #39)
- The longest wait follows the model's prompt cache, in the CLI, Pi Roam and bb (closes #41)
- *(pc)* The timer tools have the CLI's names in Pi Roam (closes #42)

### 🐛 Bug Fixes

- *(timer)* Refuse ids the consumer cannot list, and clear the #10 follow-ups (closes #10) ([#15](https://github.com/cad0p/pi-heartbeat/pull/15))
- *(timer)* Say what the limit counts, and pin the dependency range (closes #16) ([#19](https://github.com/cad0p/pi-heartbeat/pull/19))
- *(timer)* Keep the limit message true under any typebox measure (closes #20) ([#21](https://github.com/cad0p/pi-heartbeat/pull/21))
- *(package)* Ship CHANGELOG.md so Pi shows Extension Updates (closes #22)
- *(recovery)* Replay every branch, so a rewound-away fire stays fired (closes #25) ([#26](https://github.com/cad0p/pi-heartbeat/pull/26))
- *(lifecycle)* A quit keeps the heartbeat and timers, so a restart resumes them (closes #28) ([#30](https://github.com/cad0p/pi-heartbeat/pull/30))
- *(tools)* Refuse timers and heartbeats longer than maxBackgroundWait (closes #29) ([#31](https://github.com/cad0p/pi-heartbeat/pull/31))
- *(guards)* Drop the system prompt injection (closes #33) ([#34](https://github.com/cad0p/pi-heartbeat/pull/34))

### 💼 Other

- The package carries the Pi Roam timer plugin (closes #45)



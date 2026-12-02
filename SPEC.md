# Standup Roulette – Spec

## Goal
A small standup tool. A roulette picks who gives their status, a timer runs for that person, and a blocker log keeps track of blockers. In the shared version everyone joins the same session by QR code or link, using only a session code and a first name (no login, no password), and everyone sees the same roulette live.

## Constraints
- No company data. Only first names or nicknames, a session code and the timer.
- Blocker log stays in the host's own browser (localStorage). Never sent to the server.
- Server keeps sessions in memory only. Nothing written to disk or a database.
- Keep dependencies minimal: `ws` (WebSocket) and one small QR library. Ask before adding anything else.
- Learning project: keep the code simple and readable, with short comments.
- Keep token use low: small, focused changes, one file at a time.

## Step 1 – Local version (single file, no server)
File: `local/standup-local.html` (HTML, CSS and JS inside, about 250-350 lines).

Features:
- Participant list: add and remove names by typing.
- Roulette: Spin button, animated, picks one participant who has not spoken yet. A "reset round" button makes everyone eligible again.
- Timer: starts when a person is picked. Default 2 minutes, configurable. Start, pause, reset, and a visual warning in the last 15 seconds.
- Blocker log: add a blocker with the person's name and short text, mark as resolved, delete. Saved in localStorage.
- Works offline, so it can also be used via screen share in Teams.

## Step 2 – Shared version
Files:
- `server.js` – Node server with WebSocket (`ws`), about 100-150 lines.
- `package.json` – dependency `ws`, script `start`.
- `public/standup.html` – step 1 page plus the join flow.
- `README.md` – optional, how to run it.

Behaviour:
- **Create session (host):** button creates a random 6-character code. Shows join link (`/?s=CODE`) and a QR code of that link.
- **Join (participants):** open the link or scan the QR code, type a name, join. No login. Duplicate names get a suffix.
- **Spin:** only the host can spin. The server picks the person and starts the timer. All clients receive the same result and show the same roulette animation and timer.
- **Participants list:** visible to everyone, updated live when people join or leave.
- **Cleanup:** the server deletes a session after about 2 hours of inactivity.
- **Reconnect:** if a client loses connection, it reconnects with the same session code and name.
- **Blocker log:** stays local in the host's browser (localStorage), not part of the shared state.

### Messages (JSON over WebSocket)
Client to server:
- `create` -> server replies `created {code}`
- `join {code, name}`
- `spin` (host only)
- `timer {action: start|pause|reset}` (host only)
- `reset_round` (host only)

Server to client:
- `state {participants, spoken, current, timer, hostId}` sent to everyone on every change
- `error {message}`

The server is the single source of truth. The timer is stored as an end timestamp, so clients stay in sync even if they join late.

## Hosting
- Start on a free tier (for example Render). It sleeps after about 15 minutes idle, so the first load can take 30-60 seconds.
- Alternative: a small paid machine of about 2-3 euro a month for always-on.
- Test early from a work laptop: the company network may block the domain or WebSockets.
- Check with IT or the manager before the team uses an external host.

## Out of scope
- Accounts, passwords, permissions.
- Storing anything permanent on the server.
- Full names, project details or any company data.

## Status
- [x] Step 1: `local/standup-local.html`
- [x] Step 2: server, join flow, QR code (written, not yet tested)
- [ ] Test on the work network
- [ ] Deploy

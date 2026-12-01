# Twilio VoIP App

A browser-based VoIP application using Twilio, Express, PostgreSQL and Node.js.  
This app logs incoming/outgoing calls and messages, provides a real-time call log, and integrates Twilio Webhooks.

The frontend is a React application built with Vite. The server provides the
Twilio token, voice and SMS webhooks, and recent activity endpoints. Incoming
SMS can be viewed in the app; outbound SMS is not yet implemented. The phone
address book is stored separately from existing driver and company records.

---

## Features

## 📌 Built on Twilio’s Quickstart

This project was originally based on [Twilio’s Quickstart Voice App](https://github.com/twilio/voice-quickstart-node), which handled basic voice call routing.

### 🔥 Major Enhancements:

✅ **Call & SMS Logging** – Calls and messages are now stored in PostgreSQL.  
✅ **Custom REST API** – Added `/call-logs` and `/message-logs` for structured data retrieval.  
✅ **Twilio Webhooks** – Calls & messages log instantly via webhooks.  
✅ **Frontend Integration** – Built UI to display call & message logs in real-time.  
✅ **Database Optimization** – Prevents duplicate logs using `ON CONFLICT DO NOTHING`.  
✅ **Authentication (Planned)** – Working on adding JWT-based authentication.  
✅ **Error Handling & Debugging** – Uses `docker logs twilio-app` for server monitoring.

> 💡 **What I Learned**: Working on this project deepened my knowledge of **Twilio APIs, Express.js, PostgreSQL, and real-time event handling.**

---

## Tech Stack

| Technology            | Used For                 |
| --------------------- | ------------------------ |
| Node.js               | Backend server           |
| Express.js            | API Routing              |
| Twilio API            | VoIP & Messaging         |
| PostgreSQL            | Database                 |
| Webhooks              | Real-time updates        |
| JavaScript (Frontend) | Fetch API for UI updates |
| Docker                | Container deployment     |

---

## Installation

### 1. Clone the Repository

```sh
git clone https://github.com/Olorin4/twilio-app.git
cd twilio-voip-app
```

### 2. Install Dependencies

```sh
npm install
```

### 3. Configure Environment Variables

Create a `.env` file in the root directory:

```
PORT=3001
TWILIO_ACCOUNT_SID=your_twilio_account_sid
TWILIO_AUTH_TOKEN=your_twilio_auth_token
TWILIO_TWIML_APP_SID=your_twilio_app_sid
TWILIO_CALLER_ID=your_twilio_caller_id
TWILIO_IDENTITY=YourName
TWILIO_API_KEY=your_twilio_api_key
TWILIO_API_SECRET=your_twilio_api_secret
DB_USER=your_postgres_user
DB_HOST=your_postgres_host
DB_DATABASE=your_postgres_db
DB_PASSWORD=your_postgres_password
DB_PORT=5432
```

### 4. Set Up your PostgreSQL Database

Run:

```sh
psql -U yourusername -d yourdatabase -f setup.sql
```

### 5. Build and start the server

```sh
npm run build
npm start
```

The production server serves the generated `dist` directory. Docker builds it
automatically. Node.js 22.12 or newer (below 25) is required. To work on the frontend,
start the backend with `npm start` and run `npm run dev` in a second terminal;
Vite proxies the app's API requests to port 3001.

Set `APP_PASSWORD` to a strong password and `TWILIO_WEBHOOK_BASE_URL` to the
public HTTPS origin. Sign in with username `operator` and that password. Voice
and SMS webhooks must use the matching public origin and Twilio request
signatures.

Before using Contacts, run `npm run migrate:contacts` once against the intended
database. This creates the `phone_contacts` table without modifying existing
driver or company records. The migration is safe to rerun. For a local
PostgreSQL instance without TLS, set `DB_SSL=false`; production defaults to
the existing TLS connection settings.

Run `npm run migrate:activity-views` before using unread activity tracking.
Incoming calls and messages after the migration are unviewed until acknowledged;
older history is treated as viewed. The migration is safe to rerun.

Run `npm run migrate:call-announcements` against the intended database before
starting the version with automated-message tracking. The additive migration is
safe to rerun; older calls retain an unknown message status. Initiated means the
app returned instructions to play a greeting, and completed means Twilio reached
the instruction after the greeting; neither proves the caller listened.

Run `npm run migrate:receptionist-calls` before enabling the AI receptionist. It
creates the `receptionist_calls` table and is safe to rerun.

Run `npm run migrate:call-costs` before starting a release that shows call
costs. It adds columns for Twilio's price of each call leg and for the Claude
and ConversationRelay cost of calls the AI receptionist answered, and is safe to
rerun. The expanded call history then shows each call's cost next to its
status, and hovering it shows the parts. A cost appears only once Twilio has
priced the call and all its legs, which can take hours and for some calls never
happens; unpriced calls from the last two weeks are looked up again hourly. The
Claude and ConversationRelay parts are estimates from list prices at the time of
the call (`src/receptionist/costs.js`), marked with "≈". Replies the caller
interrupted are counted only for the prompt they had read.

Run `npm run migrate:twilio-reconciliation` before starting a release with call
callbacks and reconciliation. This migration creates call-leg and sync checkpoint
tables; the first reconciliation looks back at least one day, and subsequent
runs retain a one-day overlap and resume after downtime. Manual refresh syncs
with Twilio; a recovery sync also runs every 15 minutes. The previous one-minute
polling remains enabled by default during rollout. After verifying incoming and
outgoing signed call callbacks in the deployed app, set
`TWILIO_CALL_WEBHOOKS_VERIFIED=true` and restart to disable that polling.
Incoming and outbound
dialed call legs report progress to `/call-status` using signed webhooks. An
incoming call routed straight to an office-closed greeting has no dialed client
leg and cannot be identified as missed by that leg. Historical calls without a
recovered child leg may also lack a missed-call indicator.

### Running with Docker

In production the app runs as a Docker container built from this repository:

```sh
docker network create edge   # once; the compose file joins this external network
docker compose up -d --build
docker logs -f twilio-app
```

The container reads its configuration from the `.env` file next to
`docker-compose.yml` and listens on port 3001 without publishing a host port,
so it expects a reverse proxy on the `edge` network. See the Deployment section
of `docs/workspaces-and-communications-design.md` for the production procedure
and rollback.

---

## API Endpoints

| Method | Endpoint        | Description                       |
| ------ | --------------- | --------------------------------- |
| GET    | `/call-logs`    | Retrieves latest call logs        |
| GET    | `/message-logs` | Retrieves latest SMS logs         |
| POST   | `/voice`        | Twilio Webhook for incoming calls |
| POST   | `/sms`          | Twilio Webhook for incoming SMS   |

---

## Usage

### Making Calls

1. Dial your Twilio number to trigger a call.
2. The call logs instantly via Twilio Webhook (`/voice`).
3. Calls are synced every 5 minutes via `syncCallLogs()`.

### Sending SMS

1. Send an SMS to your Twilio number.
2. The message is logged instantly in the database.
3. The frontend fetches new messages every minute.

### Fetching Logs

1. Open the browser console (`F12 → Console`).
2. Run:

```javascript
fetch("/call-logs")
  .then((res) => res.json())
  .then(console.log);
```

---

## How It Works

### Call Logging Flow

```
1. Caller dials Twilio number
2. Twilio sends webhook to `/voice`
3. Backend logs the call via `logCall()`
4. Database stores the log
5. Frontend fetches logs from `/call-logs`
```

### Message Logging Flow

```
1. Sender sends SMS
2. Twilio sends webhook to `/sms`
3. Backend logs the message via `getMessageLogs()`
4. Database stores the message
5. Frontend fetches messages from `/message-logs`
```

---

## Next Steps

- Replace polling (`setInterval()`) with WebSockets for real-time logs.
- Add authentication (JWT) to secure API endpoints.
- Build an admin dashboard to manage logs.

---

## Contributors

- Nick Kalas (https://github.com/Olorin4)

---

## License

This project is licensed under the MIT License.

---

### SMS conversations

Run `npm run migrate:message-delivery` against the intended database before starting this version. This creates a separate delivery-status table and is safe to rerun. Set `TWILIO_WEBHOOK_BASE_URL` to the public app origin and configure the inbound SMS webhook to POST to `/sms`. Outbound messages include `/sms-status` as their Twilio status callback; both webhooks validate Twilio signatures. The signed-in browser listens on `/message-events` and refreshes conversations on reconnect. Configure the reverse proxy to allow streaming and disable response buffering for that route.

Set `TWILIO_PREVIOUS_NUMBERS` to a comma-separated list of former Twilio numbers (E.164 format) to include their messages in conversations. Messages that do not involve a configured number are not assigned to a conversation. Existing messages have no delivery status unless a callback is received.

---

## AI receptionist

When it is switched on, inbound calls to the public Iron Wing number are answered
by an AI phone assistant ("Jack") instead of ringing the softphone first. The
greeting gives only his name; he says he is an AI assistant, or that the call is
transcribed, when a caller asks. Jack answers
questions from a written knowledge document, collects the caller's MC number and
checks it against FMCSA's public records, and promises that a dispatcher will call
back. When the call ends, a lead card with a summary and a suggested callback
script appears in the softphone's **Leads** view, and an email goes to the owner.

Jack never places calls and never sends texts. Callers saved in Contacts skip him
and ring the softphone as before. If he cannot start, or fails mid-call, the call
falls back to the behaviour described above (ring the softphone during calling
hours, the recorded announcement otherwise).

Design and plan: `docs/superpowers/specs/2026-11-16-ai-receptionist-design.md`
and `docs/superpowers/plans/2026-11-16-ai-receptionist.md`.

### How it works

- The voice webhook decides per call (`src/receptionist/routing.js`) and, for an
  agent call, returns `<Connect><ConversationRelay>` (`src/receptionist/twiml.js`).
- Twilio ConversationRelay does speech recognition and the voice, and exchanges
  text with this app over a WebSocket at `/receptionist/ws`
  (`src/receptionist/server.js`, `session.js`).
- Each caller turn is answered by Claude (`src/receptionist/agent.js`) using the
  rules in `src/receptionist/prompt.js` and the knowledge document at
  `src/receptionist/knowledge/iron-wing.md`.
- After the call, `src/receptionist/finalize.js` writes the summary, saves the row
  in `receptionist_calls`, refreshes the softphone and sends the email.

### Settings

All settings are environment variables; `.env.example` lists them with comments.

| Variable                                                            | Default                         | Meaning                                                                                          |
| ------------------------------------------------------------------- | ------------------------------- | ------------------------------------------------------------------------------------------------ |
| `RECEPTIONIST_ENABLED`                                              | off                             | The agent answers only when this is exactly `true`.                                              |
| `RECEPTIONIST_TEST_MODE`                                            | on                              | While on, only test callers reach the agent. Off only when exactly `false`.                      |
| `RECEPTIONIST_TEST_CALLERS`                                         | none                            | Comma-separated E.164 numbers that always reach the agent.                                       |
| `RECEPTIONIST_HOURS_START` / `_END` / `_TZ`                         | `7` / `18` / `America/New_York` | Calling hours, used for the callback promise and the existing closed-hours announcement.         |
| `RECEPTIONIST_VOICE`                                                | `7EzWGsX10sAS4c9m9cPf`          | ElevenLabs voice for profiles with no voice of their own (ConversationRelay format, e.g. `-v4`). |
| `RECEPTIONIST_SAY_VOICE`                                            | none                            | Optional voice for the recorded announcements. Unset keeps today's voice.                        |
| `RECEPTIONIST_LIVE_MODEL` / `_EFFORT`                               | `claude-opus-5-5` / `low`       | Model and effort for the live call.                                                              |
| `RECEPTIONIST_LIVE_THINKING`                                        | `default`                       | `off` turns thinking off on Sonnet and Haiku models.                                             |
| `RECEPTIONIST_LIVE_SPEED`                                           | `standard`                      | `fast` uses fast mode on Opus (higher price).                                                    |
| `RECEPTIONIST_SUMMARY_MODEL`                                        | `claude-opus-5-5`               | Model for the after-call summary.                                                                |
| `RECEPTIONIST_DAILY_LIMIT`                                          | `3`                             | Agent calls per caller number per 24 hours, for profiles with no daily limit of their own.       |
| `RECEPTIONIST_MAX_CALL_SECONDS`                                     | `480`                           | After this long the agent wraps the call up.                                                     |
| `RECEPTIONIST_RELAY_RATE`                                           | `0.07`                          | ConversationRelay price per minute in US dollars, used to estimate call costs.                   |
| `RECEPTIONIST_ALERT_EMAIL`                                          | none                            | Where emails go, for profiles with no alert email of their own.                                  |
| `SMTP_HOST` / `SMTP_PORT` / `SMTP_USER` / `SMTP_PASS` / `SMTP_FROM` | port `587`                      | The mail account that sends them.                                                                |
| `ANTHROPIC_API_KEY`                                                 | none                            | Read by the Anthropic SDK.                                                                       |
| `TRUST_PROXY`                                                       | off                             | Proxies in front of the app (production `1`). Unset: only the per-username sign-in cap.          |

### Agent profiles

Each workspace can have several AI agent profiles (kind `receptionist`,
`dispatcher` or `support`): name, persona, company, greeting, instructions,
knowledge, voice, daily limit, alert email and an enabled switch, with a saved
revision history. Each phone number's handler is either the softphone or one
profile of the same workspace. Iron Wing's default profile (Jack) also answers
the legacy `/voice` route. Edit profiles and number handlers in the app; the
code is in `src/agentProfiles.js` and `src/receptionist/`. Design:
`docs/superpowers/specs/2026-11-24-agent-profiles-and-number-handlers-design.md`.

A profile is read when a call starts; editing it does not change a call in
progress. If a profile is disabled, missing or in another workspace when a call
arrives, the call takes the softphone path.

Which settings still apply once Jack is a profile:

- Daily limit: the profile's own value; `RECEPTIONIST_DAILY_LIMIT` only for a
  profile that leaves it empty (`src/receptionist/routing.js`).
- Voice: the profile's own voice; `RECEPTIONIST_VOICE` only for a profile with
  none (`src/receptionist/twiml.js`).
- Alert email: the profile's own address; `RECEPTIONIST_ALERT_EMAIL` only for a
  profile with none (`src/receptionist/alertEmail.js`).

After the Jack import these three live in his profile, so changing the
environment variables later does not change his behavior. Everything else
(`RECEPTIONIST_ENABLED`, test mode and callers, hours, models, max call length,
`RECEPTIONIST_SAY_VOICE`, SMTP) stays global and applies to every profile.
Alert emails for every workspace are sent from the one `SMTP_FROM` display
name, so another business's emails carry that sender name.

#### Deploy order

Production steps need the owner's go-ahead. Do not run them without it.

1. `npm run migrate:agent-profiles` against production, **before** the new code
   is deployed. It is additive and safe to rerun. It waits at most 5 seconds
   for a table lock; if it times out, simply rerun it. Deploying before step 1
   breaks inbound calls on connection numbers, outgoing calls and softphone
   tokens in every workspace (the app logs `DATABASE NOT MIGRATED` at startup
   when this happens).
2. `npm run seed:agent-profiles` right after the migration, run with
   production's `RECEPTIONIST_DAILY_LIMIT`
   (`RECEPTIONIST_DAILY_LIMIT=<prod value> npm run seed:agent-profiles`). It
   imports Jack as Iron Wing's default profile and takes his daily limit from
   the machine running the seed; a local `.env` without the variable gives 3,
   and the value then sticks.
3. Deploy the code.
4. Place a test-caller call to the legacy number and check it still reaches
   Jack (greeting, a saved row in `receptionist_calls`, and the email). In
   Settings, confirm Jack's daily limit matches production's, his voice is
   empty and his alert email is empty.

#### Testing against Postgres

The Postgres suites are skipped unless a scratch database is named. They refuse
any database whose name does not end in `_test`. Some suites read `TEST_DB_URL`
and others `DB_URL`, so set both to the same scratch database. Run them with
`--runInBand` (they share the public schema and can flake in parallel). With a
scratch Postgres on port 55433:

    DB_SSL=false DB_URL=postgresql://postgres:test@localhost:55433/twilio_app_test \
      TEST_DB_URL=postgresql://postgres:test@localhost:55433/twilio_app_test \
      AGENT_PROFILES_PG_TEST=1 USERS_PG_TEST=1 RINGING_PG_TEST=1 \
      CALL_ASSIST_PG_TEST=1 OUTREACH_INTAKE_PG_TEST=1 npx jest --runInBand

### AI calls

The phone drawer can start a call that an AI agent places and carries out, for
example Jack calling a person who asked to be called. The owner writes a brief
(what to cover) and may add caller notes about the person. The agent calls from
the chosen line, opens after the person's "Hello?" (or after about 3 seconds of
silence), says who it is, the company and why it is calling, works through the
brief one item at a time and ends with an outcome. The drawer shows the live
transcript, and the owner can send a note or end the call. A person's voicemail
gets a fixed line the app speaks (not model text). Outbound calls send no alert
email and queue no Outreach event. Only owners can start, steer or end an AI
call. Calls go only to `+1` numbers, between 8 AM and 9 PM in the person's local
time. Design: `docs/superpowers/specs/2026-11-30-phase-3a-outbound-ai-calls-design.md`.
Jack's first instructions for placing calls are drafted in
`docs/agents/jack-outbound.md`.

Switches (`.env.example` lists them with comments):

| Variable                   | Default | Meaning                                                                              |
| -------------------------- | ------- | ------------------------------------------------------------------------------------ |
| `OUTBOUND_AI_ENABLED`      | off     | AI calls can be placed only when this is exactly `true`.                             |
| `OUTBOUND_AI_RING_SECONDS` | `25`    | How long the phone rings (10 to 60) before the call counts as unanswered.            |
| `OUTBOUND_AI_TEST_CALLERS` | none    | Comma-separated E.164 allow list. While it is set, only these numbers can be called. |
| `OUTBOUND_AI_MINUTE_RATE`  | `0.014` | US outbound per-minute list price in dollars, used only to estimate call costs.      |

A profile can place calls only when its "instructions when placing calls" are
filled in. Inbound callers' notes are shown to the agent only for STIR/SHAKEN
A-attested callers, so a spoofed number cannot feed text into the prompt.

#### Migration

`npm run migrate:outbound-ai-calls` is additive and safe to rerun. Run it
against the production database only when the owner says so, at deploy and
before the new code goes live.

#### Rollout

1. Deploy with `OUTBOUND_AI_ENABLED=true` and `OUTBOUND_AI_TEST_CALLERS` set to
   the owner's own phone.
2. Place four test calls to that phone and check the transcript, the brief
   answers, the voicemail wording and the cost on each:
   - answered, with a brief;
   - answered and silent;
   - sent to voicemail;
   - left unanswered.
3. Still open until those calls are made: whether line noise can cut the
   voicemail line short, and how long the first reply waits for the
   answering-machine verdict (4 seconds, the `VERDICT_HOLD_MS` constant in
   `src/receptionist/session.js`, changed in code), which is tuned by ear.
4. Clear `OUTBOUND_AI_TEST_CALLERS`, then call Francisco Rodriguez. The owner
   reads every outbound transcript for the first two weeks.

#### Rollback

Set `OUTBOUND_AI_ENABLED=false` and restart. No new AI calls start, and
inbound calls are unaffected. The migration stays in place; it is additive.

### Memory

The agents remember. When a known person calls, or the owner starts an AI call
to one, the agent gets a short history of that person: earlier calls, saved
notes and where their Outreach deal stands. Jack uses it to pick up where the
last conversation stopped instead of starting over. Outreach is read only
through its internal context endpoint. Design:
`docs/superpowers/specs/2026-11-30-phase-3b-memory-design.md`.

Switches (`.env.example` lists them with comments):

| Variable                          | Default | Meaning                                                                         |
| --------------------------------- | ------- | ------------------------------------------------------------------------------- |
| `MEMORY_ENABLED`                  | off     | Memory is used only when this is exactly `true`.                                |
| `OUTREACH_CONTEXT_URL`            | none    | Outreach's internal origin, e.g. `http://outreach:3012`.                        |
| `OUTREACH_CONTEXT_TOKEN`          | none    | Bearer token; the same value as `SALES_CONTEXT_TOKEN` on Outreach.              |
| `OUTREACH_CONTEXT_SIGNING_SECRET` | none    | Request signing secret; the same as `SALES_CONTEXT_SIGNING_SECRET` on Outreach. |

Inbound rules:

- Memory is given only for STIR/SHAKEN A-attested callers, so a spoofed number
  cannot feed text into the prompt.
- Past inbound AI calls appear in anyone's memory only if that call's caller ID
  was A-attested too (`receptionist_calls.caller_verified`), so a spoofed call
  cannot plant claims in a prospect's history. Calls the agent placed always
  count. Inbound AI calls from before 3b have no attestation and are left out.
- Returning prospects (saved contacts with an open Outreach deal) reach Jack.
- Shared numbers: when several saved contacts have the number, the agent gets
  no caller notes. The Outreach part is left out only when Outreach itself
  finds several people on the number.

Each night at 03:00 Eastern the app refreshes the stored outreach stage of
the people Jack may meet, so a call within a day starts from current data.
After an inbound agent call, the stored copy is refreshed only for a saved
contact or a number that already has one.

Outreach is asked only for the workspace in `OUTREACH_INTAKE_WORKSPACE_ID`
(Iron Wing). When that is not set, memory runs without the Outreach part, and
nothing says so.

#### Go-live

The order matters:

1. Deploy Outreach with `SALES_CONTEXT_TOKEN` and `SALES_CONTEXT_SIGNING_SECRET` set.
2. Run `npm run migrate:memory` against production BEFORE the code is deployed
   (additive, safe to rerun; only when the owner says so). Without it, every
   outbound AI call fails after dialing: the person's phone rings, then stops.
   The deploy check refuses to deploy without it and without
   `npm run migrate:outbound-ai-calls`, but deploys are still done by hand, so
   check it yourself.
3. Deploy twilio-app with `MEMORY_ENABLED=false`, the `OUTREACH_CONTEXT_*`
   values and `OUTREACH_INTAKE_WORKSPACE_ID` set. Without
   `OUTREACH_INTAKE_WORKSPACE_ID`, Outreach memory is silently off.
4. Run `npm run outreach-context:backfill`.
5. Set `MEMORY_ENABLED=true` and restart.
6. Place a test call to 5160 from a number that has history and check that
   Jack knows it.

#### Rollback

Set `MEMORY_ENABLED=false` and restart. No history is given to the agents and
Main routes as in Phase 3a. The drawer's Outreach section keeps working (it
does not depend on `MEMORY_ENABLED`). The migration stays in place; it is
additive.

### Listening in

An owner can listen to a live AI call from the call's view in the browser. The
first owner to press Listen makes the app ask Twilio for a copy of the call's
audio (a Media Stream fork of both sides). The app mixes the two sides and
sends them to every owner listening to that call. The fork stops when the last
listener leaves (Stop, a closed tab, or a dropped connection, found within
about 30 seconds) or when the call ends. The person on the call hears nothing
different, and nothing is recorded: the audio is only passed through. Design:
`docs/superpowers/specs/2026-11-30-phase-3c-listen-in-design.md`.

- Owners only. Members get no Listen button, and the listen route refuses them.
- Cost: Twilio bills Media Streams at $0.0044 a minute, only while someone
  listens.
- Switch: `LISTEN_ENABLED` (off by default in `.env.example`). Listening is
  possible only when it is exactly `true`. Off, the listen route answers 404.
- Twilio connects to `/listen/ws` (or `/webhooks/<connection>/listen/ws`), and
  the tab to `/ai-calls/listen`. Both are WebSocket paths, so any proxy in
  front of the app must pass WebSocket upgrades on them.

### Driver and Broker contacts

A saved contact can be marked Driver or Broker (the Type select in Contacts
and in the drawer's contact form). Design:
`docs/superpowers/specs/2026-12-01-phase-3d-sam-dispatcher-design.md`.

- The type matters only to dispatcher agents (Sam). Jenny and the support
  agent ignore it and keep the fraud rules.
- On a call to a dispatcher line, the caller gets the open dispatch rules (they
  may discuss their loads, rates and pay) only when the caller ID is verified
  (attestation A) and exactly one saved contact has that number, marked Driver
  or Broker. A number saved on two or more contacts is not trusted. Any other
  caller gets a message and a callback.
- The deploy check reports migration 017 as not run until it has
  (`src/deployCheck.js`).
- On a call a dispatcher agent places, the open rules always apply, after it
  has made sure it is speaking to the person it called.
- A placed call that ends with the outcome `urgent` emails the owner, with the
  brief and its answers. Other outcomes of a placed call send no email.
- Migration 017 adds `phone_contacts.contact_type` (additive, safe to rerun).
  Run `npm run migrate:contact-type` against production BEFORE the code is
  deployed, only when the owner says so.
- The outbound allow list stays per number: add each driver's and broker's
  number to `OUTBOUND_AI_TEST_CALLERS` one by one. The list is never cleared.

### Contact timeline and screen pop

`GET /contacts/:phone/timeline` (E.164 numbers only, 20 items a page, at most
50) returns one list for a number, newest first, merging calls, texts, AI agent
calls and Live Assist sessions. A call session appears only when it used Live
Assist or has notes or an outcome. It follows the same visibility rules as
history, so a user sees only what they could already see there.

**History** opens the timeline from contact rows, call rows, the conversation
header and lead cards. **Open** on an AI agent call opens the Leads view; on a
Live Assist session it opens that call's details.

When a call rings, the softphone shows `<name> · Last: <summary> · <relative
time>` under the number. It reads the call's own workspace, skips the ringing
call itself, never delays ringing and fails silently.

### Users, login and recovery

People sign in with a username and password. Settings and Users are
owner-only. Members see only their workspaces, ring only on lines assigned to
them, call and text only from their own lines, and see only the lines they may
see: assigned lines and shared AI lines (including the Iron Wing customer line
for Iron Wing members). A personal line is visible only to its assignees;
owners also see a personal line while it has no reachable assignee, because it
rings them.

#### Cutover

The `operator:APP_PASSWORD` login works only until the first enabled owner
exists. In order:

1. Deploy.
2. Log in as `operator`.
3. Create your owner in Settings -> Users.
4. Sign out and sign in again as your owner; the `operator` login stops working.
5. Create the dispatcher as a member of Iron Wing.
6. Assign the dispatcher's line ("Dispatcher 2") to him, and mark your own
   lines ("Manager" and "Lead dev") personal.

#### Recovery commands

`DB_URL=<target> npm run migrate:users` applies migration 014. The user scripts read the
password only from the `USER_PASSWORD` environment variable, never from argv:

    read -rs USER_PASSWORD; export USER_PASSWORD
    DB_URL=<target> npm run users -- create-owner <username>
    DB_URL=<target> npm run users -- reset-password <username>

The scripts load `.env` through dotenv, so a missing shell `DB_URL` silently
falls back to the `.env` database. Always pass `DB_URL` explicitly for the
database you mean. A CLI password reset, and any disable or role change made in Settings -> Users,
take effect on the running server immediately, because the server re-checks the
user's row on every cached login.

#### Deploy order (Phase 2: 2a, 2b and 2c)

1. Migration 013.
2. The 013 seed, with production's `RECEPTIONIST_DAILY_LIMIT`.
3. Migration 014.
4. Migration 015: `DB_URL=<target> npm run migrate:session-lines`. It stores the
   line a softphone call used on Live Assist notes saved by the current release,
   which hold the softphone's identity instead. It is safe to rerun.
5. Set `TRUST_PROXY` and confirm `TWILIO_IDENTITY` (see the checks below).
6. Deploy the code.
7. The owner cutover (Settings -> Users, steps above).
8. A test call.

Every production step needs the owner's go-ahead; deployment is on hold until
Phase 2c has landed.

On deploy day:

- Watch `docker logs` for the app right after the deploy. An invalid
  `TRUST_PROXY` makes the server log the reason and exit, so the container
  restarts in a loop instead of serving.
- Cloudflare sits in front of the edge nginx, and that is expected:
  `conf.d/00-realip.conf` on the edge takes the client's address from
  `CF-Connecting-IP`, trusting it only from Cloudflare's published ranges, so
  the address nginx appends to `X-Forwarded-For` is the real client's and
  `TRUST_PROXY=1` is correct (checked 2026-11-25; the ranges matched
  cloudflare.com/ips-v4 and /ips-v6). Refresh those ranges when Cloudflare adds
  one: a request through a missing range shows Cloudflare's address, so
  everyone behind it shares one sign-in limit. Any other proxy added in front
  needs the same treatment, or every client gets that proxy's address.
- Expect everyone to sign in fresh after the restart: cached logins and the
  sign-in limits are kept in memory only.

Before deploying, check:

- `TWILIO_IDENTITY` is set in production (production uses
  `TWILIO_IDENTITY=iron_wing_operator`). After cutover the `operator` login
  never mints a token again, so it is the only source of the legacy number's
  bootstrap identity: without it, the fallback ring (when the ring list can't
  be read) dials nobody and sync misses legacy softphone calls. The server
  warns at startup when it is unset.
- At startup the server logs `DATABASE NOT MIGRATED: run npm run migrate:users`
  when migration 014 is missing. It never crashes on it, so check the log.
- Production sets `TRUST_PROXY=1`, but only after confirming that the edge
  nginx sets `X-Forwarded-For` on the requests it proxies to the app, with
  either `proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;` or
  `proxy_set_header X-Forwarded-For $remote_addr;`. Express then takes the
  client's address from the last hop the edge added. Trust exactly as many
  proxies as really sit in front of the app: with too many trusted, a client
  can send its own `X-Forwarded-For` and forge its address, which lets it
  dodge the sign-in limits or lock out another address. The container
  publishes no host port, but any container on the shared external `edge`
  Docker network can reach `twilio-app:3001` directly, so `TRUST_PROXY=1`
  trusts that whole network: a container there can send its own
  `X-Forwarded-For` and pick its address. Keep only trusted containers on it.
  `TRUST_PROXY=true` is refused at startup,
  and so is any value Express can't read; `false`, `off`, `no` and `0` mean
  off.
- Failed sign-ins are limited to 30 a minute per client address, 10 a minute
  per client address and username together, and 100 a minute per username
  from anywhere, then answered with `429 Too many sign-in attempts`. Ten
  failures from one address never lock a username out from another address.
  But 100 failures a minute from anywhere block new sign-ins for that username
  until they stop; sessions already open keep working. The server log shows
  when this happens: a `Sign-in limit reached` line when a limit is first hit,
  and an `App login is busy` line while password checks are at capacity, each
  at most once a minute. Only plausible sign-ins count (a valid username and a
  password of 1 to 200 characters). A cached login lasts 5
  minutes from its last passing check, so an active session never falls back
  to a full password check. With IPv6 at the edge one client can rotate
  addresses within its /64, so the per-address limits slow it less; the
  per-username cap still applies. Without `TRUST_PROXY` every client looks
  like the edge nginx, so only the per-username cap applies and the server
  logs this at startup:
  `Per-client sign-in limits are off: set TRUST_PROXY to the number of proxies in front of the app. Only the per-username cap applies.`

### Moving the main number

The main number (`TWILIO_CALLER_ID`) starts on the server's legacy setup
(`/voice` and `/sms`). It moves into Iron Wing's saved Twilio connection by
adding it there as a line: from then on the legacy setup steps aside for it
(the legacy sync skips it, members see it by its line's rules, and the legacy
caller-ID entries disappear), and releasing it brings all of that back. The
legacy routes and the legacy browser registration stay, so rollback rings at
once. Design: `docs/superpowers/specs/2026-11-25-main-number-into-iron-wing-connection-design.md`.

Cutover:

1. Settings → the Iron Wing connection → Manage numbers: add the main number.
2. On that line set the label ("Main"), Answered by (AI agent → Jack, or
   Softphone) and hours.
3. Top bar → Phone status → Call and text from: choose the main line. The
   deploy check refuses a deploy while the main number is moved and no
   Iron Wing line is chosen.
4. In Twilio, point the number's voice and SMS webhooks at
   `<base>/webhooks/<connection id>/voice` and `/sms`.
5. Test: an inbound call, an outbound browser call, a text each way.
6. After the next sync (15 minutes), check the new calls carry the
   connection and appear once.

Rollback: point the webhooks back at `<base>/voice` and `<base>/sms`, release
the number from the connection in Settings, then choose the main (legacy)
number under Call and text from. Fax only works on the legacy setup.

### Simulated callers

`npm run receptionist:sim` explains what a run costs and stops. Adding `--yes`
(`node scripts/receptionist-sim.js --yes [scenario]`) plays eleven scripted callers
against the real agent in text only, with no phone call, and prints each
conversation with PASS/FAIL checks. It calls the Claude API and costs money.
It plays Iron Wing's default agent profile from the database; `--seed` plays
Jack from `src/receptionist/seed/jack.js` with no database, and
`--profile <id>` plays another profile.

### Rollout checklist

1. In the Twilio console, accept the terms for ConversationRelay (Privacy &
   Security; in the legacy console, the Predictive and Generative AI/ML Features
   Addendum). ConversationRelay does not work until this is done.
2. Run `npm run migrate:receptionist-calls` against the production database.
3. Confirm the reverse proxy passes WebSocket upgrades for `/receptionist/ws`
   and the listen paths (`/listen/ws`, `/webhooks/<connection>/listen/ws`,
   `/ai-calls/listen`). Without credentials the app refuses each one: 403 for
   the Twilio paths, 401 for `/ai-calls/listen`. A 404 means the proxy dropped
   the upgrade. The production edge nginx uses one location for all of them:
   `location ~ ^/((webhooks/[0-9a-f-]+/)?(receptionist|listen)/ws|ai-calls/listen)$`.
4. Set `ANTHROPIC_API_KEY`, the SMTP settings and `RECEPTIONIST_ALERT_EMAIL`. Set
   `RECEPTIONIST_ENABLED=true`, leave `RECEPTIONIST_TEST_MODE` on, and put your own
   number in `RECEPTIONIST_TEST_CALLERS`. Call in and check:
   - Twilio accepts the voice `7EzWGsX10sAS4c9m9cPf` and it sounds right on a
     phone line;
   - Jack's goodbye is not cut off before the call ends (if it is, raise the
     70 ms-per-character wait in `speakMs` in `src/receptionist/session.js`);
   - a spoken MC number and a keyed-in one (digits, then `#`) both work;
   - hanging up early still produces a card;
   - a call with your caller ID blocked makes Jack ask for a callback number;
   - talking without a pause for 20 seconds does not trigger "Are you still
     there?";
   - saying "okay, bye" over Jack's goodbye does not leave the call hanging;
   - the lead email arrives, and **Call back** on the card dials the right number;
   - `RECEPTIONIST_SAY_VOICE`, once set, plays on the fallback announcements.
5. Break it on purpose. Unset `ANTHROPIC_API_KEY`, call in, and confirm you hear
   the fallback sentence and an "Agent failed" card and email appear. Then stop
   the WebSocket from connecting (for example by blocking the path at the proxy)
   and confirm the call falls back to ringing the softphone. Finally, restart
   the app in the middle of a test call and note what the caller hears: Twilio's
   documentation does not say whether that reaches the fallback.
6. Compare `claude-opus-5-5`, `claude-sonnet-5-5` and `claude-haiku-5-5` on test
   calls (with `RECEPTIONIST_LIVE_THINKING=off` for the last two, and
   `RECEPTIONIST_LIVE_SPEED=fast` as an Opus option) and choose by ear and cost.
7. Review and approve `src/receptionist/knowledge/iron-wing.md`, leaving no
   `TODO(owner)` lines. Jack answers "the dispatcher will cover that on the call"
   for anything the document does not state.
8. Set `RECEPTIONIST_TEST_MODE=false`. Read every transcript for the first two
   weeks.

### Live call assist

Run `npm run migrate:call-assist` and `npm run migrate:assistant-settings` after
the workspace and receptionist migrations.
The green phone button opens the dialer on every screen. Leads callbacks open a
prepared script before dialing. Operators can reopen a call from **Details** in
Calls to save or review its outcome and notes.

The top-bar **Phone settings** menu stores **AI assistant (Jack)** and
**Live Assist** preferences per workspace. Both default to on and apply to new
calls. Jack follows the server's receptionist settings and routing rules.
Set `CALL_ASSIST_ENABLED=true` to make Live Assist available on outbound phone
calls. Each workspace can turn it on or off for new calls with its switch. A
signed HTTPS webhook origin and server-side Anthropic configuration are
required. When Live Assist is on for the workspace, the drawer's **Live assist**
option starts selected and can be cleared before dialing. Capture
starts after the recipient answers and can be stopped
independently of the call. Leave recording off. Enable
`CALL_ASSIST_RETAIN_TRANSCRIPT` when operators need to review the captured text after the call.

Live suggestions default to Claude Haiku 5.5. Set `CALL_ASSIST_MODEL` to
override it. Post-call summaries continue to use the separate summary model.

On rollback, set `CALL_ASSIST_ENABLED=false` and restart the app so the worker
can stop active pilot transcriptions and suppress pending model work. The other
phone controls remain available. See the
[implementation plan](docs/superpowers/plans/2026-11-19-phone-drawer-and-live-call-assist.md)
for the test checks and data retention.

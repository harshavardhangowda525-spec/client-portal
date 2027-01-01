# Infinity Web & Apps — Client Project Portal

A private client portal and admin dashboard for Infinity Web & Apps. Clients review and accept proposals, follow milestones, review website previews, see invoices and payments, exchange messages and download documents. You manage everything from `/admin`.

**Stack:** Next.js 15 (App Router, server actions) · PostgreSQL with forced Row Level Security · `postgres` driver · Zod validation · pdf-lib PDFs · optional SMTP / WhatsApp Cloud API / Razorpay.

## How it fits together

| Area | Where |
| --- | --- |
| Database schema, RLS policies, immutability triggers | `db/migrations/001_init.sql` |
| Business logic + authorization (every function takes the authenticated actor) | `src/server/*.ts` |
| Server actions (thin wrappers) | `src/app/actions/*.ts` |
| Client portal | `src/app/portal/[projectId]/…` |
| Admin dashboard | `src/app/admin/…` |
| Authenticated file / PDF / Razorpay endpoints | `src/app/api/…` |

### Security model
- **Authorization runs in two layers.** Service functions check the actor's role and project access. Every query also runs in a transaction that sets `app.role` / `app.user_id`, so Postgres RLS policies, forced even for the table owner, enforce the same rules. A client can only read rows for projects they are a member of. Drafts, internal updates, internal documents, internal notes, unconfirmed payments and proposal internal notes and provider costs are never visible to clients.
- **Sessions:** a random 256-bit token is kept in an `httpOnly`, `SameSite=Lax` cookie and stored only as a SHA-256 hash. Sessions expire after 14 days and can be revoked. Revoking a client's portal access ends their sessions immediately.
- **Logins** are rate-limited per email and per IP. Passwords are hashed with scrypt.
- **Forgot password** (`/forgot-password`, linked from sign-in): emails a single-use reset link that works for 30 minutes (only its hash is stored). The page gives the same answer whether or not an email is registered. Requests are limited to 3 per email and 10 per IP an hour. A reset signs the account out everywhere, clears any sign-in lockout and emails a "password changed" notice. Needs SMTP. Migration `013_password_resets.sql`.
- **Invitations** use single-use, expiring (7-day) random tokens, stored only as hashes. Resending issues a new link and invalidates the old one.
- **Proposals:**
  - Accepting requires explicit confirmation of the scope, the one-time total and payment schedule, and recurring costs, plus a typed signature.
  - The record captures the user, timestamp, IP, version number, a SHA-256 fingerprint of the exact content and a full snapshot of the terms.
  - Database triggers make accepted versions and acceptance records immutable. Changes always create a new version.
- **Payments** are never marked as received automatically. Manual payments are recorded by an admin, as pending or confirmed. Online (Razorpay) payments are recorded only after the server verifies the signature and checks with Razorpay that the payment was captured for the right order and amount. The database enforces this with a CHECK constraint.
- **Files** are stored privately in Postgres (max 15 MB each) and served only through authenticated routes with `nosniff`. Downloads are sandboxed, except PDFs, which the browser viewer needs.
- **Audit log:** append-only, covering proposal, financial, access and project events.

## Proposal builder

Go to **Admin → Proposals** to create proposals for websites and mobile apps, and **Settings → Pricing configuration** to set prices and terms.

- **Pricing configuration** is stored in the database, so nothing is hardcoded. It covers:
  - business details and logo
  - GST/tax
  - proposal defaults (validity, warranty, terms)
  - packages, whose breakdown must add up to the package price (defaults: ₹4,999 website, ₹55,000 app)
  - optional services with price ranges, where you always enter the actual quoted price
  - 17 AI services, offered in both website and app proposals (from ₹2,999 for AI appointment & inquiry automation), plus an "AI usage (model API credits)" external cost
  - external costs, which stay "To be confirmed" until you enter a real quote
  - maintenance plans, discount rules (percentage or fixed, optional maximum) and payment milestone templates
- **New with AI** (`/admin/proposals/ai`, or **Draft proposal with AI** on a lead): pick a lead or client, type or record your call notes (up to 3 minutes; the audio isn't kept), and get a normal draft that opens at the Review step.
  - The AI only picks items by id from your catalogue. Prices come from Pricing configuration; a service without a fixed price, or anything not in the catalogue, is left unpriced and listed under "things need you".
  - It never adds a discount and never sends. Without `GROQ_API_KEY` you get your default draft with the notes copied in.
- **8-step wizard**:
  1. Client and project
  2. Website pricing
  3. App pricing (with platform and scope fields, and warnings when the request exceeds the package)
  4. External costs: one-time or recurring, provider cost kept internal, who pays
  5. Maintenance and warranty
  6. Scope and timeline
  7. Discount, tax and payment milestones
  8. Review
- **Calculation:** a live panel shows the totals as you go. The server recalculates everything on every save using database prices and settings, and ignores any total sent from the browser.
  - Package breakdown items are shown as inclusions and never charged twice.
  - Recurring fees never enter the one-time total.
  - Milestones must add up exactly to the total before sending.
- **Versions:** once sent, a version is locked by database triggers. Changes need a revised version, which the client must approve again. Accepted versions and acceptance records can never be changed.
- **Client portal → Proposals:** clients can view proposals, download the PDF, ask questions, request changes, accept or decline.
  - Before accepting, the client sees a summary of the one-time total, payment schedule and recurring costs.
  - Acceptance records the user, time, IP, version, a content fingerprint and a copy of the terms. It is labelled as an electronic acceptance, not a certified digital signature.
- **After acceptance:** create or link a project. The accepted proposal then becomes the project's billing baseline, so you can raise invoices from its payment schedule. Nothing is marked paid automatically.
- **Sharing:**
  - publish to the portal, optionally with email; email is shown as "sent" only when the provider accepts it
  - secure link (sign-in required)
  - WhatsApp message with a copy button
  - a portal invitation, if the client has no account yet

### Upgrading an existing deployment (Neon SQL Editor)
If you set up the database by pasting `001_init.sql` into the Neon SQL Editor, do the same for each new migration. Then grant the app user access to the new tables:
1. Open `db/migrations/002_proposals.sql` on GitHub, click **Raw**, copy everything, paste it into the SQL Editor and **Run**.
2. Run:
```sql
insert into schema_migrations (name) values ('002_proposals.sql');
grant select, insert, update, delete on all tables in schema public to portal_app;
grant usage, select on all sequences in schema public to portal_app;
```
For later migrations, such as `003_client_archive.sql`, `004_maintenance.sql` through `016_referral_rewards_2027.sql`, repeat step 1 with that file, then record it the same way, for example `insert into schema_migrations (name) values ('003_client_archive.sql');`. Re-running the grants afterwards is harmless.

Running `npm run db:migrate` as the database owner does the first step automatically. You still need the grants if the app connects as `portal_app`.

## Local development

```bash
cp .env.example .env            # set DATABASE_URL (non-superuser role!) and APP_URL
npm install
npm run db:migrate              # creates the schema
npm run admin:create            # interactive: creates the first admin (no hardcoded credentials)
npm run dev                     # http://localhost:3000
```

Optional, clearly labelled sample data: `npm run sample:seed`. Remove it with `npm run sample:remove`. Sample rows are flagged `is_sample`, named `[SAMPLE] …`, and use `@example.test` emails.

### Tests
```bash
npm test                        # 140 integration/unit tests against a real Postgres (TEST_DATABASE_URL, default …/portal_test; the DB is reset)
npm run test:e2e                # full browser workflow against a running app (needs an admin: E2E_ADMIN_EMAIL / E2E_ADMIN_PASSWORD)
```
The tests cover:
- the full workflow: client → proposal → acceptance → commencement → milestones → preview feedback → invoice → payment → handover
- isolation between clients, at both the service and raw-SQL (RLS) level
- invitation abuse cases
- lockout after repeated failed logins
- immutability of accepted proposals and the audit log
- rules that stop payments being marked paid without confirmation
- sample-data removal

## Deleting clients
Each client page has a **Delete client** section, also reachable from the trash icon in the Clients list. You confirm by typing the business name.

Deleting permanently removes the client and **all** of their data: projects, proposals (including accepted ones and their acceptance records), invoices, payments, documents, messages, invitations and portal logins. The client is signed out immediately, and this cannot be undone.

If the client has accepted proposals, issued invoices or confirmed payments, you get an extra warning. Download any PDFs you need for your accounts first.

Only an audit-log entry remains, recording who deleted which client and when.

## App builds (mobile app review)

**Project → App builds** lets you publish each test build of a client's mobile app. Each build gets a version number and a status:
- *ready for review*
- *changes requested*
- *approved*
- *superseded*: set automatically when you publish a newer build

**When publishing**, add at least one way to test:
- an **APK file**, stored privately in the database
- an **Android link**: Play internal testing, Firebase App Distribution or a Google Drive APK
- a **TestFlight link**
- an **Expo or web demo link**

You can also add up to 8 screenshots and release notes. The client gets a portal notification and an email (if SMTP is set) linking straight to **App review**.

**On Vercel, uploads larger than about 4.5 MB are rejected** (a platform limit). For larger APKs, use the Android link instead.

**The client's App review page** shows:
- large install buttons and simple install instructions
- screenshots in a phone frame
- **Request changes**: the client adds a note, the phone they tested on and optional screenshots
- **Approve this build**: requires a confirmation checkbox; the approval is recorded in the audit log with who, when and which version
- version history and a comment thread

Approved builds can't be deleted. Deleting a client removes all their builds.

## Infinity Resolve (AI requests, tickets, gaps and briefings)

**Clients** get **Infinity Resolve** in their project menu, with these tabs:
- **Ask AI Assistant:** type a request (with optional screenshots).
- **Record Voice Request:** record up to 3 minutes in English or an Indian language, then correct the transcript before sending.
- **Visual Feedback:** capture or upload a screenshot of the preview and mark it up with boxes, arrows, drawing and numbered pins. Also reachable from **Website preview → Give visual feedback**.
- **My Requests**
- **Awaiting your reply**

**How a request flows:**
1. **Clarification.** The assistant (Groq) classifies the request and checks it against this project only: milestones, latest preview and the accepted proposal's scope. It asks one targeted question at a time, then shows a summary.
2. **Confirmation.** Only the client's confirmation turns the conversation into a reviewed ticket. Confirming twice does nothing, and an identical requirement within 7 days is linked as a duplicate.
3. **Guardrails.**
   - The assistant cannot take actions.
   - Client text is passed as data, not instructions.
   - Replies that promise prices, free work, refunds or deadlines are blocked server-side and logged as "guarded".
4. **If the AI is unavailable,** nothing is lost. The request goes to you as **New**, with the client's exact words, and you are still briefed.

**Admin → Infinity Resolve** has these tabs:
- All requests (search and filters)
- AI conversation summaries
- Communication gaps
- Pending approvals
- My action items
- Developer tasks (grouped by assignee)
- Email briefings (view, resend, send today's summary)
- AI activity (every AI call, with model, result, latency and output)
- Settings

On a ticket you can:
- assign it, change status, priority, scope or category, and set a target date
- reply to the client or add internal notes (never shown to clients)
- manage its action items and gaps

Only the client can mark a fix as verified. The assistant never resolves tickets.

**Ticket statuses:** New → AI clarification ↔ Awaiting client response → Awaiting administrator review → Approved → In progress → Awaiting client verification → Resolved → Closed.

**Communication gaps:**
- **Detected daily:** unanswered client messages (tickets and project Messages), stalled approvals, approved tickets without an owner, clients not answering, overdue target dates, unverified fixes, and pending client approvals.
- **Detected when a request is confirmed:** missing details, contradictions or changed instructions (AI compares with the project's earlier requests), scope conflicts, repeated complaints and duplicates.
- **What a gap does:** creates an action item and notifies the assignee (or all admins). It clears automatically when the condition no longer applies.
- Nothing changes scope, deadlines or proposals.

**Email briefings** go through your existing SMTP and are logged in *Email briefings* and *Settings → Recent message deliveries*:
- **Per-ticket briefing:** sent once when the client confirms, with 11 sections. Its task list becomes **My Action Items**.
- **Urgent alerts:** critical issues, serious complaints, repeated issues, major scope conflicts, and high-priority approvals. Each ticket alerts once, and alerts are limited per hour.
- **Daily summary:** sent at 8 PM IST by the daily job (`/api/cron/resolve`, Vercel Cron `30 14 * * *`, `CRON_SECRET`), grouped by client and project.

Failed emails are retried up to 3 times. Links in emails open the admin dashboard and carry no tokens.

**Files and privacy:**
- Screenshots and voice notes are private documents. Uploads are limited to 4 MB because of Vercel's request limit, and images are checked to be real PNG, JPEG or WebP files.
- Voice recordings are kept only if the client ticks the consent box, and are deleted after 30 days (configurable).
- Clients are rate-limited per hour and per day.
- All tables use the same forced row-level security. Clients see only their own projects' tickets and client-visible messages; action items, gaps, briefings and AI logs are admin-only.

**Setup:** set `GROQ_API_KEY` (from console.groq.com) and the administrator email in **Admin → Infinity Resolve → Settings**. Email uses your existing SMTP; the daily job uses `CRON_SECRET`.
- **Changing the daily summary time:** edit the `/api/cron/resolve` schedule in `vercel.json`. The job sends the summary on its first run at or after the hour set in Settings.
- **Limits:**
  - Clicking individual elements inside the preview isn't possible because previews are hosted on another site, so visual feedback uses screenshots.
  - Pages refresh every few seconds, not instantly.
- **Tests:** `npm test` covers the service with a mocked Groq API and a local SMTP server. For browser tests, run `node e2e/mock-groq.mjs`, start the app with `GROQ_BASE_URL=http://127.0.0.1:4010 GROQ_API_KEY=test`, then run `E2E_GROQ_MOCK=1 npm run test:e2e`.

## Referral engine (feedback, referrals, leads, calls, conversions)

**1. Trigger.** When you set a project to **Completed**, a referral workflow is created, once per project. If the project is reopened, the workflow pauses; if it's cancelled, the workflow is cancelled. A project with an open complaint isn't eligible. Every step is recorded in **Referrals → Automation log**, with an event ID, status, attempts and a retry button.

**2. Feedback.**
- The client sees "Your project is complete!" in the portal and gets an email.
- Reminders are sent after 3 and 7 days by default, at most once each, and respect the client's email opt-out (**My Referrals → Email preferences**).
- The client gives five star ratings, comments, suggestions, and can tick consent to use the comments as a testimonial.
- How a response is classified:
  - **4–5 stars:** the referral invitation opens.
  - **3 stars:** the invitation is held and the project manager (or all admins) is told.
  - **1–2 stars:** no referral ask, and a high-priority **service-recovery ticket** is opened in Infinity Resolve.

  A very low score in any one rating, or an open complaint, also stops a response counting as "happy". The thresholds are configurable.

**3. Referring.** In **My Referrals**, the client can:
- create a secure link, `APP_URL/r/<random token>`, and share it by copy, WhatsApp, email, the browser's share menu or a QR code
- regenerate the link (the old one stops working) or turn it off
- introduce a business directly. The prospect's contact details are kept only if the client confirms they have permission, and the prospect is never contacted automatically.

The client's history shows privacy-safe labels only: "Enquiry submitted", "Under review", "Successful referral".

**4. Landing page and enquiry** (public, `/r/<token>`):
- **What it shows:** your services and the problems you solve, plus testimonials (only with the client's consent **and** your approval). It never names the referring client.
- **Checks:**
  - the token is validated on the server
  - unique daily visitors are counted without storing IP addresses
  - a hidden spam field and a timing check stop bots
  - enquiries per connection are rate-limited
  - duplicate enquiries are merged into the existing lead
  - self-referrals and existing clients are flagged and not credited
- **Attribution:** written once and locked in the database.

**5. Leads & pipeline** (**Admin → Referrals & leads**):
- **What a lead holds:** stages from *Enquiry submitted* to *Won / Lost / Disqualified*, an owner, a timeline, follow-up tasks and notes.
- **"Won" is never set by hand.** It follows the referred client's **first confirmed payment** (net of refunds; configurable to "proposal accepted"). A refund reverses the conversion.
- **Create client & proposal** turns the lead into a client record and opens the proposal builder. Sending and accepting the proposal update the lead automatically.

**6. Discovery calls:**
- The prospect books from `/book/<token>`, which arrives right after their enquiry and in the confirmation email. Only real free slots from your weekly hours are offered (**Discovery calls** tab).
- Double-booking is impossible: there's a unique database index on scheduled start times.
- Reschedule and cancel are supported. Confirmation and day-before reminder emails are sent, and you record outcomes and notes.

**7. Referral intelligence:**
- **Charts and tables:** a funnel, monthly acquisition, revenue, lead sources, stage distribution, time to conversion, a top-referrer leaderboard and results by service.
- **Calculation:** every number is calculated from database records, with filters, and the formula for each metric is shown on the page.
- **Optional AI (Groq):** feedback summaries, lead-qualification suggestions, follow-up drafts you edit before sending, and pipeline summaries. AI never sends anything or changes a stage, payment or contract.

**8. Daily automation:** feedback requests and reminders, delayed invitations, follow-up tasks (qualified with no call; call with no proposal), call reminders, outcome prompts, and retries of failed events and emails.
- It runs inside the existing 9:00 AM IST cron (`/api/cron/maintenance`), so no extra Vercel cron is needed.
- **Referrals → Run reminders & follow-ups now** runs it immediately.

**Settings** (**Referrals → Settings**):
- program on/off and pause
- email on/off
- feedback delay, reminder days, satisfaction thresholds and invitation delay
- link expiry, follow-up timing, default owner, enquiry rate limit and the conversion rule
- the share message and the landing page text

Rewards are not enabled.

## Growth portal (premium client experience)

Migration `010_growth_portal.sql` adds the growth features on top of the existing portal. Existing financial records are not changed.

**Client side**
- **Design:** dark and light themes (toggle in the sidebar or top bar; kept in a `theme` cookie), a bottom tab bar on phones, staggered card entrances and timeline animations. All motion is turned off for people who prefer reduced motion.
- **Dashboard** (`/portal/<project>`): your next step, 8 quick actions, a payment summary, recent activity built only from records the client may see, a recommended service with the reason, and a referral card.
- **UPI scanner:** **Pay by UPI** opens an animated scanner around the invoice's QR code. On phones there is also an **Open UPI app** button with the amount filled in. Payments still count only after an admin confirms them; "I've paid" only sends the reference (UTR).
  - The payee comes from **Settings → Maintenance & payments**. The migration fills in `9980801231@ybl` / "Infinity Web & Apps" only when no UPI ID was saved, and never overwrites one.
- **Review Studio** (`/portal/<project>/preview`): Pending review → Changes requested → Updated → Approved, desktop/tablet/mobile previews and full screen.
  - Requesting changes creates a revision task (Admin → Infinity Resolve → actions).
  - Approving answers the linked approval request. It records who approved and when, and never changes prices.
- **Services** (`/portal/services`): the admin-managed catalogue.
  - Recommendations come from the client's business category, each with its reason, and can be hidden.
  - **Request upgrade** records an inquiry, opens an opportunity in the pipeline (`source = upgrade_request`) and notifies admins. Nothing is charged.
- **AI advisor** (`/portal/advisor`): suggests only catalogue services.
  - Only the client's question and business category are sent to Groq.
  - Replies that state an unlisted price, a timeline or a guarantee are replaced.
  - Without `GROQ_API_KEY` (or with the advisor switched off) a rule-based matcher answers instead.
  - Chats expire after 90 days (purged by the daily cron), and clients can delete them.
  - **Request a consultation** creates opportunities (`source = ai_advisor`).
- **Meetings** (`/portal/meetings`): book, reschedule or cancel a 15-minute consultation, project check-in, design walkthrough or support call.
  - It uses the same calendar as discovery calls (**Referrals → Discovery calls → availability**), so only real free slots are offered, and a unique index plus a lock prevent double booking.
  - A video link is added only if a default meeting link is configured.
- **Growth Partner** (`/portal/referrals`): see **Infinity Growth Engine** below. A client can also submit a testimonial with consent to publish the exact text.
- **Account → Notify me by:** turn optional emails on or off. WhatsApp needs explicit consent, a phone number and the WhatsApp Cloud API variables. Until those are configured, nothing is sent and the page says so.

**Admin side**
- **Revenue & growth** (`/admin/growth`): 11 key numbers, with each definition on the page, and revenue from upgrades and referrals by month (confirmed payments net of refunds). Also the sales pipeline (New lead → Contacted → Interested → Demo scheduled → Proposal sent → Won / Lost), rewards waiting for approval, and failed jobs.
- **Services & upgrades** (`/admin/services`): edit the catalogue (price text, benefits, recommendation keywords, visibility) and update request statuses, which notifies the client.
- **Referral rewards** are replaced by Infinity Credits (see below). The old reward pages stay readable for history.
- **Showcase** (`/admin/showcase`, public at `/showcase`): case studies with before and after images and approved results. They can only be published once the client's permission is recorded. Testimonials are published only after admin review, and clients can withdraw them.

## Infinity Growth Engine (credits, offers, phone notifications)

Migrations `011` and `012_growth_engine.sql` add this. Existing payments, invoices and referral history are not changed.

**Infinity Credits — never cash.** 1 credit = ₹1 off Infinity services (optimisation, maintenance, SEO, new features…).
- **Earning:** when a referred client's payment is confirmed *and verified*, the referrer earns their tier % of it: Silver 5%, Gold 7% (3+ clients referred), Platinum 10% (10+). At most 5,000 credits per referred client. Credit payments, unverified payments and flagged leads (self-referral, already a client, duplicate, suspicious) never earn.
- **Lifecycle:** credits wait 14 days (the refund window), then become available, and expire 12 months later. A refund in the window cancels them; a later refund reverses unspent credits and alerts admins about any already spent. Ledger rows are never deleted.
- **Spending:** the client requests credits in **Infinity Credits** (`/portal/wallet`). An admin applies them to one of that client's issued invoices in the **Command Centre**. Credits cover at most 50% of a bill; the rest goes back to the client. Applied credits appear as a payment with method "Infinity Credits" and are excluded from revenue, conversion and earning.
- All numbers above are editable in **Admin → Offers & credits setup**.

**Offers first.** At login a client lands on **Offers** (`/portal/offers`) while they have live offers (they can turn this off). Admins create time-limited campaigns with a unique code, choose the reminder days, and channels (in portal, phone, email). Limits: 2 offer messages per client per week; opted-out clients get none; an optional "approve each day's messages first" switch. Coupons never stack (one per invoice) and are applied only to draft invoices.

**Offer and referral notifications.** Clients hear about every new offer straight away, in the portal and on their phone (Web Push, no third-party service and no cost):
- **Campaigns** starting today are announced the moment you create them, with the exact terms (discount, cap, service, end date, code). Clients who join later get the announcement on the next daily run. The first announcement of an offer always goes out; only reminders count toward the weekly limit.
- **Coupons** for existing clients, everyone or one client notify those clients when created (untick *Notify the clients who can use it now* to skip). "New clients only" codes notify nobody.
- **Referral offers:** *Announce a referral offer* (`/admin/growth-engine/campaigns`) sends your message plus the live referral terms (tier credit % and the welcome offer for referred businesses), optionally by email too. Raising a tier's % or improving the welcome offer in the settings tells clients automatically.
- **In the portal:** a "New offer" strip appears at the top of every page and the **Offers** tab shows a count until the client opens Offers (or Growth Partner for referral offers) or dismisses it.
- **By SMS, from your own phone (free, no gateway):** **Text offers** (`/admin/growth-engine/sms`) lists every live campaign, coupon and referral announcement (last 30 days) with every client who has a phone number, finished projects included. **Send SMS** opens your phone's messages app with the number and the offer already written (terms, code, and for referral offers the client's own referral link); you press send. The page remembers who you've texted, and the menu shows how many are left. Every new offer sends all admins a portal and phone notification to text it. If a client replies STOP, tap **Opted out**.
- Clients who turned off offer reminders never get any of these.

**Prospects.** The referral landing page (`/r/<token>`) shows the referrer's first name only if that client allowed it (never contact details), a personal welcome offer (default 10% off, max ₹10,000, valid 10 days) created when they enquire, and a public AI consultant. The consultant suggests only catalogue services, stores nothing the visitor types, works only on an active link, and is limited to 20 questions per visitor per day.

**Admin.** **Growth engine** (`/admin/growth-engine`): key numbers, the 8-stage referral pipeline, revenue vs credits by month, credit requests to apply, top partners, flagged activity and manual credit adjustments (always audited). **Offers & credits setup** (`/admin/growth-engine/campaigns`): campaigns, coupons, tiers and follow-up timing.

**Daily job.** The existing maintenance cron also approves due credits, expires old ones, recalculates tiers, sends campaign reminders and follow-ups.

**Phone notifications (Web Push).** Every portal notice can also arrive on the phone, even when the portal is closed.
- Set `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` (and optionally `VAPID_SUBJECT`) — generate them with `npx web-push generate-vapid-keys`. Without them the page says phone notifications are not set up yet, and nothing is sent.
- **Android / desktop:** tap **Turn on notifications** in Offers or the Command Centre and allow.
- **iPhone / iPad (iOS 16.4+):** open the portal in Safari → Share → **Add to Home Screen**, open it from the home-screen icon, then turn notifications on. The page shows these steps.
- A notification counts as sent only when the push service accepts it; expired devices are removed automatically.

## Getting more clients (Admin → Growth → Get more clients)

Everything here is free and uses no outside service.

- **Client goal** on the admin dashboard and this page: clients so far against the target (default 32 by 31 Jan 2027), new clients needed per week, and roughly how many more leads that takes. Leads are counted by source over 60 days.
- **Public enquiry page `/start`**: anyone can enquire, no referral link needed. Enquiries become `direct` leads with the welcome offer and the booking link, and the lead's owner gets a phone (web push) alert straight away plus an email. Add `?src=instagram` (google, whatsapp, linkedin, qr…) to the link to see which channel each lead came from. The sign-in page links to it.
- **Free website check** on `/start`: a visitor enters their site and gets a score out of 100 with fixes (https, speed, mobile, Google title and description, heading, image text, tap-to-call / WhatsApp, enquiry form, social preview, business details, analytics, footer year). The results pre-fill the enquiry, and the admin lead page shows them so you can open the call with them. The page is fetched server-side once, only from public addresses (no private, local or metadata IPs, redirects re-checked), ports 80/443, 9 s and 1.5 MB at most; 8 checks per visitor a day and 300 an hour overall. IPs aren't stored, only a daily hash.
- **Referral kit**: every client now gets a referral link automatically (texts from *Text offers* always include it), unless you turned their link off. Send each client their link by SMS or WhatsApp from your phone, and give them the **"Website by Infinity Web & Apps" badge** (plain HTML, no script) for their site footer. Clients also see the badge on their Referrals page. Badge enquiries are tagged `badge`.
- **Referral sprint**: a limited-time bonus (e.g. +5%) on referral credits for referrals whose enquiry arrives during the sprint, still within the per-referral cap. Starting one tells every client at once (portal, phone, and a ready-made text in *Text offers*).

Migration `014_inbound_growth.sql`.

### Referral offer: the gift grows with the project

Clients see it on *Offers* (3D page), with a card on their dashboard and on *Growth Partner*. Settings and unlocked gifts: **Admin → Get more clients → Referral offer**.

- **Gifts** (defaults): project from ₹10,000 → 1 free upgrade; ₹20,000 → 2 upgrades + 1 month of maintenance; ₹40,000 → website redesign + 2 months; ₹1 lakh → new website + 3 months. The amounts, months and dates are editable.
- **When it unlocks**: the referred business must have enquired during the offer and paid for its project in full: the whole accepted proposal total, with no open invoice. Without an accepted proposal the project must also be marked completed. One gift per referred client; flagged referrals never count. A refund withdraws an unused gift; paying again brings it back.
- **Extras**: the friend gets 1 free upgrade after its first payment; the third referral paid in full in a year earns 6 months of maintenance. "First 5 new clients" is only shown (until 10 January) and is given by hand.
- **Claiming**: upgrade gifts are chosen on the page, other gifts are started with one button. Admins are notified.

Migration `016_referral_rewards_2027.sql`. It also ends the Christmas offer on 31 Dec 2026; referrals from before then keep the Christmas gift.

## Christmas referral offer and snow theme

*Get more clients → Christmas referral offer* (admin).

- **The offer**: refer a friend by the end date (31 Jan 2027 by default). If the friend takes a **Basic website**, the client who referred them gets **2 months of free maintenance**; a **Premium website** gets them **5 free change requests**. Only for referrals: the gift unlocks when the referred business pays its first invoice (one gift per referred client, the referral must have enquired during the offer, flagged referrals never count). Basic or Premium is decided by the referred client's accepted proposal value (Premium from ₹15,000 by default); you can switch it on the gift.
- **Gifts**: clients see unlocked gifts on *Offers*, and claim them before they expire (6 months by default): start the free maintenance, or send change requests one at a time. You get a notification for each, and can mark gifts delivered or cancel them.
- **Telling clients**: the offer card shows on every client's project home, *Offers* and *Growth Partner* pages with their own link. *Send to all clients now* notifies every client in the portal, on their phone (web push) and by email, and puts a ready-made text for each client (with their link) in *Text offers*. If you don't press it, the daily job sends it once by itself.
- **Snow theme**: while the theme is on and the dates are running, snow falls on every page (sign-in, `/start`, referral pages, both portals), and cards get a snow cap. Turned off for anyone with "reduce motion" set. Both the offer and the snow switch off by themselves after the end date.

Migration `015_seasonal_offer.sql`.

## View as client

**View as client** is on every client page and project page. It opens the real portal exactly as that client sees it, with a banner across the top and an **Exit client view** button.
- **Read-only, no trace.**
  - Every database transaction in this mode runs with the client's own permissions and is then rolled back. Even things a page normally records, like "proposal viewed" or "messages read", are never saved.
  - Every action (sending a message, approving, paying, changing settings) is refused.
- **Session.**
  - The view lasts 60 minutes. It is tied to your admin session through an HMAC-signed, `httpOnly` cookie that only applies to `/portal` pages, so admin pages in other tabs keep working as you.
  - Signing out of your admin account ends it.
- **Audit.** Each view is recorded in the audit log ("Admin viewed the portal as the client").
- **Requirement.** The client needs a portal account (an accepted invitation).

## Client links

Every link the portal sends (invitations, emails, notifications) is built from `APP_URL`.
- If a client isn't signed in, they're taken to sign-in and then straight back to the page in the link.
- Set `APP_URL` to your **production** address, for example `https://your-project.vercel.app` or your own domain. Vercel *preview* and deployment links (`…-git-…vercel.app`, `…-abc123xyz-…vercel.app`) show clients a Vercel login.
- **Admin → Settings → Client portal link** warns you if `APP_URL` looks like one of those. If clients still see a Vercel login, go to Vercel → **Settings → Deployment Protection** and disable *Vercel Authentication*, or set it to cover previews only.

## Maintenance & billing

**Admin → Maintenance** tracks the free maintenance period for every project. Configure it in **Settings → Maintenance & payments**.

- **When it starts.** By default, the period starts when the first proposal is created for the project. You can switch this to "proposal accepted" or "project delivered". It lasts 6 calendar months by default; month ends are clamped, so 31 Aug runs to 28/29 Feb. All dates are in India time (IST). You can override the dates per project.
- **Statuses:** free maintenance, expiring soon (≤ 30 days), free period expired, awaiting client, paid maintenance, payment overdue, cancelled. Projects can also be marked exempt or paused.
- **Notifications** go out by email and WhatsApp, to the client and to you:
  - reminders 30 and 7 days before expiry
  - an expiry notice
  - monthly invoice reminders
  - payment confirmations
  - overdue reminders
  - admin alerts, including when a client reports a payment

  Each one is sent once, using a unique key per project and period, so re-running the check never duplicates anything. Every attempt is logged. Failures are retried a limited number of times. If a run is missed, reminders are still sent within a 2-day catch-up window, and the expiry notice is always sent, even late. You can edit all templates.
- **Paid maintenance is opt-in only.** Nothing is charged just because six months have passed.
  - The client sees the fee, tax, monthly total, what's included and excluded, and the payment and cancellation terms. They confirm with two checkboxes and a typed name, and that consent is stored permanently.
  - Hosting and domain renewal appear as included only for projects where you tick "covers hosting & domain renewal".
- **Billing.** Each month an ordinary invoice is issued a few days before the billing date: only one per billing period, and never for exempt, paused or cancelled projects.
  - Clients pay by scanning the UPI QR code, or by bank transfer, using the details you enter in Settings. Then they tap "I've paid" with their UTR.
  - The payment stays *pending* until you confirm it after checking your bank. Only then does the project show as paid.
  - Clients can cancel from the portal. Unpaid invoices that aren't due yet are voided.
- **The daily check** runs from Vercel Cron (`vercel.json`, 03:30 UTC = 09:00 IST). It calls `/api/cron/maintenance` with `CRON_SECRET`. You can also click **Run check now** on the Maintenance page or run `npm run maintenance:run`.

**Testing without waiting six months:**
- On a project's maintenance page, set the expiry date to today, or to 30 or 7 days from now, then click **Run check now**.
- Or simulate a date: `npm run maintenance:run -- --date 2027-04-01`.

  Real messages are sent if email or WhatsApp is configured, so test against a test client.
- `npm test` covers all scenarios using a local fake SMTP server and a mocked WhatsApp API.

## Workflow

1. **Admin → Clients → New client.** Then create the project. The standard 14-step website milestone plan with weights is optional, and you can edit, reorder or delete milestones.
2. **Proposal tab → Create proposal for this project.** The proposal builder opens for that client and project. Price it, set the payment milestones, then send it. Proposals created this way link to the project automatically.
3. **Client page → Create invitation link.** If email is configured it is sent; otherwise copy the link, or use **Open in WhatsApp** for a pre-filled chat.
4. **The client reviews the proposal** (Portal → their project → Proposal, or "Needs your attention"). They accept it, ask questions, request changes or decline. Requested changes lead to **Create revised version**.
5. When the proposal is accepted you are notified, and the project overview shows **Confirm commencement & payment terms**, with a reminder to invite the client if they haven't joined yet. The accepted proposal now drives **Invoices & payments**:
   - the project total
   - confirmed payments received
   - the remaining balance
   - the payment schedule, with **Create invoice** for each milestone
6. Day-to-day work:
   - update milestones (progress is the weighted share of completed milestones)
   - publish preview URLs
   - post updates, including internal-only ones
   - request approvals or feedback
   - answer messages
7. **Invoices & payments:** create invoices from the accepted payment milestones, issue them, and record payments as pending or confirmed. Overdue invoices are flagged and never marked paid.
8. Complete the final milestones and set the project to **Completed**. Projects can also be put on hold, set to waiting for client, cancelled or declined.

## Cloudflare Workers

The portal runs on Cloudflare Workers through the OpenNext adapter. The database stays on Neon, reached through Hyperdrive.
- `npm run cf:build` builds it, `npm run cf:preview` runs it locally in the Workers runtime, and `npm run cf:deploy` builds and deploys (needs `npx wrangler login`).
- Settings are in `wrangler.jsonc`. Set secrets in the Cloudflare dashboard (Workers → `client-portal` → Settings → Variables and Secrets) or with `npx wrangler secret put NAME`. `DATABASE_URL` is not used there: the connection lives in the Hyperdrive config.
- Keep Hyperdrive **query caching off**. Results depend on the signed-in user (row-level security).
- `worker.ts` runs the same daily jobs as `vercel.json`. Run them on one host only. Set the SMTP secrets before enabling them, or reminders are used up without being emailed.
- SMTP must use port 465 or 587; Workers block port 25.

## Deployment checklist

Before using the portal with a real client:

**Required**
- [ ] **PostgreSQL 14+** (for example Neon, Supabase Postgres, Railway, RDS). Create a dedicated role that is **not** a superuser and does **not** have `BYPASSRLS`, give it ownership of the database, and set `DATABASE_URL`. After deploying, **Admin → Settings → Security** must show "Row Level Security: Enforced".
  - On Supabase, don't use the default `postgres` role. Create your own login role.
  - Behind a transaction pooler (PgBouncer or a Supabase pooler on port 6543), prepared statements are disabled automatically when the URL contains `pooler` or `pgbouncer`.
- [ ] Run `npm run db:migrate` against the production database.
- [ ] **Node.js 20+ host** for Next.js (Vercel, Railway, Render, Fly.io or a VPS). Files are stored in Postgres, so stateless or serverless hosts work.
- [ ] Set `APP_URL` to the public HTTPS URL (it is used in invitation links) and `COOKIE_SECURE=true`.
- [ ] Create your admin account with `npm run admin:create`, using a strong unique password. If the host has no shell, set a long random `ADMIN_SETUP_TOKEN` once, visit `/setup`, then **remove the variable**. The page disables itself as soon as an admin exists.
- [ ] Set the company details printed on PDFs: `COMPANY_NAME`, `COMPANY_EMAIL`, `COMPANY_PHONE`, `COMPANY_ADDRESS`, `COMPANY_TAX_ID` (GSTIN, if registered).
- [ ] Review **Settings → Pricing configuration** (packages, services, terms, tax). Tax defaults to 0%.
- [ ] Don't seed sample data in production, or run `npm run sample:remove` if you did. Settings shows how many sample clients exist.
- [ ] Set up daily database backups with your provider.

**Optional integrations.** Each one shows its setup status in Settings. When a provider isn't configured, nothing is reported as delivered.
- [ ] **Email (SMTP):** `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD`, `SMTP_FROM`. Any SMTP provider works (Google Workspace, Zoho, Brevo, Postmark, SES…). Set up SPF and DKIM for the sending domain.
- [ ] **WhatsApp Cloud API:** `WHATSAPP_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_TEMPLATE_NAME`. You need a Meta Business account and an approved template with one body variable. Without it, use the manual **Open in WhatsApp** button.
- [ ] **Maintenance check:** set `CRON_SECRET` (`openssl rand -hex 32`) in Vercel. `vercel.json` schedules the daily call. Check **Admin → Maintenance**: "Last check" should update daily.
- [ ] **Phone notifications:** `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` (`npx web-push generate-vapid-keys`). Then turn notifications on from your own phone and use **Send a test**.
- [ ] **Payment details:** **Settings → Maintenance & payments** → UPI ID and bank details. Migration 010 pre-fills `9980801231@ybl` if none was saved. Scan the QR preview with your phone to check the payee name, but don't pay.
- [ ] **Razorpay:** `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`. Test with test-mode keys first. For the webhook, set `RAZORPAY_WEBHOOK_SECRET` and point a Razorpay webhook (events `payment.captured`, `order.paid`) at `https://<your-domain>/api/razorpay/webhook`.

**Keep secret.** Never commit these values or expose them to the browser: `DATABASE_URL`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET`, `SMTP_PASSWORD`, `WHATSAPP_TOKEN`, `ADMIN_SETUP_TOKEN`, `CRON_SECRET`, `GROQ_API_KEY`, `VAPID_PRIVATE_KEY`. All of them are read only on the server.

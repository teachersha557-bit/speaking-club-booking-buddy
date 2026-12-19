# Teacher Sha Speaking Club — deployment guide (Kelas Speaking Hebat, monthly cohort)

This project has two parts:

| Part | What it is | Where it goes |
|---|---|---|
| **Website** — folder [`website/`](website/) | Your public pages (same design) updated with the poster, 3 packages, a new booking page and a referral box | Your existing Netlify site `teachershaspeaking.netlify.app` |
| **Booking engine** — everything else | Database, payment checking, Google Calendar/Meet, emails, WhatsApp, private `/admin` dashboard | A **second** Netlify site, e.g. `teachersha-booking.netlify.app` |

```text
teachershaspeaking.netlify.app   (website/ — your design)
        │  booking form       ──POST──►  ENGINE/api/public/bookings
        │  /booking/TSC-XXXXXX ──GET───►  ENGINE/api/public/bookings/TSC-XXXXXX
        ▼
   Student pays at BCL  ──notification──►  ENGINE/api/public/bcl/webhook
                                          (always re-checked with the BCL API)
ENGINE → Supabase database (bookings, seats, payments, referral credit, logs)
       → Google Calendar: ONE recurring event + ONE Meet link per month
       → Gmail: confirmation + month-link + "continue your class" emails
       → WhatsApp: renewal reminder only (off until you switch it on)
       → /admin dashboard (only teachersha557@gmail.com)
```

Students never see the engine site. They keep using your website and BCL.

---

## How the new system works

**Cohort** (starts Tue 5 Jan 2027, 8–9 PM, Google Meet, max 10 per month):

| Month | Classes |
|---|---|
| Januari 2027 | Tue 5, 12, 19, 26 Jan |
| Februari 2027 | Tue 2, 9, 16, 23 Feb |
| Mac 2027 | Tue 2, 16, 23 Mar and **Sat 27 Mar** (replaces 9 Mar, the eve of Hari Raya) |

**Packages** (paid upfront, one payment):

| Package | Price | Classes | Shown on the site |
|---|---|---|---|
| 1 month | RM107 | 4 | RM107 · 4 kelas |
| 2 months | RM194 | 8 | RM97 / sebulan · 8 kelas |
| 3 months | RM261 | 12 | RM87 / sebulan · 12 kelas · "Paling berbaloi" |

The total only appears on the booking page, just before the pay button (and in the email).
Prices live in the database table `packages` and are read by the server — never trusted from the browser.

**Booking rules**
- A student books a start month and a package. January start: 1, 2 or 3 months. February: 1 or 2. March: 1.
- A month closes for booking when its **first class starts (8 PM)**. Registering mid-January means starting in February.
- 10 seats **per month** (everyone in a month attends all its classes). A package needs a seat in every month it covers.
- A held seat lasts 20 minutes. After March starts, the page says a new cohort is coming. Nothing else happens yet at the end of the cohort.

**Emails and messages**
1. **Payment verified → confirmation email**: booking summary, amounts, the **first month's** Meet link, and the dates on which later links will arrive. Includes the student's referral code.
2. **3 days before month 2 / month 3 starts (10 AM)** → "Your Februari/Mac class link" email to students who bought that month. The student is added to that month's calendar event at that time.
3. **Morning after a student's last paid month (10 AM)** → "Continue class by purchasing here" email with the next month's dates and a button to the booking form (pre-filled). Sent once, only while the next month is still open and has seats, and only to students who haven't already booked it. Not sent after March (nothing to sell yet). Students can be stopped from these emails in **Admin → Students**; each email says "reply STOP".
4. **3 days before a month starts (11 AM)** → one personal WhatsApp **renewal reminder** to students from the previous month who have not booked the new month yet (only if consented, and only after `WHATSAPP_LIVE=true`). Class-day reminders are NOT automated: Teacher Sha posts them in the group chat each morning.

**Referral (RM10 + RM10)**
- Every paid student gets a code like `SHA-4F7KQ` (on the booking page and in emails).
- A new student who enters it gets **RM10 off** their first booking.
- When that friend's payment is verified, the referrer earns **RM10 credit** — credits stack and expire **1 month** after they're earned.
- Credit is applied automatically on the referrer's next booking (the payment can never go below RM10). BCL is asked for the reduced amount and the check expects exactly that amount.
- Own code, own email/WhatsApp number, unknown codes and returning students are refused. If a booking that earned credit is cancelled in the admin, the unused credit is voided.

---

## What has been tested here vs. what you must test

| Area | Status |
|---|---|
| Calendar rules, email timing (3 days before, morning after, catch-up, stop at class start) | Unit-tested |
| Seats, 20-min holds, package rules, month closing, referral/credit rules, no overselling | Tested on a real PostgreSQL database |
| Whole engine flow (booking → payment check → calendar event per month → emails once → referral credit → capacity → cancel) | **Tested end-to-end** (`scripts/e2e`) on a real PostgreSQL + PostgREST with **fake** BCL/Google/Gmail |
| New website pages | Tested in a real browser against the running engine |
| Netlify build | Builds with the Netlify preset |
| **Real BCL API, Google Calendar/Meet/Gmail, WhatsApp, Supabase hosting, Netlify hosting** | **Not run — these need your accounts.** Follow the test checklist at the end before taking real payments. |

> BCL: this environment could not open BCL's documentation. The calls used (`POST /v1/payment-link`,
> `GET /v1/transactions/{order}` and `GET /v1/transaction/{order}` in test mode) must be **confirmed in BCL
> test mode** (step 7). If BCL cannot create a link with a custom amount, referral credit cannot work and
> the three prices need three separate BCL forms — tell me what BCL's test mode shows.

---

## Monthly costs

| Service | Cost |
|---|---|
| Netlify (engine site) | Free plan is normally enough. |
| Supabase | Free plan (500 MB). The 10-minute job keeps the project from being paused. |
| Google Calendar, Meet, Gmail API | Free. Gmail sends up to ~500 emails/day from a personal account. |
| BCL | Your existing BCL/Bayarcash fees only. |
| WhatsApp (Meta) | Per delivered template message (class reminder ≈ US$0.014 utility, Malaysia — check Meta's current rate card). Up to 12 reminders per student per cohort. |

---

## Step 1 — Database (Supabase)

1. Create a free project at https://supabase.com (region: Singapore).
2. Dashboard → **SQL Editor** → paste the whole of [`supabase/setup.sql`](supabase/setup.sql) → **Run**.
3. Dashboard → **Project Settings → API**: copy the Project URL, the publishable/anon key and the
   **service_role / secret key** (keep this secret).
4. Dashboard → **Authentication → URL Configuration**:
   - Site URL: `https://YOUR-ENGINE-SITE.netlify.app`
   - Redirect URLs: add `https://YOUR-ENGINE-SITE.netlify.app/auth`
5. Dashboard → **Authentication → Email Templates → Magic Link**: make sure the template contains
   `{{ .ConfirmationURL }}` (the link) and optionally `{{ .Token }}` (a 6-digit code you can type in).
6. The admin email is `teachersha557@gmail.com`. To add another admin later, run in the SQL editor:
   `insert into public.admin_emails values ('other@gmail.com');`

> Already using Lovable Cloud with an older version of this database? Run
> `drizzle/migrations/0004_cohort_packages.sql` once (it is safe to run twice). It adds the months, packages and
> referral tables and replaces `create_booking` / `confirm_booking`.

## Step 2 — Create the engine site on Netlify

1. Netlify → **Add new site → Import an existing project → GitHub** →
   `teachersha557-bit/speaking-club-booking-buddy`, branch `main` (after merging this work).
2. Build settings come from `netlify.toml` (build `npm run build`, publish `dist`). Leave them.
3. **Site configuration → Environment variables**: add everything from [`.env.example`](.env.example)
   that you have so far. Minimum to start:
   `VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_URL`,
   `SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `CRON_SECRET`.
4. Deploy. Rename the site (e.g. `teachersha-booking`).
5. Open `https://YOUR-ENGINE-SITE.netlify.app/auth`, sign in with teachersha557@gmail.com,
   open **Setup** in the dashboard to see what is still missing.
6. Netlify → **Functions**: you should see `job-payments`, `job-class-reminders` and
   `job-month-emails` marked *Scheduled*.

After changing any environment variable, redeploy (Deploys → Trigger deploy).

## Step 3 — Google Calendar, Meet and Gmail

The system uses **your own Google account** so the events, Meet links and emails come from you.

1. https://console.cloud.google.com → create a project "Teacher Sha Booking".
2. **APIs & Services → Library**: enable **Google Calendar API** and **Gmail API**.
3. **OAuth consent screen**: User type *External*, add your email as a test user,
   scopes: `.../auth/calendar.events` and `.../auth/gmail.send`.
   Then click **Publish app → In production**. (In *Testing* mode Google expires the
   token after 7 days. You don't need Google verification for your own account —
   you'll just see an "unverified app" warning once; click *Advanced → continue*.)
4. **Credentials → Create credentials → OAuth client ID** → *Web application*.
   Authorized redirect URI: `https://developers.google.com/oauthplayground`.
   Copy the Client ID and Client secret.
5. Go to https://developers.google.com/oauthplayground → ⚙️ → tick *Use your own OAuth credentials* → paste them.
   In "Input your own scopes" enter:
   `https://www.googleapis.com/auth/calendar.events https://www.googleapis.com/auth/gmail.send`
   → **Authorize APIs** (sign in as teachersha557@gmail.com) → **Exchange authorization code for tokens**.
   Copy the **Refresh token**.
6. In Netlify set `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REFRESH_TOKEN`
   (and optionally `EMAIL_FROM`). Redeploy.

How it behaves with a personal Gmail account:
- **One recurring event per month** (8–9 PM Asia/Kuala_Lumpur, including the Saturday in March) is created the
  first time someone pays for that month; Google generates **one Meet link for the whole month**. Every student
  of that month is added to the same event.
- A student's first month is added when they pay. Months 2 and 3 are added 3 days before they start, together with
  the "class link" email, so later links are not shared early.
- Students get a normal Google Calendar invitation from your Gmail. Guests cannot see each other.
- Students who aren't signed in to Google may have to "Ask to join" — you admit them in Meet.
  To let anyone with the link join directly, change your Meet *Host controls → Quick access* setting.

## Step 4 — BCL payments

1. In your BCL dashboard create an **API token** and copy your **Bayarcash portal key**.
2. Set `BCL_API_TOKEN`, `BCL_PORTAL_KEY`, keep `BCL_TEST_MODE=true` while testing.
   (Enter these only in Netlify's environment-variable screen — never in chat, email or the website.)
3. Set the BCL **callback / webhook URL** to
   `https://YOUR-ENGINE-SITE.netlify.app/api/public/bcl/webhook`
   (add `?key=...` if you set `BCL_WEBHOOK_KEY`).

How payments are matched to bookings:

- **Payment link mode (default, required for 3 prices and referral credit):** for each booking the engine asks BCL
  to create a payment link for the **exact amount due** whose **order number is the booking reference** (TSC-XXXXXX),
  with the student's name/email pre-filled. Money still goes to your BCL/Bayarcash account.
- **BCL form mode (fallback only):** if the BCL API keys are missing or link creation fails, the booking page sends
  students to your existing form `https://teachersha.bcl.my/form/spekaing-club` and tells them the amount and
  reference to type in. A fixed form can't handle three prices and referral credit well, so treat this as an emergency
  fallback. Anything that can't be matched appears in **Admin → Payments → Needs attention**.

Every payment is confirmed only after the engine itself asks BCL and checks: paid status, the **exact amount due for
that booking**, MYR, the order/booking reference, the payer email matches the booking (or you confirm identity manually),
and that the BCL order hasn't already been used. A browser redirect or a webhook alone never confirms a booking.

## Step 5 — Put the new website live

The updated pages are in [`website/`](website/): `index.html`, `booking.html`, `_redirects` (unchanged),
`config.js` and `tsc-engine.js`.

1. Open `website/config.js` and change the one line to your engine address, e.g.
   `window.TSC_ENGINE = "https://teachersha-booking.netlify.app";`
2. Netlify → your existing site (**teachershaspeaking**) → **Deploys** → drag the **contents of the `website` folder**
   (or the zip's contents) onto the deploy area. The design, fonts and booking URL structure
   (`/booking/TSC-XXXXXX?s=YYYYMMDD`) are unchanged.
3. Make sure `ALLOWED_ORIGINS` on the engine site is exactly your public site address.
4. Netlify Forms still keeps a backup copy of each registration (form `speaking-club-booking`).
5. Your hero image and `images/feedback-*.jpg` references are unchanged. If you keep the feedback screenshots in an
   `images` folder, include that folder in the deploy.

Items worth re-reading before you publish (carried over from your old terms, adapted to months — please confirm):
the refund line ("Tiada refund selepas kelas pertama bagi bulan yang dibayar bermula, tetapi slot boleh ditukar dengan 1
orang lain"), the 15-minute "kelas burn" rule, and the replacement-class rule.

## Step 6 — WhatsApp (Meta Cloud API)

1. Meta Business account → https://developers.facebook.com → create an app (type *Business*) → add **WhatsApp**.
2. Add and verify a phone number that is **not** used in the normal WhatsApp app.
3. Business Settings → System users → create one, give it the app + WhatsApp account, generate a
   **permanent token** with `whatsapp_business_messaging` and `whatsapp_business_management`.
4. Copy the **Phone number ID**, the token, and the app's **App secret** (App settings → Basic).
5. WhatsApp → Configuration → Webhook: URL `https://YOUR-ENGINE-SITE.netlify.app/api/public/whatsapp/webhook`,
   verify token = your `WHATSAPP_VERIFY_TOKEN`; subscribe to `messages`.
6. Create one template (language *English*, code `en`) and wait for approval (up to 48 h):

   **`renewal_reminder`** — category **Utility**
   ```
   Hi {{1}}! 😊

   Thank you for joining Teacher Sha's Kelas Speaking Hebat. Registration for {{2}} is still open, and the first class is {{3}}.

   Continue your class here: {{4}}

   Seats are limited to 10 per month.
   ```
7. Set `WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_APP_SECRET`,
   `WHATSAPP_VERIFY_TOKEN`. Leave `WHATSAPP_LIVE=false` until you've tested with your own number,
   then set it to `true` and redeploy.

Rules built in: only paid, confirmed, consenting, active students who have not already booked the next month; at most one
message per student per month (safe if a job runs twice); students who reply STOP are opted out.

## Step 7 — Test before going live (BCL test mode)

Use the admin dashboard to watch each step. Use your own email/phone and (for dates) the real calendar —
the January block closes on 5 Jan 2027 at 8 PM.

1. On the public site book **3 months from January** → booking page shows the dates, the total and a Pay button.
2. Pay in BCL test mode → within seconds (webhook) or ≤10 min (scheduled check) the page says **confirmed**; Payments shows *verified*.
3. Check: **one** Calendar event for January with a recurrence for all its dates; you are a guest; one confirmation email with the **January link only**, the dates the February/March links will arrive, and your referral code.
4. Book a second test student (different email/phone) for January with your referral code → their total is RM10 less; after they pay, **you** have RM10 credit (Admin → Students).
5. Book again with your first email for a free month → RM10 credit is taken off; BCL asks for the reduced amount.
6. Book and don't pay → after 20 minutes it shows *expired* and the seat is released.
7. Pay the wrong amount in test mode → booking shows *needs_resolution*, no links sent.
8. Fill January (10 bookings) → January shows *Penuh* on the site; packages that include January are refused.
9. After the 3-day mark (or by setting a test date), run **Admin → Run checks now** / wait for `job-month-emails` → the February-link and "continue" emails arrive once.
10. With `WHATSAPP_LIVE=true`, book Month 1 yourself and wait for the renewal reminder 3 days before Month 2 (or ask me to run the job for a test date).
11. Then set `BCL_TEST_MODE=false`, redeploy, make one real payment, and you're live.

## Environment variable reference

See [`.env.example`](.env.example). Secrets are only ever read on the server.

## Troubleshooting

- **Admin says "not an admin account"** — sign in with teachersha557@gmail.com, or add your email to `admin_emails` (Step 1.6) and sign in again.
- **Calendar: "Google Calendar is not connected"** — set the three `GOOGLE_*` variables and redeploy.
- **Google `invalid_grant`** — the refresh token expired or was revoked (usually because the consent screen was still in *Testing*). Publish it and create a new refresh token.
- **Booking form says "Tempahan online belum tersedia"** — `website/config.js` still has the placeholder, or `ALLOWED_ORIGINS` on the engine doesn't match the public site address.
- **Nothing happens every 10 minutes** — check `CRON_SECRET` is set and Netlify → Functions → `job-payments` logs.

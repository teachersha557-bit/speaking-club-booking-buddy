# Teacher Sha's reminder system: how to keep it running (no code needed)

## What this is
On the day after a month's last class (11:00 AM Malaysia time), the booking engine on Cloudflare sends a
WhatsApp reminder to students who have not booked the next month. It sends through **WAHA**, a free program
that acts like WhatsApp Web. WAHA runs on a Hugging Face Space and is linked to your **spare phone number**.

Nothing else is affected. Bookings, payments and emails never depend on WAHA.

## Test mode (starts ON)
While `WAHA_TEST_MODE` is not exactly `false`, **no student is ever messaged**. The system only counts who
*would* get a message. To go live, set `WAHA_TEST_MODE` to `false` (see "Change a setting" below).

## Before each send day (about 5 minutes)
Send days are the morning after each month's last class (27 Jan, 24 Feb, 17 Mar 2027 for the current calendar).
1. Open your Hugging Face Space page. If it says "Sleeping", press **Restart** or **Wake up** and wait about 2 minutes.
2. Open the Space's `/dashboard` page (log in with the dashboard username and password you set).
3. If the session says **WORKING**, you're done. If it says **SCAN_QR_CODE** or **STOPPED**, see the next section.
4. At 11:00 AM the engine sends by itself. It tries again at 11:15 and 11:30, then again the next morning if some were missed.

## Re-scan the WhatsApp QR code
1. On your spare phone: WhatsApp → Settings → **Linked devices** → **Link a device**.
2. On the Space's `/dashboard` page: open the session called `default`, press **Start**, and wait for the QR code.
3. Scan the QR code with the spare phone. The status changes to **WORKING**.
You may need to do this after the Space restarts, because free Spaces can forget the login.

## Change a setting (message text, test mode, test number)
1. Go to dash.cloudflare.com → **Workers & Pages** → **teachersha-engine** → **Settings** → **Variables and Secrets**.
2. Click **Edit** next to the setting, change the value, then **Deploy**.

| Setting | What it does |
|---|---|
| `RENEWAL_MESSAGE` | The message text. Use `{name}`, `{slots_left}`, `{next_month}`, `{first_class}`, `{renew_url}`. Type `\n` for a new line. |
| `WAHA_TEST_MODE` | `true` = nobody is messaged (default). `false` = live. |
| `WAHA_TEST_NUMBER` | Your own WhatsApp number for the test message. |
| `WAHA_BATCH` | Students per run (default 5). Leave it. |

The time (11:00 AM) is set in **Workers & Pages → teachersha-cron → Settings → Triggers → Cron Triggers**.
Times there are UTC. Malaysia is UTC+8, so 11:00 AM Malaysia = `03:00` UTC. Leave this alone unless you really need to.

## Send yourself a test message
Use the manual link (it needs the secret `MANUAL_TRIGGER_KEY`, kept private):
`POST https://teachersha-engine.teachersha557.workers.dev/api/public/whatsapp/trigger?action=test`
with the header `X-Manual-Trigger: <your key>`. Other actions: `status` (is WAHA awake?) and `run` (run the reminders now).
In test mode `run` still messages nobody.

## See what was sent (logs)
- Cloudflare → **Workers & Pages** → **teachersha-cron** → **Logs** shows each scheduled run (`[renewal_reminders] 200 {...}`).
  - `"waiting": "WAHA not ready…"` means WAHA was asleep or logged out. Wake it, scan the QR code, and it retries.
  - `"test_mode": true` means test mode is still on.
  - `"sent": 5, "more": true` means more students will go on the next run.
- Supabase → Table editor → `notifications` shows every message with its status (`sent` or `failed`) and the reason.

## If something goes wrong
- Nothing sends: check test mode, then the Space status, then the QR code.
- A student didn't get it: look for them in `notifications`. `failed` plus a reason like "phone number does not look valid" means their number is wrong.
- A message can't be sent twice to the same student for the same month.

# Deploying on Cloudflare (instead of Netlify)

Everything about the booking system (database, BCL, Google, WhatsApp, the monthly rules) is the same as in
[DEPLOY-NETLIFY.md](DEPLOY-NETLIFY.md): follow Steps 1, 3, 4, 6 and 7 there. Only the **hosting** changes.

| Part | Cloudflare product | What to do |
|---|---|---|
| **Website** (`website/` folder) | **Pages** (static) | Upload the folder or the zip. `_redirects` works as it is. |
| **Booking engine** (rest of this repo) | **Workers** (with static assets) | `npm run build` already produces a Cloudflare build (`.output/`). |
| **Scheduled jobs** (payment checks, emails, WhatsApp renewal) | A tiny **cron Worker** | [`cloudflare/cron-worker/`](cloudflare/cron-worker/). Pages and the engine cannot run cron themselves. |

Why a separate cron Worker: Netlify ran the schedules for us. Cloudflare needs one small Worker that wakes the
engine at the right times. It holds no data and no keys except the shared `CRON_SECRET`.

## 1. Engine (Workers)
1. Cloudflare dashboard → **Workers & Pages → Create → Import a repository** (GitHub) → pick this repo.
2. Build command `npm run build`. Deploy command: `npx wrangler deploy --config .output/server/wrangler.json`
   (the build writes that file; it already switches on `nodejs_compat`, which the engine needs).
   If you prefer the command line: `npm run build && npx nitro deploy --prebuilt`.
3. After the first deploy you get an address like `https://teachersha-booking.YOURNAME.workers.dev`. This is your **engine address**.
4. Settings → **Variables and Secrets**: add everything in `.env.example`. Secrets (keys, tokens, `CRON_SECRET`) as
   *Secret*; the rest as *Text*. Two values change compared with Netlify:
   - `PUBLIC_SITE_URL` = your Pages website address (used in emails and the "continue" link)
   - `ALLOWED_ORIGINS` = the same Pages address (comma-separated if you also use your own domain)
5. Use the engine address wherever the Netlify guide says `YOUR-ENGINE-SITE.netlify.app`:
   BCL webhook `…/api/public/bcl/webhook`, WhatsApp webhook `…/api/public/whatsapp/webhook`,
   Google OAuth redirect (if you used one), and `website/config.js`.

## 2. Cron Worker
```bash
cd cloudflare/cron-worker
# edit wrangler.toml: set ENGINE_URL to your engine address
npx wrangler login
npx wrangler secret put CRON_SECRET    # same value as on the engine
npx wrangler deploy
```
Check: Workers & Pages → teachersha-cron → **Triggers** shows 3 cron schedules; **Logs** shows lines like
`[payments] 200 {"ok":true,...}` every 10 minutes.

## 3. Website (Pages)
1. Workers & Pages → **Create → Pages → Upload assets**, upload the contents of the zip (`index.html`, `booking.html`,
   `config.js`, `tsc-engine.js`, `_redirects`), plus an `images/` folder if you add feedback screenshots.
2. Edit `config.js` first: `window.TSC_ENGINE = "https://YOUR-ENGINE-ADDRESS";`
3. Netlify Forms is **not used any more**. The registration lives in the booking database (visible in `/admin`).
4. Open the Pages address, register with a test booking, and check the booking page opens at `/booking/TSC-XXXXXX`.

## What was checked here, and what was not
- Checked: the engine builds for Cloudflare; it starts in Cloudflare's local runtime (`wrangler dev`); a call to the job
  endpoint without the secret is refused and with it is accepted; CORS answers for the website address you set.
- Not checked: a real deploy to your Cloudflare account, the cron Worker running on Cloudflare's schedule, and the
  real BCL/Google/WhatsApp/Supabase connections. Do the "Test before going live" step in the Netlify guide once everything is set.

The old Netlify files (`netlify.toml`, `netlify/`) are not used on Cloudflare and are safe to leave or delete.

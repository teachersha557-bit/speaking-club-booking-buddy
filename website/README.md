# Website (public site) — Kelas Speaking Hebat

Same design as before (colours, fonts, layout, `/booking/TSC-XXXXXX?s=YYYYMMDD` links, no Netlify Forms (works on Netlify or Cloudflare Pages)).

| File | Purpose |
|---|---|
| `index.html` | Poster content, 3 packages (per-month prices only), booking form with start month, package, referral code and WhatsApp consent |
| `booking.html` | Shows the package, dates, breakdown and the **total** just before the BCL pay button; updates by itself when payment is verified |
| `config.js` | **Edit this:** the address of your booking engine |
| `tsc-engine.js` | Small helper that talks to the engine (no secrets) |
| `_redirects` | Unchanged: `/booking/*` → `booking.html` |

Deploy: see DEPLOY-CLOUDFLARE.md (Cloudflare Pages) or DEPLOY-NETLIFY.md, Step 5. Until `config.js` points to a running engine the form shows a friendly
"booking not available, WhatsApp Teacher" message instead of failing silently.

Not included (unchanged on your side): the hero photo link and `images/feedback-*.jpg`.

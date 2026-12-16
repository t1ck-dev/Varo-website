# Booking page (draft)

`/book` is Varo's own booking page: demo video at the top, how it works,
pricing model, then a day-and-time picker that books a 30-minute Google Meet
straight into Ethan's Google Calendar. No Calendly, no third-party widget.

## Files
- `book/index.html` – the whole page (HTML, CSS and JS in one file, no
  framework, about 38 KB) so it loads fast on mobile data.
- `src/worker.js` – Cloudflare Worker: `GET /api/slots` and `POST /api/book`.
- `wrangler.jsonc` – adds the worker (`main`) in front of the static files.
- `.assetsignore` – keeps the worker code and config from being served.

## How booking works
1. The page asks `/api/slots?date=YYYY-MM-DD`. The worker reads the calendar's
   busy times (Google free/busy) and returns open 30-minute slots,
   Mon–Fri 09:00–17:00 SAST, with 15 minutes kept free after each call and at
   least 12 hours' notice. Change these at the top of `src/worker.js`.
2. The lead fills in name, business, email, WhatsApp number and (optional) what
   takes up their time. `/api/book` checks the slot is still free, then creates
   the event with a Google Meet link and emails the invite to the lead.
   Everything they typed goes into the event description.
3. With no Google secrets set the API runs in demo mode: sample times, nothing
   booked. Safe for a preview deploy.

## Before it goes live (Ethan)
1. **Demo video:** paste the Loom share link into `LOOM_URL` near the bottom of
   `book/index.html`. The video only loads when someone presses play.
2. **Google Calendar access (about 15 minutes):**
   - console.cloud.google.com → new project "Varo booking" → enable
     *Google Calendar API*.
   - OAuth consent screen: External, add yourself as a test user, then set
     publishing status to **In production** (in "Testing" the token stops
     working after 7 days). Google will show an "unverified app" warning to
     you once; that's fine for your own calendar.
   - Credentials → OAuth client ID → Web application, redirect URI
     `https://developers.google.com/oauthplayground`.
   - developers.google.com/oauthplayground → gear icon → "Use your own OAuth
     credentials" → scope `https://www.googleapis.com/auth/calendar` →
     authorize with the Google account whose calendar takes the bookings →
     exchange for tokens → copy the refresh token.
   - `npx wrangler secret put GOOGLE_CLIENT_ID` (then `GOOGLE_CLIENT_SECRET`,
     `GOOGLE_REFRESH_TOKEN`). Never commit these.
   - To book into a calendar other than the main one, set `CALENDAR_ID` in
     `wrangler.jsonc`.
3. **Where it lives:** this repo is the May version of the site, not what
   varotech.org shows today. Either point `book.varotech.org` at this worker
   (Cloudflare → Workers → varo-website → Domains), or copy `book/` and the
   worker into wherever the live site's code is now.
4. **Check the words:** pricing (R5,000 build fee, per-feature, R600/month),
   "within 2 working days", and the FAQ answers are drafts for your OK.
5. Add a link to your privacy policy in the form's small print once you know
   its address.

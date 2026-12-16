// Varo booking API (Cloudflare Worker). Serves /api/slots and /api/book,
// everything else falls through to the static site.
//
// Availability and bookings live in the owner's Google Calendar:
//   GET  /api/slots?date=YYYY-MM-DD -> { slots: [ISO start, ...] }
//   POST /api/book {start,name,business,email,phone,notes} -> creates a 30-min
//        event with a Google Meet link and emails the invite to the lead.
//
// Secrets (set with `wrangler secret put NAME`, never commit them):
//   GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, GOOGLE_REFRESH_TOKEN
// Plain vars (wrangler.jsonc "vars"): CALENDAR_ID (default "primary").
// With no Google secrets set the API runs in DEMO mode: it returns sample
// times and books nothing, so the page can be previewed safely.

const TZ_OFFSET = '+02:00';          // SAST, no daylight saving
const DAY_START = 9, DAY_END = 17;   // bookable hours, SAST
const SLOT_MIN = 30;                 // call length
const BUFFER_MIN = 15;               // gap kept free after each call
const MIN_NOTICE_HOURS = 12;
const MAX_DAYS_AHEAD = 21;

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });

const isDemo = (env) => !(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET && env.GOOGLE_REFRESH_TOKEN);

async function accessToken(env) {
  const r = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: env.GOOGLE_CLIENT_ID,
      client_secret: env.GOOGLE_CLIENT_SECRET,
      refresh_token: env.GOOGLE_REFRESH_TOKEN,
      grant_type: 'refresh_token',
    }),
  });
  if (!r.ok) throw new Error('calendar auth failed');
  return (await r.json()).access_token;
}

function candidateSlots(date) {
  const out = [];
  const step = SLOT_MIN + BUFFER_MIN;
  for (let m = DAY_START * 60; m + SLOT_MIN <= DAY_END * 60; m += step) {
    const hh = String(Math.floor(m / 60)).padStart(2, '0');
    const mm = String(m % 60).padStart(2, '0');
    out.push(new Date(`${date}T${hh}:${mm}:00${TZ_OFFSET}`));
  }
  return out;
}

function dateIsBookable(date) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  const noon = new Date(`${date}T12:00:00${TZ_OFFSET}`);
  if (isNaN(noon)) return false;
  const wd = noon.getUTCDay();
  if (wd === 0 || wd === 6) return false;
  const days = (noon - Date.now()) / 86400000;
  return days > -1 && days <= MAX_DAYS_AHEAD;
}

async function busyBlocks(env, token, from, to) {
  const r = await fetch('https://www.googleapis.com/calendar/v3/freeBusy', {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ timeMin: from.toISOString(), timeMax: to.toISOString(), items: [{ id: env.CALENDAR_ID || 'primary' }] }),
  });
  if (!r.ok) throw new Error('calendar lookup failed');
  const data = await r.json();
  const cal = Object.values(data.calendars)[0];
  return (cal.busy || []).map((b) => [new Date(b.start), new Date(b.end)]);
}

async function freeSlots(env, date) {
  const earliest = Date.now() + MIN_NOTICE_HOURS * 3600000;
  let slots = candidateSlots(date).filter((s) => s.getTime() >= earliest);
  if (!slots.length) return [];
  if (isDemo(env)) return slots.filter((_, i) => i % 3 !== 1).map((s) => s.toISOString());
  const token = await accessToken(env);
  const busy = await busyBlocks(env, token, new Date(`${date}T00:00:00${TZ_OFFSET}`), new Date(`${date}T23:59:59${TZ_OFFSET}`));
  return slots
    .filter((s) => {
      const end = new Date(s.getTime() + (SLOT_MIN + BUFFER_MIN) * 60000);
      return !busy.some(([b0, b1]) => s < b1 && end > b0);
    })
    .map((s) => s.toISOString());
}

const clean = (v, max) => String(v ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max);

async function book(env, body) {
  if (body.website) return json({ ok: true }); // honeypot filled: quietly drop bots
  const lead = {
    name: clean(body.name, 80), business: clean(body.business, 120),
    email: clean(body.email, 160), phone: clean(body.phone, 20), notes: clean(body.notes, 1000),
  };
  if (!lead.name || !lead.business || !lead.phone || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(lead.email))
    return json({ error: 'Please fill in your name, business, a valid email and your WhatsApp number.' }, 400);

  const start = new Date(body.start);
  if (isNaN(start)) return json({ error: 'Pick a time first.' }, 400);
  const date = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Johannesburg' }).format(start);
  if (!dateIsBookable(date)) return json({ error: 'That day cannot be booked.' }, 400);
  const free = await freeSlots(env, date);
  if (!free.includes(start.toISOString())) return json({ error: 'That time was just taken. Please pick another.' }, 409);

  if (isDemo(env)) return json({ ok: true, demo: true });

  const end = new Date(start.getTime() + SLOT_MIN * 60000);
  const token = await accessToken(env);
  const cal = encodeURIComponent(env.CALENDAR_ID || 'primary');
  const r = await fetch(`https://www.googleapis.com/calendar/v3/calendars/${cal}/events?conferenceDataVersion=1&sendUpdates=all`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      summary: `Varo discovery call: ${lead.business}`,
      description: [
        `Name: ${lead.name}`, `Business: ${lead.business}`, `Email: ${lead.email}`, `WhatsApp: ${lead.phone}`,
        '', 'What takes up the most time:', lead.notes || '(not given)', '', 'Booked through varotech.org/book',
      ].join('\n'),
      start: { dateTime: start.toISOString(), timeZone: 'Africa/Johannesburg' },
      end: { dateTime: end.toISOString(), timeZone: 'Africa/Johannesburg' },
      attendees: [{ email: lead.email, displayName: lead.name }],
      conferenceData: { createRequest: { requestId: crypto.randomUUID(), conferenceSolutionKey: { type: 'hangoutsMeet' } } },
      reminders: { useDefault: false, overrides: [{ method: 'email', minutes: 1440 }, { method: 'popup', minutes: 15 }] },
    }),
  });
  if (!r.ok) return json({ error: 'Booking failed. Please WhatsApp us and we will book you in.' }, 502);
  return json({ ok: true });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    try {
      if (url.pathname === '/api/slots' && request.method === 'GET') {
        const date = url.searchParams.get('date') || '';
        if (!dateIsBookable(date)) return json({ slots: [] });
        return json({ slots: await freeSlots(env, date), demo: isDemo(env) });
      }
      if (url.pathname === '/api/book' && request.method === 'POST') {
        if (!(request.headers.get('content-type') || '').includes('application/json')) return json({ error: 'Bad request' }, 415);
        return await book(env, await request.json());
      }
    } catch (e) {
      return json({ error: 'Something went wrong. Please WhatsApp us.' }, 500);
    }
    if (url.pathname.startsWith('/api/')) return json({ error: 'Not found' }, 404);
    return env.ASSETS.fetch(request);
  },
};

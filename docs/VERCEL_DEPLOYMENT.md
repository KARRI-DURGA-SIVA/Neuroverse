# Deploy NeuroVerse to Vercel

NeuroVerse is a full-stack Next.js application. Deploy the frontend and the
`pages/api` backend together as one Vercel project. Keep PostgreSQL on Neon.

## 1. Import the repository

Push the repository to GitHub, import it in Vercel, and select **Next.js**. If
the repository contains both NeuroVerse folders, set the Vercel **Root
Directory** to `Neuroverse-project-2026`. The standard commands are:

- Install: `npm install`
- Build: `npm run build`
- Output: leave empty (Vercel detects Next.js)

## 2. Configure environment variables

Copy the names from `.env.example` into Vercel Project Settings → Environment
Variables. Use **Secret** values for database, JWT, Zoom, Razorpay, Gemini,
Stripe, webhook, and cron credentials. The `NEXT_PUBLIC_FIREBASE_*` values are
browser configuration and can be normal Config values.

At minimum configure:

- `DATABASE_URL`
- `JWT_SECRET`
- `APP_TIMEZONE`
- `ZOOM_ACCOUNT_ID`, `ZOOM_CLIENT_ID`, `ZOOM_CLIENT_SECRET`, `ZOOM_USER_ID`
- `ZOOM_WEBHOOK_SECRET`
- `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_CREDIT_PACK_PRICES_INR`
- all `NEXT_PUBLIC_FIREBASE_*` variables
- `GEMINI_API_KEY` if the AI assistant is enabled
- `CRON_SECRET` if `/api/cron/end-sessions` is scheduled

Never upload `.env.local`. Redeploy after changing any Vercel environment
variable.

## 3. Run the database migration

Run `npm run db:init` once against the production `DATABASE_URL`. For an
existing populated database, review the SQL before applying seed data; the
schema migrations are idempotent, but seed data may not be wanted in
production.

## 4. Configure Firebase Google sign-in

In Firebase Authentication:

1. Enable the Google provider.
2. Add the Vercel production hostname under Authorized domains.
3. Add any custom domain you later connect.
4. Use a separate Firebase project for production when possible; do not keep
   `localhost` authorized on the production Firebase project.

## 5. Configure Zoom lifecycle events

Create an Event Subscription in the activated Zoom app:

- Endpoint: `https://YOUR_DOMAIN/api/webhooks/zoom`
- Events: `meeting.started` and `meeting.ended`
- Put Zoom's Secret Token in Vercel as `ZOOM_WEBHOOK_SECRET`

The endpoint performs Zoom URL validation and raw-body signature validation.
When `meeting.ended` arrives, reserved learner credits are transferred to the
mentor exactly once.

## 6. Optional settlement fallback

The Zoom webhook is the primary completion trigger. The durable fallback route
is `GET /api/cron/end-sessions`. Protect it with `CRON_SECRET`. If your Vercel
plan supports the frequency you need, schedule it every few minutes. Otherwise,
use Vercel Schedules, an external scheduler, or a small always-on worker running
`node lib/sessionWorker.js`.

## 7. Production checks

After deploying, verify:

1. Password and Google login.
2. Razorpay with a small test/live transaction as appropriate.
3. Learner request → mentor acceptance → learner confirmation.
4. Zoom meeting creation and join links for both participants.
5. Zoom `meeting.started` and `meeting.ended` deliveries in Zoom logs.
6. Learner debit and mentor credit occur once after completion.
7. Mobile layouts at 320, 360, 390, 414, and 430 CSS-pixel widths.

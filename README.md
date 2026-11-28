# bluescope-server

Express + MongoDB API for the BlueScope app.

## Endpoints

| Mount | Router |
| --- | --- |
| `/api/users` | `routes/users.js` |
| `/api/transactions` | `routes/transactions.js` |
| `/api/deposits` | `routes/deposits.js` |
| `/api/withdrawals` | `routes/withdrawals.js` |
| `/api/kycs` | `routes/kycs.js` |
| `/api/plans` | `routes/plans.js` |
| `/api/utils` | `routes/utils.js` |

`GET /` returns `API running 🥳`.

## Local development

```bash
npm install
cp .env.example .env   # then fill in the values
npm run dev
```

The server listens on `PORT` (default `5000`).

## Deploying to Vercel

This repo is a single Express app deployed as one serverless function.

- `server.js` exports the Express app (`export default app`) and only calls
  `listen()` when it is not running on Vercel.
- `api/index.js` is the Vercel entrypoint.
- `vercel.json` rewrites every request to `/api`.

Steps:

1. Import the repo at <https://vercel.com/new>.
2. Framework preset: **Other**. Build command: none. Output directory: none.
3. Add the environment variables from `.env.example` under
   **Settings → Environment Variables** for Production, Preview and Development.
4. In MongoDB Atlas, allow Vercel's IPs (or `0.0.0.0/0`) under
   **Network Access**, otherwise requests hang until they time out.
5. Deploy.

### Notes

- `bcryptjs` is used instead of `bcrypt` so the build has no native module to
  compile.
- Mail uses one SMTP connection per message (`pool: false`) because serverless
  instances are frozen between requests and pooled sockets go stale. If 465 is
  unreachable it retries on 587 automatically.
- To stop depending on SMTP altogether, set `RESEND_API_KEY` and `RESEND_FROM`
  (domain verified in Resend). Mail then goes over HTTPS, which is the most
  reliable option on Vercel.
- Long-lived features (websockets, background cron) do not work on serverless
  functions and are not part of this app.

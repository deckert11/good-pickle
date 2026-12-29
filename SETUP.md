# Going live — one-time setup

Takes about 15 minutes. At the end, `npm run dev` gives you a real sign-in page
instead of demo mode.

Do these in order. **Step 4 is the one people skip and then wonder why guest join
is broken.**

---

## 1. Create the project

<https://supabase.com/dashboard> → **New project**.

- Pick any name and a strong database password (save it; you won't need it for
  this setup, but you will eventually).
- Choose the region closest to Utica — **East US (North Virginia)**.
- Wait for it to finish provisioning (~2 min).

## 2. Load the schema

**SQL Editor** → **New query** → paste the entire contents of:

```
supabase/setup-all.sql
```

→ **Run**. You should see `Success. No rows returned`.

That one file is every migration concatenated. It creates the tables, RLS
policies, the plan-tamper protection, and every RPC the app calls.

> If it errors with `type "play_style" already exists`, the schema is already
> loaded — skip ahead. To bring an existing project up to date, run only the
> files in `supabase/migrations/` that are newer than your last setup.

## 3. Get your keys

**Project Settings → API**. Copy these two:

| Field | Goes into |
|---|---|
| **Project URL** | `VITE_SUPABASE_URL` |
| **Project API keys → `anon` `public`** | `VITE_SUPABASE_ANON_KEY` |

Then, in the project root:

```bash
cp .env.example .env
```

...and paste them in. Restart `npm run dev`.

> The `anon` key is **designed to be public** — it ships in the browser bundle and
> is safe to share or commit to a private repo. Access control is enforced by RLS
> and the RPCs, not by hiding it.
>
> The **`service_role`** key on that same page is the opposite: it bypasses all
> security. Never put it in `.env` here, and never paste it into a chat.

## 4. Turn on Anonymous sign-ins ⚠️

**Authentication → Sign In / Providers → Anonymous sign-ins → Enable.**

This is not optional. Guest join, walk-up players, and the "Continue as a guest"
button on the front door all mint anonymous users. With it off, guests get
`Anonymous sign-ins are disabled` and can't play.

## 5. Set redirect URLs

**Authentication → URL Configuration**:

- **Site URL**: `http://localhost:4175`
- **Redirect URLs** — add both, since Vite falls back to 4176 when 4175 is busy:
  - `http://localhost:4175`
  - `http://localhost:4176`

Magic links bounce without this. Add your production origin here too when you
deploy.

## 6. Email sign-in (magic link)

Already on by default — nothing to do.

> Supabase's built-in email sender is rate-limited to a few messages per hour and
> is for testing only. Before real users, set up a custom SMTP provider under
> **Project Settings → Auth → SMTP Settings**.

## 7. Google sign-in

Two halves. Do the Google side first.

### Google Cloud

<https://console.cloud.google.com/apis/credentials>

1. Create a project (or reuse one).
2. **OAuth consent screen** → External → fill in app name + your email → Save.
   While it's in "Testing", add your own Google account under **Test users**, or
   sign-in will refuse you.
3. **Credentials → Create credentials → OAuth client ID** → **Web application**.
4. Under **Authorised redirect URIs**, add exactly this — from your Supabase
   **Project URL**, with `/auth/v1/callback` on the end:

   ```
   https://<your-project-ref>.supabase.co/auth/v1/callback
   ```

   This is the single most common thing to get wrong. It points at Supabase, not
   at localhost.
5. Copy the **Client ID** and **Client secret**.

### Supabase

**Authentication → Sign In / Providers → Google → Enable**, paste the Client ID
and Client secret, **Save**.

---

## Check it worked

```bash
npm run dev
```

- The account chip should **stop saying "Demo mode"**.
- You should land on the **sign-in page**, not the session list.
- Sign in with Google or a magic link → you land on the session list, with your
  photo or initials in the top right.
- Open the account icon → your name, email, rating, and plan.

### If something's off

| Symptom | Cause |
|---|---|
| Still says "Demo mode" | `.env` missing/misnamed, or dev server not restarted |
| `Anonymous sign-ins are disabled` | Step 4 |
| Magic link opens but doesn't sign you in | Step 5 — origin not in Redirect URLs |
| Google: `redirect_uri_mismatch` | Step 7 — URI must be the **Supabase** callback |
| Google: `access_blocked` | Consent screen still in Testing; add yourself as a test user |
| `permission denied for function ...` | Step 2 didn't complete — re-run `setup-all.sql` |
| Sign-in works, app is empty | Expected. It's a fresh database — create a session. |

## Let yourself switch plans

Once you've signed in once, run this in the **SQL Editor** with the email you
sign in with. The Plans page then lets that account switch between Player, Host
and Pro in one tap:

```sql
insert into public.app_admins (profile_id)
select id from auth.users where email = 'you@example.com';
```

## Give someone a plan

Billing isn't wired up. Grant an account Host (`plus`) or Pro (`pro`) from the
**SQL Editor**:

```sql
select public.set_account_plan(
  (select id from auth.users where email = 'you@example.com'),
  'pro'
);
```

Refresh — Court Availability unlocks. The account icon picks up the change live
without a reload.

---

# Going to production

`localhost` only works on your machine. To share the app, deploy it and add the
production origin to Supabase.

**You don't lose localhost.** Supabase's *Redirect URLs* is a list — dev and prod
coexist. Only *Site URL* is singular.

**Your Google redirect URI does not change.** It stays the Supabase callback
(`https://<ref>.supabase.co/auth/v1/callback`) forever, because Google redirects
to Supabase, not to your app. Nothing you set up in Google Cloud is wasted.

## 1. Push to GitHub

```bash
git remote add origin https://github.com/<you>/good-pickle.git
git branch -M main
git push -u origin main
```

Create the repo empty on GitHub first — no README, no .gitignore, or the push
will reject as non-fast-forward.

## 2. Connect Vercel

<https://vercel.com/new> → import the repo. Vercel detects Vite on its own:

| Setting | Value |
|---|---|
| Framework preset | Vite |
| Build command | `npm run build` |
| Output directory | `dist` |

**Before the first deploy, add the environment variables** (Settings →
Environment Variables). Vite inlines `VITE_*` at *build* time, so a deploy
without them produces a bundle permanently stuck in demo mode — adding them
afterwards does nothing until you redeploy.

```
VITE_SUPABASE_URL       = https://<your-ref>.supabase.co
VITE_SUPABASE_ANON_KEY  = eyJhbGci...
```

Set both for Production, Preview, and Development. The anon key is public by
design — it belongs in the client bundle.

## 3. Point Supabase at production

**Authentication → URL Configuration**:

- **Site URL**: `https://<your-app>.vercel.app`
- **Redirect URLs** — keep localhost, add production:
  ```
  http://localhost:4175
  http://localhost:4176
  https://<your-app>.vercel.app
  https://<your-app>.vercel.app/**
  ```

Vercel gives every deploy its own preview URL. If you want magic links working
from preview builds too, add `https://<your-app>-*.vercel.app/**`.

## 4. Publish the Google consent screen ⚠️

While it's in **Testing**, only accounts on your Test users list can sign in —
everyone else gets `access_blocked`. That's fine for you, useless for sharing.

**Google Auth Platform → Audience → Publish app.**

For plain email/profile scopes this is instant and needs no verification review.
You are not requesting sensitive scopes, so Google does not review the app.

## 5. Check it

Open the Vercel URL in a private window:

- You should get the sign-in page, not demo mode.
- Google sign-in should work from a Google account that is *not* a test user
  (that's what proves step 4).
- A magic link should return you to the deployed app, not localhost.

| Symptom | Cause |
|---|---|
| Deployed app says "Demo mode" | Env vars missing at build time — add them, then **redeploy** |
| Magic link lands on localhost | Site URL is still localhost (step 3) |
| `redirect_uri_mismatch` after deploying | Not this. The Google URI never changes — check step 3, not Google |
| Others get `access_blocked` | Step 4 — consent screen still in Testing |

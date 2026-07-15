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

That one file is all four migrations concatenated. It creates the tables, RLS
policies, the plan-tamper protection, and every RPC the app calls.

> If it errors with `type "play_style" already exists`, the schema is already
> loaded — skip ahead.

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

## Give yourself Plus

Billing isn't wired up. Once you've signed in once, grant your own account from
the **SQL Editor**:

```sql
select public.set_account_plan(
  (select id from auth.users where email = 'you@example.com'),
  'pro'
);
```

Refresh — Court Availability unlocks. The account icon picks up the change live
without a reload.

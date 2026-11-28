# Setting up the website

This takes about 20 minutes, once. Everything here is free: GitHub Pages is free, and the
Cloudflare free plan (Workers and D1) covers far more use than a family nursery needs
(100,000 requests a day and 5 GB of data).

There are two pieces:

| Piece | Where it lives | What it does |
|---|---|---|
| The website (`docs/` folder) | GitHub Pages | The screens people see on their phones and computers |
| The API (`worker/` folder) | Cloudflare Worker + D1 database | Stores every record permanently and checks who is allowed to do what |

No passwords, API tokens or other secrets are stored in this repository.

---

## 1. Create a Cloudflare account

Go to <https://dash.cloudflare.com/sign-up> and create a free account (skip any offer to add a domain).

## 2. Create the database

1. In the Cloudflare dashboard, open **Storage & Databases → D1 SQL Database → Create**.
2. Name it exactly `birkemeier-nursery` and click **Create**.
3. Copy the **Database ID** shown on the database page (a long code like `a1b2c3d4-...`).
4. On GitHub, open `worker/wrangler.toml`, click the pencil (edit) icon, replace
   `REPLACE_WITH_YOUR_DATABASE_ID` with the Database ID, and commit the change to `main`.

## 3. Connect the GitHub repository to Cloudflare (deploys the API)

1. In the Cloudflare dashboard, open **Workers & Pages → Create → Import a repository**.
2. Connect your GitHub account if asked, and choose **Newtwerk/BirkemeierNursery**.
3. Fill in the settings:
   - **Project name:** `birkemeier-nursery-api`
   - **Root directory (Path):** `worker` (if you cannot find this setting, leave it as is; the deploy command works from the top folder too)
   - **Build command:** leave empty
   - **Deploy command:** `npm run deploy`
4. Click **Deploy**.

`npm run deploy` first creates or updates the database tables, then publishes the Worker.
From now on, every change merged into `main` redeploys the API automatically.

When it finishes, Cloudflare shows the Worker's address, something like
`https://birkemeiernursery.YOURNAME.workers.dev`. Open
`https://birkemeiernursery.YOURNAME.workers.dev/api/bootstrap` in a browser: you should
see a list of employees and varieties. That means the database is working.

> **If the deploy fails with a permission error about D1:** in the Worker's
> **Settings → Build → API token**, edit the token and add the permission
> *Account → D1 → Edit*, then click **Retry deployment**.

## 3b. Set the administrator password

Administrators (Tyler) must type a password to sign in. The password is **not** in the code,
because the code is public. It is stored as a Cloudflare secret:

1. In the Cloudflare dashboard, open **Workers & Pages → birkemeiernursery → Settings**.
2. Under **Variables and Secrets**, tap **+ Add**.
3. **Type:** choose **Secret** (not Text, or the next deploy removes it).
   **Variable name:** `ADMIN_PASSWORD`
   **Value:** the password.
4. Tap **Deploy** (or **Save**).

To change the password later, edit the same secret. Changing it signs every administrator out
on every phone. Until the secret exists, administrators cannot sign in (other employees are not
affected). After 8 wrong tries in a row, admin sign-in pauses for 15 minutes.

## 4. Tell the website where the API is

On GitHub, edit `docs/js/config.js` and put the Worker address between the quotes:

```js
export const API_URL = 'https://birkemeiernursery.YOURNAME.workers.dev';
```

Commit the change to `main`.

## 5. Turn on GitHub Pages

1. On GitHub, open the repository's **Settings → Pages**.
2. Under **Build and deployment**, choose **Source: Deploy from a branch**,
   **Branch: `main`**, folder **`/docs`**, and click **Save**.
3. After a minute or two the site is live at **<https://newtwerk.github.io/BirkemeierNursery/>**.

The Worker only accepts requests from `https://newtwerk.github.io` (set by `ALLOWED_ORIGINS`
in `worker/wrangler.toml`). If the website ever moves to another address, add that address there,
separated by a comma.

## 6. Put it on everyone's phone

On each iPhone, open the website in Safari, tap the **Share** button, then **Add to Home Screen**.
It then opens like an app. Each person taps their own name the first time; the phone remembers it.

---

## Configuration reference

| Setting | File | Meaning |
|---|---|---|
| `API_URL` | `docs/js/config.js` | Address of the Cloudflare Worker |
| `database_id` | `worker/wrangler.toml` | Which D1 database the Worker uses |
| `ALLOWED_ORIGINS` | `worker/wrangler.toml` | Website addresses allowed to call the Worker |

| `ADMIN_PASSWORD` | Cloudflare dashboard (secret) | Administrator password (see step 3b). Never put it in the code. |

## Working on it from a computer (optional)

With [Node.js](https://nodejs.org) installed:

```sh
cd worker
npm install
npm run db:local      # create a test database on this computer
npm run dev           # API at http://127.0.0.1:8787
npm test              # run all automated tests (uses its own throwaway database)
```

In another window, serve the website: `cd docs && python3 -m http.server 8080`, then open
<http://127.0.0.1:8080>. When `API_URL` is empty the website talks to the local API automatically.

To deploy from your computer instead of through GitHub: `npx wrangler login`, then `npm run deploy`.

## Backups

D1 keeps automatic history ("Time Travel": 7 days on the free plan), so the database can be
restored to any minute in that window: `npx wrangler d1 time-travel restore birkemeier-nursery --timestamp=...`.
For an extra copy, `npx wrangler d1 export birkemeier-nursery --remote --output=backup.sql`.

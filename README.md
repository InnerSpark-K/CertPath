# CertPath

CertPath is a responsive directory of online credentials. Visitors can search, filter by topic and credential cost, and publish a listing without an account.

## Run locally

1. Install Node.js 24 LTS or later.
2. In the project folder, run `npm start`. There are no packages to install.
3. Open [http://127.0.0.1:3000](http://127.0.0.1:3000).

The server creates and seeds `data/certpath.sqlite` on first start. Listings, accounts, saved certifications, earned status, credential links, and active sessions are stored in SQLite. They persist across refreshes and server restarts. Passwords are hashed with Node.js `crypto`; session cookies are HttpOnly and SameSite=Lax. Account passwords must be 12-128 characters.

## Use CertPath

- Search the directory or filter by topic and cost. Anyone can publish a listing without an account.
- Select **Save for later** on a listing. Sign in or create an account when prompted; the selected listing is saved when sign-in finishes.
- Open **My certifications** to remove a saved listing or mark it as earned. Earned status is self-reported.
- Add an optional certificate or digital badge URL to an earned item and use **Open certificate or badge** to visit it in a new tab.
- Use **Sign out** to end the current session. Sign back in to see the same personal dashboard.

## Host for a community

Run a single Node.js service with a writable persistent disk and put it behind your host's HTTPS endpoint. In production, `NODE_ENV=production` enables the Secure cookie attribute; set `CERTPATH_COOKIE_SECURE=1` to enable it in another environment. Set these environment variables through the host:

| Variable | Default | Purpose |
| --- | --- | --- |
| `HOST` | `127.0.0.1` | Set to `0.0.0.0` if your host connects to the service from another interface. |
| `PORT` | `3000` | Port used by the HTTP service. |
| `CERTPATH_DB` | `data/certpath.sqlite` | Set to a path on the persistent disk so redeploys keep listings. |
| `CERTPATH_COOKIE_SECURE` | `0` | Set to `1` when HTTPS is provided but `NODE_ENV` is not `production`. |

New listings publish immediately. The app validates link syntax and required fields. Submitters supply official links and classify the cost of earning the credential. The initial catalog links to provider pages. For a public instance, configure request rate limits at the HTTPS endpoint and plan how you will remove spam.

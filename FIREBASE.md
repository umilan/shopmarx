# Accounts: sign in with Google (Firebase)

With a Firebase project set up, the settings menu gets an **Account** row: **Sign in with
Google**, and the items sync between every device signed in to the same Google account (the
extension on any computer, the web app on a phone). Each person's items are kept in their
own place in the database (`users/<uid>`), and the database rules let an account read and
write only its own. Nobody needs a Dropbox app or an App key.

This is set up **once, by you** (the owner of ShopMarx). The values go into
`extension/src/firebase-config.js`; none of them are secrets. Until they are filled in, the
Account row stays hidden and ShopMarx works as before.

Free: the Spark plan (no card) covers it: Google sign-in has no limit, and the Realtime
Database gives 1 GB stored and 10 GB downloaded a month.

## 1. Create the project

1. Open the [Firebase console](https://console.firebase.google.com/) → **Create a project**,
   e.g. `shopmarx`. Google Analytics is not needed.
2. **Project settings** (⚙ next to Project Overview) → **General** → **Your apps** → the
   **Web** icon `</>` → nickname `ShopMarx` → **Register app** (no Hosting). Copy `apiKey`
   from the snippet it shows → `apiKey` in `firebase-config.js`.

## 2. Turn on Google sign-in

1. **Build → Authentication → Get started → Sign-in method → Google → Enable**, choose a
   support email, **Save**.
2. Open the Google provider again → **Web SDK configuration** → copy **Web client ID**
   (`…apps.googleusercontent.com`) → `googleClientId` in `firebase-config.js`.
3. **Authentication → Settings → Authorized domains**: add `umilan.github.io` (the web app).

## 3. Allow the sign-in to come back to ShopMarx

Open [Google Cloud console → APIs & Services → Credentials](https://console.cloud.google.com/apis/credentials)
(pick the same project at the top) → **OAuth 2.0 Client IDs** → **Web client (auto created
by Google Service)** → **Authorized redirect URIs** → **Add URI**, one for each:

- the extension: `https://<extension-id>.chromiumapp.org/`, the ID is on the ShopMarx card
  in `chrome://extensions` (each unpacked copy has its own ID; a Chrome Web Store release has
  one ID for everybody)
- the web app: `https://umilan.github.io/shopmarx/extension/src/dashboard.html`

**Save**. It can take a few minutes to work.

While the app is in testing, **OAuth consent screen** (Google Auth Platform → Audience) may
ask you to add test users; **Publish app** lets anyone sign in. With only the `openid email
profile` scopes, Google does not need to review the app.

## 4. Create the database

1. **Build → Realtime Database → Create Database**, a location near you (e.g. Belgium,
   `europe-west1`), **Start in locked mode**.
2. Copy the address at the top of the **Data** tab
   (`https://…firebasedatabase.app` or `https://….firebaseio.com`) → `databaseURL` in
   `firebase-config.js`.
3. **Rules** tab → replace everything with the contents of
   [`database.rules.json`](database.rules.json) → **Publish**.

## 5. Ship it

Commit `firebase-config.js`, reload the extension (and the web app). Settings → **Account ·
Sign in with Google**.

## How it works

`extension/src/cloud.js`, with no Firebase SDK (an extension may not load code from the web):

- Google sign-in gives an ID token (in the extension through `chrome.identity`, in the web
  app by going to Google and back); Firebase Auth turns it into the account's `uid` and a
  refresh token kept on the device.
- Each sync reads `users/<uid>/collection`, merges it with the device's items record by
  record (the same merge as Dropbox sync), and writes it back only if another device did not
  write in between (ETag); otherwise it reads again.
- Accounts are told apart by `uid`, never by email.
- Dropbox sync still works alongside; both merge into the same items.
- Not in the account yet: the picture copies and the iPhone shortcut's inbox (both still
  use Dropbox).

Signing in on a device that already has items adds them to the account. Signing out keeps
the items on the device.

# Google Drive sync (sign in with Google)

The settings menu has a **Google Drive sync** row: **Sign in with Google**, and the items and
the picture copies are kept in that person's **own Google Drive**, in ShopMarx's hidden app
folder, shared by every device signed in to the same Google account (the extension on any
computer, the web app on a phone). ShopMarx has no server and stores nothing itself; it can
see only its own hidden folder, never the person's other Drive files.

This is set up **once, by you** (the owner of ShopMarx), in the Google Cloud project
`shopmarx`. The client ID goes into `extension/src/google-config.js`; it is not a secret.
Until it is filled in, the row stays hidden.

## 1. Turn on the Google Drive API

[Google Cloud console](https://console.cloud.google.com/) → project **shopmarx** (top bar;
under **All** in the project list) → **APIs & Services → Library** → search **Google Drive
API** → **Enable**.

## 2. Add the Drive permission to the consent screen

**Google Auth Platform → Data Access → Add or remove scopes** → find
`.../auth/drive.appdata` ("See, create, and delete its own configuration data in your Google
Drive"), tick it (also `openid`, `.../auth/userinfo.email`, `.../auth/userinfo.profile`
if they are not there) → **Update** → **Save**.

Google may ask to verify the app for it (**Verification Center**); `drive.appdata` is one
of Google's recommended, non-sensitive Drive scopes, so it needs no security assessment.

## 3. The client and where sign-in comes back

**Google Auth Platform → Clients → Web client (auto created by Google Service)**: its
**Client ID** goes into `google-config.js`. Under **Authorized redirect URIs**, one for
each:

- the Chrome Web Store copy (Item ID `fodkiiffjogkldnkffpcbhmigdhgjejm`): `https://fodkiiffjogkldnkffpcbhmigdhgjejm.chromiumapp.org/`
- each extension ID: `https://<extension-id>.chromiumapp.org/` (the ID is on the ShopMarx
  card in `chrome://extensions`; the Chrome Web Store copy has its own ID, shown in the
  developer dashboard)
- the web app: `https://umilan.github.io/shopmarx/extension/src/dashboard.html`

**Save**; it can take a few minutes to work.

**Audience** must say **In production** so anyone can sign in.

## How it works

`extension/src/cloud.js`, plain REST calls (an extension may not load code from the web):

- Google sign-in for a browser app gives an access token for an hour. The extension renews
  it without asking while the person stays signed in to Google in that browser; the web app
  shows **click to continue syncing** once the hour is over.
- Each sync reads `shopmarks.json` from the app folder, merges it with the device's items
  record by record (the same merge as Dropbox sync), and writes it back if it changed.
- Picture copies go in the same folder as `thumb-<hash>.webp` (thumbs.js), as they do in
  Dropbox.
- Accounts are told apart by Google's account id (`sub`), never by email.
- Dropbox sync still works alongside; both merge into the same items.

A person removes everything in **Google Drive → Settings → Manage apps → ShopMarx → Options →
Delete hidden app data**. Signing out keeps the items on the device and in Drive.

The iPhone shortcut still goes through Dropbox.

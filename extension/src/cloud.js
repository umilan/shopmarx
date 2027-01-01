// ShopMarx accounts: sign in with Google, and the collection is kept in the account (Firebase
// Realtime Database, users/<uid>), shared by every device signed in to it: the extension on
// a computer and the web app (PWA) on a phone. A sync works as Dropbox's does (sync.js):
// read the account's copy, merge it with this device's record by record (store.js,
// mergeData), save the result here and, if it differs, write it back. The database refuses
// the write when another device wrote in between (ETag); then the sync starts over.
//
// No Firebase SDK: an extension may not load code from the web, and the few REST calls
// needed are smaller than the SDK. Sign-in:
// 1. Google sign-in (OAuth, an ID token; no secret): in the extension through
//    chrome.identity, in the web app by sending the page to Google and back;
// 2. Firebase Auth takes the Google ID token and gives the account's uid, an ID token for
//    the database (an hour) and a refresh token (kept on this device) for new ones.
//
// The database rules (database.rules.json) let each account read and write only its own
// users/<uid>.

import { FIREBASE } from './firebase-config.js';
import { applySyncData, mergeData, sameData, syncData } from './store.js';

const KEY = 'cloud';
// The same lock as Dropbox's sync: the two never apply merged data at the same time.
const LOCK = 'shopmarks-sync';
const SYNC_DELAY = 2000;
const PENDING = 'shopmarks-google-signin';
const WEB = Boolean(globalThis.shopMarksWeb);

let idToken = null;
let idTokenExpires = 0;

// False until firebase-config.js is filled in: then the Account row stays hidden.
export function cloudConfigured() {
  return Boolean(FIREBASE.apiKey && FIREBASE.databaseURL && FIREBASE.googleClientId);
}

// state is 'off' (signed out) or 'on'; name and email say who is signed in (shown only,
// never used to tell accounts apart: that is the uid); failed as in sync.js.
export async function cloudStatus() {
  const { [KEY]: account } = await chrome.storage.local.get(KEY);
  if (!account) return { state: 'off' };
  return {
    state: 'on',
    name: account.name,
    email: account.email,
    lastSync: account.lastSync,
    failed: (account.failedAt ?? 0) > (account.lastSync ?? 0),
  };
}

// Where Google sends the user back after sign-in; it must be an authorized redirect URI of
// the Google client (FIREBASE.md).
export function cloudRedirectUri() {
  return WEB ? `${location.origin}${location.pathname}` : chrome.identity.getRedirectURL();
}

function googleUrl(nonce, state) {
  const params = new URLSearchParams({
    client_id: FIREBASE.googleClientId,
    response_type: 'id_token',
    redirect_uri: cloudRedirectUri(),
    scope: 'openid email profile',
    nonce,
    state,
    prompt: 'select_account',
  });
  return `https://accounts.google.com/o/oauth2/v2/auth?${params}`;
}

// Extension: resolves once signed in. Web app: leaves for Google; the page comes back with
// the ID token that finishCloudRedirect() turns into the account.
export async function signInWithGoogle() {
  if (!cloudConfigured()) throw new Error('No Firebase project set up');
  const nonce = randomString();
  const state = randomString();
  if (WEB) {
    sessionStorage.setItem(PENDING, JSON.stringify({ nonce, state }));
    location.assign(googleUrl(nonce, state));
    return new Promise(() => {}); // The page is leaving.
  }
  const returned = await chrome.identity.launchWebAuthFlow({ url: googleUrl(nonce, state), interactive: true });
  await finishSignIn(new URLSearchParams(new URL(returned).hash.slice(1)), { nonce, state });
}

// Web app: call on load. True when the page just came back from Google and is signed in.
export async function finishCloudRedirect() {
  if (!WEB || !location.hash.includes('id_token=')) return false;
  const answer = new URLSearchParams(location.hash.slice(1));
  history.replaceState(null, '', location.pathname + location.search);
  const pending = JSON.parse(sessionStorage.getItem(PENDING) ?? 'null');
  sessionStorage.removeItem(PENDING);
  if (!pending) return false;
  await finishSignIn(answer, pending);
  return true;
}

async function finishSignIn(answer, { nonce, state }) {
  const googleToken = answer.get('id_token');
  if (!googleToken) throw new Error(answer.get('error') ?? 'Google sign-in was cancelled');
  // The answer must be to this sign-in, not one replayed from elsewhere.
  if (answer.get('state') !== state || jwtClaims(googleToken).nonce !== nonce) throw new Error('Google sign-in did not match');
  const response = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:signInWithIdp?key=${FIREBASE.apiKey}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      postBody: new URLSearchParams({ id_token: googleToken, providerId: 'google.com' }).toString(),
      // As the Firebase SDK sends it for a credential obtained elsewhere.
      requestUri: 'http://localhost',
      returnSecureToken: true,
    }),
  });
  if (!response.ok) throw new Error(`Firebase sign-in: ${response.status} ${await response.text()}`);
  const user = await response.json();
  rememberToken(user.idToken, user.expiresIn);
  await chrome.storage.local.set({
    [KEY]: { uid: user.localId, refreshToken: user.refreshToken, name: user.displayName || user.email || 'Google account', email: user.email ?? '' },
  });
}

// Stops syncing on this device. Everything stays here and in the account.
export async function signOutCloud() {
  idToken = null;
  idTokenExpires = 0;
  await chrome.storage.local.remove(KEY);
}

// Merges this device with the account. Returns false when signed out (or not set up).
export function syncCloud() {
  return navigator.locks.request(LOCK, async () => {
    if (!cloudConfigured()) return false;
    const { [KEY]: account } = await chrome.storage.local.get(KEY);
    if (!account) return false;
    try {
      for (let attempt = 0; attempt < 3; attempt += 1) {
        const remote = await download(account.uid);
        const merged = mergeData(await syncData(), remote.data ?? {});
        await applySyncData(merged);
        if (remote.data && sameData(remote.data, merged)) break;
        if (await upload(account.uid, merged, remote.etag)) break;
        // Another device wrote since we read: read again and merge its change too.
      }
    } catch (error) {
      await markAccount({ failedAt: Date.now() });
      throw error;
    }
    await markAccount({ lastSync: Date.now() });
    return true;
  });
}

// Syncs a moment after the collection changes (a burst of changes becomes one sync), as
// startDropboxSync does.
export function startCloudSync(afterSync = () => {}) {
  let timer;
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local' || !['products', 'lists', 'deleted'].some((key) => key in changes)) return;
    clearTimeout(timer);
    timer = setTimeout(() => syncCloud().then((synced) => synced && afterSync()).catch(() => {}), SYNC_DELAY);
  });
}

async function markAccount(change) {
  const { [KEY]: account } = await chrome.storage.local.get(KEY);
  if (account) await chrome.storage.local.set({ [KEY]: { ...account, ...change } });
}

// The collection is kept as one JSON text (users/<uid>/collection): the database's own keys
// may not hold some characters, and arrays would come back as objects.
function userUrl(uid, token) {
  return `${FIREBASE.databaseURL.replace(/\/$/, '')}/users/${encodeURIComponent(uid)}/collection.json?auth=${encodeURIComponent(token)}`;
}

async function download(uid) {
  const response = await fetch(userUrl(uid, await currentToken()), { headers: { 'X-Firebase-ETag': 'true' } });
  if (!response.ok) throw new Error(`Account download: ${response.status}`);
  const etag = response.headers.get('ETag');
  const text = await response.json();
  if (typeof text !== 'string') return { data: null, etag }; // Nothing there yet.
  try {
    return { data: JSON.parse(text), etag };
  } catch {
    return { data: {}, etag }; // Not readable: it gets replaced by the merged copy.
  }
}

// False when the account's copy changed since `etag` was read.
async function upload(uid, data, etag) {
  const response = await fetch(userUrl(uid, await currentToken()), {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', ...(etag ? { 'if-match': etag } : {}) },
    body: JSON.stringify(JSON.stringify({ app: 'shopmarks', version: 2, ...data })),
  });
  if (response.status === 412) return false;
  if (!response.ok) throw new Error(`Account upload: ${response.status}`);
  return true;
}

async function currentToken() {
  if (idToken && Date.now() < idTokenExpires) return idToken;
  const { [KEY]: account } = await chrome.storage.local.get(KEY);
  if (!account) throw new Error('Not signed in');
  const response = await fetch(`https://securetoken.googleapis.com/v1/token?key=${FIREBASE.apiKey}`, {
    method: 'POST',
    body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: account.refreshToken }),
  });
  if (!response.ok) throw new Error(`Account sign-in: ${response.status}`);
  const token = await response.json();
  rememberToken(token.id_token, token.expires_in);
  if (token.refresh_token !== account.refreshToken) await markAccount({ refreshToken: token.refresh_token });
  return idToken;
}

function rememberToken(token, expiresIn) {
  idToken = token;
  idTokenExpires = Date.now() + (Number(expiresIn) - 60) * 1000;
}

function jwtClaims(token) {
  try {
    const part = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    return JSON.parse(decodeURIComponent(escape(atob(part))));
  } catch {
    return {};
  }
}

function randomString() {
  return btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(24)))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

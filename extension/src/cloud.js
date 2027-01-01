// ShopMarx accounts: sign in with Google, and the collection and the picture copies are kept
// in that person's own Google Drive, in ShopMarx's hidden app folder (appDataFolder). It is
// the same layout as Dropbox sync (sync.js): one shopmarks.json, and thumb-<name>.webp
// copies (thumbs.js). Nothing is stored anywhere else; ShopMarx sees only its own folder,
// never the person's other files.
//
// A sync works as Dropbox's does: read the file, merge it with this device's copy record by
// record (store.js, mergeData), save the result here and, if it differs, write it back. Drive
// has no conditional write, so the file's version is checked just before writing; a change
// slipping in between is not lost either, because the device that made it still has it and
// merges it in again on its next sync.
//
// Sign-in is Google OAuth for a browser app (an access token for an hour, no secret, no
// server): in the extension through chrome.identity, renewed there without asking while
// the person stays signed in to Google; in the web app by sending the page to Google and
// back, which needs a click again once the hour is over.

import { GOOGLE } from './google-config.js';
import { applySyncData, mergeData, sameData, syncData } from './store.js';

const KEY = 'cloud';
// The same lock as Dropbox's sync: the two never apply merged data at the same time.
const LOCK = 'shopmarks-sync';
const SYNC_DELAY = 2000;
const PENDING = 'shopmarks-google-signin';
const FILE = 'shopmarks.json';
const SCOPE = 'openid email profile https://www.googleapis.com/auth/drive.appdata';
const DRIVE = 'https://www.googleapis.com/drive/v3/files';
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3/files';
const WEB = Boolean(globalThis.shopMarksWeb);

// False while google-config.js has no client: then the Account row stays hidden.
export function cloudConfigured() {
  return Boolean(GOOGLE.clientId);
}

// state is 'off' (signed out), 'expired' (web app: Google's hour is over, a click renews
// it) or 'on'; name and email are shown only, never used to tell accounts apart (that is
// Google's account id, `sub`); failed as in sync.js.
export async function cloudStatus() {
  const account = await getAccount();
  if (!account) return { state: 'off' };
  const expired = WEB && Date.now() >= (account.tokenExpires ?? 0);
  return {
    state: expired ? 'expired' : 'on',
    name: account.name,
    email: account.email,
    lastSync: account.lastSync,
    failed: (account.failedAt ?? 0) > (account.lastSync ?? 0),
  };
}

async function getAccount() {
  const { [KEY]: account } = await chrome.storage.local.get(KEY);
  // An account from the Firebase version (no Google id) signs in again.
  return account?.sub ? account : null;
}

// Where Google sends the person back; it must be an authorized redirect URI of the client.
export function cloudRedirectUri() {
  return WEB ? `${location.origin}${location.pathname}` : chrome.identity.getRedirectURL();
}

function googleUrl(state, { silent = false, hint } = {}) {
  const params = new URLSearchParams({
    client_id: GOOGLE.clientId,
    response_type: 'token',
    redirect_uri: cloudRedirectUri(),
    scope: SCOPE,
    include_granted_scopes: 'true',
    state,
    prompt: silent ? 'none' : 'select_account',
  });
  if (hint) params.set('login_hint', hint);
  return `https://accounts.google.com/o/oauth2/v2/auth?${params}`;
}

// Extension: resolves once signed in. Web app: leaves for Google; the page comes back with a
// token that finishCloudRedirect() turns into the account. After the web app's hour is over,
// the same call renews it (no account choice when Google can tell who it is).
export async function signInWithGoogle() {
  if (!cloudConfigured()) throw new Error('No Google client set up');
  const state = randomString();
  const account = await getAccount();
  const options = account ? { hint: account.email } : {};
  if (WEB) {
    sessionStorage.setItem(PENDING, state);
    location.assign(googleUrl(state, options));
    return new Promise(() => {}); // The page is leaving.
  }
  const returned = await chrome.identity.launchWebAuthFlow({ url: googleUrl(state, options), interactive: true });
  await finishSignIn(new URLSearchParams(new URL(returned).hash.slice(1)), state);
}

// Web app: call on load. True when the page just came back from Google and is signed in.
export async function finishCloudRedirect() {
  if (!WEB || !/[#&](access_token|error)=/.test(location.hash)) return false;
  const answer = new URLSearchParams(location.hash.slice(1));
  history.replaceState(null, '', location.pathname + location.search);
  const state = sessionStorage.getItem(PENDING);
  sessionStorage.removeItem(PENDING);
  if (!state) return false;
  await finishSignIn(answer, state);
  return true;
}

async function finishSignIn(answer, state) {
  // The answer must be to this sign-in, not one replayed from elsewhere.
  if (answer.get('state') !== state) throw new Error('Google sign-in did not match');
  const token = answer.get('access_token');
  if (!token) throw new Error(answer.get('error') ?? 'Google sign-in was cancelled');
  if (!answer.get('scope')?.includes('drive.appdata')) throw new Error('ShopMarx needs its Google Drive folder to sync');
  const response = await fetch('https://openidconnect.googleapis.com/v1/userinfo', { headers: { Authorization: `Bearer ${token}` } });
  if (!response.ok) throw new Error(`Google account: ${response.status}`);
  const user = await response.json();
  const before = await getAccount();
  await chrome.storage.local.set({
    [KEY]: {
      ...(before?.sub === user.sub ? before : {}),
      sub: user.sub,
      name: user.name || user.email || 'Google account',
      email: user.email ?? '',
      token,
      tokenExpires: Date.now() + (Number(answer.get('expires_in') ?? 3600) - 60) * 1000,
    },
  });
}

// Stops syncing on this device. Everything stays here and in the person's Drive.
export async function signOutCloud() {
  await chrome.storage.local.remove(KEY);
}

// Merges this device with the Drive file. Returns false when signed out (or the web app's
// sign-in has run out: the Account row then asks for a click).
export function syncCloud() {
  return navigator.locks.request(LOCK, async () => {
    if (!cloudConfigured() || (await cloudStatus()).state !== 'on') return false;
    try {
      for (let attempt = 0; attempt < 3; attempt += 1) {
        const remote = await download();
        const merged = mergeData(await syncData(), remote.data ?? {});
        await applySyncData(merged);
        if (remote.data && !remote.extra.length && sameData(remote.data, merged)) break;
        if (await upload(merged, remote)) break;
        // Another device wrote since we read: read again and merge its change too.
      }
    } catch (error) {
      if (error instanceof SignInNeeded) return false;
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
  const account = await getAccount();
  if (account) await chrome.storage.local.set({ [KEY]: { ...account, ...change } });
}

// The file (two devices starting at the same moment can each make one: they are merged into
// the oldest, and the others deleted after the next write).
async function download() {
  const files = await listFiles(`name = '${FILE}'`, 'createdTime');
  if (!files.length) return { data: null, extra: [] };
  let data = {};
  for (const file of files) {
    const response = await drive(`${DRIVE}/${file.id}?alt=media`);
    if (!response.ok) throw new Error(`Drive download: ${response.status}`);
    try {
      data = mergeData(data, JSON.parse(await response.text()));
    } catch {
      // Not readable: it gets replaced by the merged copy.
    }
  }
  return { data, id: files[0].id, version: files[0].version, extra: files.slice(1).map((file) => file.id) };
}

// False when the file changed since it was read.
async function upload(data, remote) {
  const body = JSON.stringify({ app: 'shopmarks', version: 2, ...data }, null, 2);
  if (remote.id) {
    const now = await drive(`${DRIVE}/${remote.id}?fields=version`);
    if (!now.ok) throw new Error(`Drive check: ${now.status}`);
    if ((await now.json()).version !== remote.version) return false;
    const response = await drive(`${UPLOAD}/${remote.id}?uploadType=media`, { method: 'PATCH', body, type: 'application/json' });
    if (!response.ok) throw new Error(`Drive upload: ${response.status}`);
  } else {
    await createFile(FILE, new Blob([body], { type: 'application/json' }));
  }
  for (const id of remote.extra) await drive(`${DRIVE}/${id}`, { method: 'DELETE' });
  return true;
}

// Picture copies (thumbs.js): the same calls as Dropbox's folder.
export const driveThumbs = {
  async on() {
    return cloudConfigured() && (await cloudStatus()).state === 'on';
  },
  // name → Drive file id, for every copy.
  async list() {
    const files = await listFiles("name contains 'thumb-'");
    return new Map(files.filter((file) => file.name.startsWith('thumb-')).map((file) => [file.name.slice(6), file.id]));
  },
  async download(name, ids) {
    const response = await drive(`${DRIVE}/${ids.get(name)}?alt=media`);
    if (response.status === 404) return null; // Deleted in between.
    if (!response.ok) throw new Error(`Drive download: ${response.status}`);
    return new Blob([await response.arrayBuffer()], { type: 'image/webp' });
  },
  async upload(name, blob) {
    await createFile(`thumb-${name}`, blob);
  },
  async remove(names, ids) {
    for (const name of names) {
      const response = await drive(`${DRIVE}/${ids.get(name)}`, { method: 'DELETE' });
      if (!response.ok && response.status !== 404) throw new Error(`Drive delete: ${response.status}`);
    }
  },
};

async function listFiles(query, orderBy) {
  const files = [];
  let pageToken = '';
  do {
    const params = new URLSearchParams({
      spaces: 'appDataFolder',
      q: `${query} and trashed = false`,
      fields: 'nextPageToken, files(id, name, version)',
      pageSize: '1000',
    });
    if (orderBy) params.set('orderBy', orderBy);
    if (pageToken) params.set('pageToken', pageToken);
    const response = await drive(`${DRIVE}?${params}`);
    if (!response.ok) throw new Error(`Drive list: ${response.status}`);
    const page = await response.json();
    files.push(...page.files);
    pageToken = page.nextPageToken ?? '';
  } while (pageToken);
  return files;
}

async function createFile(name, blob) {
  const boundary = `shopmarx-${randomString()}`;
  const metadata = JSON.stringify({ name, parents: ['appDataFolder'] });
  const body = new Blob([
    `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${metadata}\r\n`,
    `--${boundary}\r\nContent-Type: ${blob.type || 'application/octet-stream'}\r\n\r\n`,
    blob,
    `\r\n--${boundary}--`,
  ]);
  const response = await drive(`${UPLOAD}?uploadType=multipart&fields=id`, { method: 'POST', body, type: `multipart/related; boundary=${boundary}` });
  if (!response.ok) throw new Error(`Drive upload: ${response.status}`);
}

// A Drive request with the current token; renewed once (extension) when Google refuses it.
async function drive(url, { method = 'GET', body, type } = {}) {
  const send = async (token) => fetch(url, { method, body, headers: { Authorization: `Bearer ${token}`, ...(type ? { 'Content-Type': type } : {}) } });
  let response = await send(await currentToken());
  if (response.status === 401) response = await send(await currentToken(true));
  return response;
}

class SignInNeeded extends Error {}

// The hour-long token; the extension renews it without asking while the person is signed in
// to Google in this browser, the web app needs a click (cloudStatus says 'expired').
async function currentToken(renew = false) {
  const account = await getAccount();
  if (!account) throw new SignInNeeded('Not signed in');
  if (!renew && account.token && Date.now() < account.tokenExpires) return account.token;
  if (WEB) {
    await markAccount({ tokenExpires: 0 });
    throw new SignInNeeded('Google sign-in ran out');
  }
  const state = randomString();
  let returned;
  try {
    returned = await chrome.identity.launchWebAuthFlow({ url: googleUrl(state, { silent: true, hint: account.email }), interactive: false });
  } catch {
    throw new Error('Google sign-in needs renewing: sign in again');
  }
  const answer = new URLSearchParams(new URL(returned).hash.slice(1));
  if (answer.get('state') !== state || !answer.get('access_token')) throw new Error('Google sign-in needs renewing: sign in again');
  const token = answer.get('access_token');
  await markAccount({ token, tokenExpires: Date.now() + (Number(answer.get('expires_in') ?? 3600) - 60) * 1000 });
  return token;
}

function randomString() {
  return btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(24)))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

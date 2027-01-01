// The Firebase project ShopMarx accounts live in (FIREBASE.md has the setup). None of these
// are secrets: they name the project and the Google sign-in client, and the database rules
// decide who may read what. While apiKey is empty, the Account row is hidden and ShopMarx
// works as before (this device, Dropbox sync).
export const FIREBASE = {
  // Project settings → General → Web API key.
  apiKey: 'AIzaSyAiFjvsRGgzcCVybnz7llxM_50yb_SX8po',
  // Realtime Database → Data: the address at the top, e.g.
  // https://shopmarx-12345-default-rtdb.europe-west1.firebasedatabase.app
  databaseURL: 'https://shopmarx-4ebb0-default-rtdb.europe-west1.firebasedatabase.app',
  // Authentication → Sign-in method → Google → Web SDK configuration → Web client ID.
  googleClientId: '1028141894047-lkvg0a601prh1ipci7fli2i5jqfsir08.apps.googleusercontent.com',
};

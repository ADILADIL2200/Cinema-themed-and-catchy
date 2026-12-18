import { initializeApp, getApps, getApp } from 'firebase/app';
import { getAuth, GoogleAuthProvider, signInWithPopup, signOut } from 'firebase/auth';
import firebaseConfig from '../../firebase-applet-config.json';

const app = getApps().length ? getApp() : initializeApp(firebaseConfig);
export const auth = getAuth(app);
export const googleAuthProvider = new GoogleAuthProvider();

// Session Bearer token (email+password or demo) lives strictly in JS memory (never localStorage).
let activeSessionToken: string | null = null;

export function setSessionToken(token: string | null): void {
  activeSessionToken = token;
}

export function getSessionToken(): string | null {
  return activeSessionToken;
}

export const setDemoToken = setSessionToken;
export const getDemoToken = getSessionToken;

export const signInWithGoogle = async () => {
  activeSessionToken = null;
  return signInWithPopup(auth, googleAuthProvider);
};

export const logOutAll = async () => {
  activeSessionToken = null;
  if (auth.currentUser) {
    await signOut(auth);
  }
};

export async function authFetch(input: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);

  if (activeSessionToken) {
    headers.set('Authorization', `Bearer ${activeSessionToken}`);
  } else {
    await auth.authStateReady();
    const user = auth.currentUser;
    if (user) {
      const token = await user.getIdToken();
      headers.set('Authorization', `Bearer ${token}`);
    }
  }

  if (typeof init.body === 'string' && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  return fetch(input, { ...init, headers });
}

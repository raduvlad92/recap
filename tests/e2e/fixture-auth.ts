import type { ReactNode } from 'react';
import type { RecapAuth } from '../../src/lib/auth';

const admin = window.location.pathname.startsWith('/admin/');
const reader = new URLSearchParams(window.location.search).has('fixtureReader');
const userId = admin ? 'fixture-admin' : reader ? 'fixture-reader' : null;
const auth: RecapAuth = {
  userId,
  ownerId: reader ? 'fixture-reader' : null,
  identityKey: userId ?? 'guest',
  identityStatus: 'ready',
  identityError: null,
  isLoaded: true,
  isConfigured: Boolean(userId),
  isSignedIn: Boolean(userId),
  displayName: admin ? 'Fixture admin' : 'Your workspace',
  getToken: async () => userId ? 'fixture-only' : null,
  retryIdentity: () => {},
  signIn: () => {},
  signOut: async () => {},
};

export const useRecapAuth = () => auth;
export const RecapAuthProvider = ({ children }: { children: ReactNode }) => children;

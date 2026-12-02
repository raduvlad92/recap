import type { ReactNode } from 'react';
import type { RecapAuth } from '../../src/lib/auth';

const admin = window.location.pathname.startsWith('/admin/');
const auth: RecapAuth = {
  userId: admin ? 'fixture-admin' : null,
  ownerId: null,
  identityKey: admin ? 'fixture-admin' : 'guest',
  identityStatus: 'ready',
  identityError: null,
  isLoaded: true,
  isConfigured: admin,
  isSignedIn: admin,
  displayName: admin ? 'Fixture admin' : 'Your workspace',
  getToken: async () => admin ? 'fixture-only' : null,
  retryIdentity: () => {},
  signIn: () => {},
  signOut: async () => {},
};

export const useRecapAuth = () => auth;
export const RecapAuthProvider = ({ children }: { children: ReactNode }) => children;

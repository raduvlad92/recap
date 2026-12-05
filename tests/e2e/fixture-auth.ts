import type { ReactNode } from 'react';
import type { RecapAuth } from '../../src/lib/auth';

const admin = window.location.pathname.startsWith('/admin/');
const reader = !admin && sessionStorage.getItem('therecap.fixture.reader') === 'on';
const auth: RecapAuth = {
  userId: admin ? 'fixture-admin' : reader ? 'fixture-reader' : null,
  ownerId: reader ? 'fixture-reader' : null,
  identityKey: admin ? 'fixture-admin' : reader ? 'fixture-reader' : 'guest',
  identityStatus: 'ready',
  identityError: null,
  isLoaded: true,
  isConfigured: admin || reader,
  isSignedIn: admin || reader,
  displayName: admin ? 'Fixture admin' : 'Your workspace',
  getToken: async () => admin || reader ? 'fixture-only' : null,
  retryIdentity: () => {},
  signIn: () => {},
  signOut: async () => {},
};

export const useRecapAuth = () => auth;
export const RecapAuthProvider = ({ children }: { children: ReactNode }) => children;

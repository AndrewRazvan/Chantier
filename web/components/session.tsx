'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useSyncExternalStore, type ReactNode } from 'react';
import { getSession, subscribeSession, type Role, type Session } from '@/lib/api';

let cachedRaw: string | null = null;
let cached: Session | null = null;

function snapshot(): Session | null {
  const session = getSession();
  const raw = JSON.stringify(session);
  if (raw !== cachedRaw) {
    cachedRaw = raw;
    cached = session;
  }
  return cached;
}

/** `undefined` during server rendering, before the browser session can be read. */
export function useSession(): Session | null | undefined {
  return useSyncExternalStore(subscribeSession, snapshot, () => undefined);
}

export const homeFor = (role: Role) => (role === 'contractor' ? '/contractor' : '/projects');

export function RequireRole({
  role,
  children,
}: {
  role: Role;
  children: (session: Session) => ReactNode;
}) {
  const session = useSession();
  const router = useRouter();

  useEffect(() => {
    if (session === null) {
      router.replace('/login');
    } else if (session && session.role !== role) {
      router.replace(homeFor(session.role));
    }
  }, [session, role, router]);

  return session?.role === role ? children(session) : null;
}

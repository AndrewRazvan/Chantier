'use client';

import { useRouter } from 'next/navigation';
import { useEffect } from 'react';
import { homeFor, useSession } from '@/components/session';

export default function Home() {
  const session = useSession();
  const router = useRouter();

  useEffect(() => {
    if (session !== undefined) {
      router.replace(session ? homeFor(session.role) : '/login');
    }
  }, [session, router]);

  return null;
}

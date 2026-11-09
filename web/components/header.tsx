'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { signOut } from '@/lib/api';
import { homeFor, useSession } from './session';

const NAV = {
  homeowner: [
    { href: '/projects', label: 'Projects' },
    { href: '/bookings', label: 'Bookings' },
  ],
  contractor: [{ href: '/contractor', label: 'Calendar' }],
};

export function Header() {
  const session = useSession();
  const pathname = usePathname();
  const router = useRouter();

  return (
    <header className="site-header">
      <div className="site-header-inner">
        <Link className="wordmark" href={session ? homeFor(session.role) : '/login'}>
          Chantier
        </Link>
        {session && (
          <>
            <nav aria-label="Main">
              {NAV[session.role].map((item) => (
                <Link
                  key={item.href}
                  href={item.href}
                  aria-current={pathname.startsWith(item.href) ? 'page' : undefined}
                >
                  {item.label}
                </Link>
              ))}
            </nav>
            <div className="account">
              <span className="account-email">{session.email}</span>
              <button
                type="button"
                className="link-button"
                onClick={() => {
                  signOut();
                  router.replace('/login');
                }}
              >
                Sign out
              </button>
            </div>
          </>
        )}
      </div>
    </header>
  );
}

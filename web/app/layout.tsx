import type { Metadata } from 'next';
import { Public_Sans } from 'next/font/google';
import type { ReactNode } from 'react';
import { Header } from '@/components/header';
import './globals.css';

const font = Public_Sans({ subsets: ['latin'], weight: ['400', '500', '600', '700'] });

export const metadata: Metadata = {
  title: 'Chantier',
  description: 'Plan a job around the house and book the right contractors.',
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body className={font.className}>
        <a className="skip-link" href="#main">
          Skip to content
        </a>
        <Header />
        <main id="main" className="page">
          {children}
        </main>
        <footer className="site-footer">
          <p>Test front end. Accounts are real; projects, contractors and bookings are sample data.</p>
        </footer>
      </body>
    </html>
  );
}

import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';
import './globals.css';

export const metadata: Metadata = {
  title: { default: 'AI Video Studio', template: '%s · AI Video Studio' },
  description: 'Çekimlerinizi ekleyin ve nasıl bir video istediğinizi yazın, yapay zekâ kurgulasın',
  applicationName: 'AI Video Studio',
  appleWebApp: { capable: true, title: 'Video Studio', statusBarStyle: 'black' },
  icons: { icon: '/icon.svg', apple: '/icon-180.png' },
  manifest: '/manifest.webmanifest',
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  viewportFit: 'cover',
  // The picture stays visible above the keyboard while a title is written.
  interactiveWidget: 'resizes-content',
  themeColor: '#0f0f10',
};

export default function RootLayout({ children }: Readonly<{ children: ReactNode }>) {
  return (
    <html lang="tr">
      <body className="font-sans antialiased">{children}</body>
    </html>
  );
}

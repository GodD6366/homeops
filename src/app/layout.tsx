import { APP_DESCRIPTION, APP_NAME } from '@/app/brand';
import { ConsoleLayout } from '@/app/components/AdminConsoleShell';
import { InlineScript } from '@/app/components/InlineScript';
import SessionKeepAlive from '@/app/components/SessionKeepAlive';
import { ThemeProvider } from '@/app/components/ThemeProvider';
import PwaRegister from './pwa-register';
import "./globals.css";
import "./console-controls.css";
import "./homelab.css";

import type { Metadata, Viewport } from "next";

export const metadata: Metadata = {
  title: {
    default: APP_NAME,
    template: `%s · ${APP_NAME}`,
  },
  description: APP_DESCRIPTION,
  manifest: '/manifest.webmanifest',
  icons: {
    icon: { url: '/icon.svg', type: 'image/svg+xml', sizes: 'any' },
    apple: { url: '/apple-touch-icon.png', sizes: '180x180', type: 'image/png' },
  },
  other: { 'apple-mobile-web-app-capable': 'yes' },
  appleWebApp: {
    capable: true,
    title: APP_NAME,
    statusBarStyle: 'black-translucent',
  },
};

export const viewport: Viewport = {
  themeColor: [
    { media: '(prefers-color-scheme: light)', color: '#ffffff' },
    { media: '(prefers-color-scheme: dark)', color: '#0d0e11' },
  ],
  width: 'device-width',
  initialScale: 1,
  viewportFit: 'cover',
};

/**
 * 防闪烁脚本：
 * - 无存储值或 system：自动跟随系统 prefers-color-scheme，保持 meta[name="color-scheme"] = "light dark"
 * - 存储为 light / dark：锁定对应主题，并同步 meta[name="color-scheme"]、data-theme、theme-color
 * 颜色值必须与 ThemeProvider 的 THEME_COLOR 与 globals.css --background 保持一致。
 */
const themeInitScript = `
(function () {
  var color = { light: '#ffffff', dark: '#0d0e11' };
  function setMeta(name, content) {
    var nodes = document.querySelectorAll('meta[name="' + name + '"]');
    if (!nodes.length) {
      var meta = document.createElement('meta');
      meta.name = name;
      meta.content = content;
      document.head.appendChild(meta);
      return;
    }
    nodes.forEach(function (node) { node.setAttribute('content', content); });
  }
  function paint(mode, resolved) {
    var root = document.documentElement;
    root.dataset.theme = resolved;
    root.dataset.themeMode = mode;
    setMeta('color-scheme', mode === 'system' ? 'light dark' : mode);
    setMeta('theme-color', color[resolved]);
  }
  var system = 'dark';
  try {
    if (window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches) {
      system = 'light';
    }
  } catch (e) {}
  try {
    var stored = window.localStorage.getItem('app-theme');
    var mode = (stored === 'light' || stored === 'dark') ? stored : 'system';
    var resolved = mode === 'system' ? system : mode;
    paint(mode, resolved);
  } catch (e) {
    paint('system', system);
  }
})();
`;

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="zh-CN" suppressHydrationWarning>
      <head>
        <meta name="color-scheme" content="light dark" />
        <InlineScript html={themeInitScript} />
      </head>
      <body
        className="antialiased"
      >
        <ThemeProvider>
          <PwaRegister />
          <SessionKeepAlive />
          <ConsoleLayout>{children}</ConsoleLayout>
        </ThemeProvider>
      </body>
    </html>
  );
}

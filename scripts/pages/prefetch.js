import { loadShard } from './shards';

export function routeIdForLocation(pathname, search, isVisitor = false) {
  if (isVisitor) return 'visit';
  if (pathname.startsWith('/admin/netdash/v2')) return 'dashboard';
  switch (pathname) {
    case '/admin/smart-home':
      return 'smart';
    case '/admin/smart-home/floorplan':
      return 'scene';
    case '/servers':
      return 'layout';
    case '/admin/settings':
      return 'system';
    case '/admin/features':
      return 'features';
    case '/admin/backups':
      return 'backups';
    case '/admin/security/tokens':
      return 'tokens';
    case '/admin/operations':
      return 'operations';
    case '/agent':
      return 'agent';
    case '/ai-usage':
      return new URLSearchParams(search).get('view') === 'settings' ? 'usage-settings' : 'usage';
    case '/admin/docs':
      return 'docs';
    default:
      return 'home';
  }
}

export function dataShardsForRoute(routeId, pathname = '') {
  switch (routeId) {
    case 'smart':
      return ['smart'];
    case 'scene':
      return ['floorplan', 'smart'];
    case 'visit':
      return ['floorplan'];
    case 'home':
    case 'layout':
      return ['home'];
    case 'system':
      return ['admin', 'home'];
    case 'features':
    case 'backups':
    case 'tokens':
    case 'agent':
      return ['admin'];
    case 'usage':
    case 'usage-settings':
      return ['ai'];
    case 'docs':
      return ['docs'];
    case 'dashboard': {
      const sub = pathname.replace(/^\/admin\/netdash\/v2\/?/, '').split('/')[0];
      if (['servers', 'docker', 'drive'].includes(sub)) return ['infra'];
      if (['proxy', 'clash', 'adguard', 'chinadns', 'devices', 'trace'].includes(sub)) {
        return ['netdash-tools', 'netdash-main'];
      }
      return ['netdash-main'];
    }
    default:
      return [];
  }
}

const prefetched = new Set();

export function prefetchRoute(routeId, pathname = '') {
  const key = routeId + ':' + pathname;
  if (prefetched.has(key)) return;
  prefetched.add(key);
  const manifest = window.__PAGES_MANIFEST__?.routes?.[routeId];
  if (manifest) {
    for (const href of manifest.js ?? []) {
      if (!document.querySelector(`link[rel="modulepreload"][href="${href}"]`)) {
        const link = document.createElement('link');
        link.rel = 'modulepreload';
        link.href = href;
        document.head.appendChild(link);
      }
    }
    for (const href of manifest.css ?? []) {
      if (
        !document.querySelector(`link[rel="stylesheet"][data-route-css="${href}"]`) &&
        !document.querySelector(`link[rel="preload"][href="${href}"]`)
      ) {
        const link = document.createElement('link');
        link.rel = 'preload';
        link.as = 'style';
        link.href = href;
        document.head.appendChild(link);
      }
    }
  }
  for (const shard of dataShardsForRoute(routeId, pathname)) {
    void loadShard(shard);
  }
}

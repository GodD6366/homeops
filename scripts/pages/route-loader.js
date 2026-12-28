import { createElement, lazy } from 'react';
import { loadShard } from './shards';
import { dataShardsForRoute } from './prefetch';

export { dataShardsForRoute, prefetchRoute, routeIdForLocation } from './prefetch';

const ROUTE_IDS = [
  'smart',
  'scene',
  'visit',
  'dashboard',
  'home',
  'layout',
  'system',
  'features',
  'backups',
  'tokens',
  'operations',
  'agent',
  'usage',
  'usage-settings',
  'docs',
];

const REQUIRED_DATA_ROUTES = new Set(['scene', 'visit', 'home', 'layout', 'system', 'agent', 'docs']);
const stylePromises = new Map();

export function ensureStylesheet(href) {
  if (stylePromises.has(href)) return stylePromises.get(href);
  const existing = document.querySelector(`link[rel="stylesheet"][data-route-css="${href}"]`);
  if (existing) {
    if (existing.dataset.loaded === '1' || existing.sheet) {
      const done = Promise.resolve();
      stylePromises.set(href, done);
      return done;
    }
    const promise = new Promise((resolve) => {
      const finish = () => {
        existing.dataset.loaded = '1';
        resolve();
      };
      existing.addEventListener('load', finish, { once: true });
      existing.addEventListener('error', finish, { once: true });
    });
    stylePromises.set(href, promise);
    return promise;
  }
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = href;
  link.dataset.routeCss = href;
  const promise = new Promise((resolve) => {
    const finish = () => {
      link.dataset.loaded = '1';
      resolve();
    };
    link.addEventListener('load', finish, { once: true });
    link.addEventListener('error', finish, { once: true });
  });
  stylePromises.set(href, promise);
  document.head.appendChild(link);
  return promise;
}

export function ensureRouteStyles(routeId) {
  const files = window.__PAGES_MANIFEST__?.routes?.[routeId]?.css ?? [];
  if (!files.length) return Promise.resolve();
  return Promise.all(files.map(ensureStylesheet));
}

function createRouteComponent(routeId) {
  const requiredData = REQUIRED_DATA_ROUTES.has(routeId) ? dataShardsForRoute(routeId) : [];
  return lazy(async () => {
    const entry = window.__PAGES_MANIFEST__?.routes?.[routeId]?.entry;
    if (!entry) throw new Error('Missing route entry: ' + routeId);
    const [mod] = await Promise.all([
      import(/* @vite-ignore */ entry),
      ensureRouteStyles(routeId),
      ...requiredData.map(loadShard),
    ]);
    return { default: mod.default ?? mod };
  });
}

const ROUTE_COMPONENTS = Object.fromEntries(ROUTE_IDS.map((id) => [id, createRouteComponent(id)]));

export function renderRoute(routeId, props) {
  const Component = ROUTE_COMPONENTS[routeId] ?? ROUTE_COMPONENTS.home;
  return createElement(Component, props);
}

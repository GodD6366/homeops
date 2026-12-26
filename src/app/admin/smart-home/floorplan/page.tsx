import { headers } from 'next/headers';
import { redirect } from 'next/navigation';

import { layerQuery, parseLayers } from '@/app/admin/smart-home/floorplan/map-layers';
import FloorplanView from '@/app/admin/smart-home/floorplan/view';
import PluginDisabledView from '@/app/components/PluginDisabledView';
import { getSessionAuthContext } from '@/app/server/auth/guard.server';
import { isFeatureActive } from '@/app/server/features/gating.server';
import { readHomePlan } from '@/app/server/smart-home/floorplan';

export const dynamic = 'force-dynamic';

interface PageProps {
  searchParams: Promise<{ edit?: string | string[]; walk?: string | string[]; layers?: string | string[]; zone?: string | string[]; share?: string | string[] }>;
}

export default async function FloorplanPage({ searchParams }: PageProps) {
  const { layers, zone, share, walk, edit } = await searchParams;
  const initialZone = typeof zone === 'string' && zone.length <= 48 ? zone : '';
  const initialLayers = parseLayers(typeof layers === 'string' ? layers : undefined);
  const ctx = await getSessionAuthContext(await headers());
  if (!ctx.authenticated) {
    const allowed = layerQuery(initialLayers);
    const query = new URLSearchParams();
    if (allowed) query.set('layers', allowed);
    if (initialZone) query.set('zone', initialZone);
    if (walk === '1') query.set('walk', '1');
    if (edit === '1') query.set('edit', '1');
    if (share === '1') query.set('share', '1');
    redirect('/login?next=' + encodeURIComponent('/admin/smart-home/floorplan' + (query.size ? '?' + query : '')));
  }
  if (!ctx.isOwner) redirect('/homepage');
  if (!(await isFeatureActive('smartHome'))) return <PluginDisabledView featureKey="smartHome" isOwner />;
  const plan = await readHomePlan();
  const hasNetwork = await isFeatureActive('netdash');
  if (!hasNetwork) initialLayers.network = false;
  if (!plan?.survey) initialLayers.power = initialLayers.ethernet = initialLayers.dimensions = false;
  return <FloorplanView edit={edit === '1'} plan={plan} initialLayers={initialLayers} initialZone={initialZone} hasNetwork={hasNetwork}/>;
}

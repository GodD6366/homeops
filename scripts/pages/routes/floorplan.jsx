import Floorplan from '@/app/admin/smart-home/floorplan/view';
import { parseLayers } from '@/app/admin/smart-home/floorplan/map-layers';
import { demo } from '../demo';

export default function FloorplanRoute({ params }) {
  return (
    <Floorplan
      edit={params.get('edit') === '1'}
      key={params.get('edit')}
      plan={demo.fixture.house.plan}
      initialLayers={parseLayers(params.get('layers') ?? undefined)}
      initialZone={params.get('zone') ?? ''}
      hasNetwork={!demo.disabled.has('netdash')}
    />
  );
}

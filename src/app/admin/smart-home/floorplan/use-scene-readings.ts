'use client';

import { useEffect, useMemo, useState } from 'react';

import { SCENE_NUMBERS } from '@/app/types/smart-home.type';

import type { SceneReading, SmartHomeSnapshot } from '@/app/types/smart-home.type';

/** 页面隐藏即释放订阅。连接中断、浏览器不支持 SSE 时沿用定时快照。 */
export function useSceneReadings(snapshot?: SmartHomeSnapshot) {
  const [live, setLive] = useState<SceneReading[]>();
  const enabled = !!snapshot;
  useEffect(() => {
    if (!enabled || !window.EventSource) return;
    let source: EventSource | undefined;
    const sync = () => {
      source?.close();
      if (document.hidden) return;
      source = new EventSource('/api/smart-home?view=floorplan');
      source.onmessage = event => {
        try {
          setLive(JSON.parse(event.data) as SceneReading[]);
        } catch {
          setLive(undefined);
        }
      };
      source.onerror = () => setLive(undefined);
    };
    sync();
    document.addEventListener('visibilitychange', sync);
    return () => {
      source?.close();
      document.removeEventListener('visibilitychange', sync);
    };
  }, [enabled]);
  const data = useMemo(() => {
    if (!snapshot || !live) return snapshot;
    const updates = new Map(live.map(row => [row.id, row]));
    return { ...snapshot, entities: snapshot.entities.map(entity => {
      const reading = updates.get(entity.id);
      if (!reading || reading.updated < entity.updated) return entity;
      const details = { ...entity.details };
      for (const key of SCENE_NUMBERS) delete details[key];
      if (entity.domain === 'climate') {
        delete details.hvac_action;
        delete details.fan_mode;
      }
      if (entity.domain === 'fan') delete details.preset_mode;
      if (entity.domain === 'humidifier') delete details.mode;
      return { ...entity, ...reading, unit: reading.unit ?? entity.unit, details: { ...details, ...reading.details } };
    }) };
  }, [snapshot, live]);
  return { data, isLive: !!live?.length && enabled };
}

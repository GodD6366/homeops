import axios from 'axios';

import { hostFor, withAppliances } from '@/app/server/demo-appliances.server';

type Fields = Record<string, unknown>;

/** 复用真实的 AdGuard 请求校验和返回值映射，适配器本身没有网络访问。 */
export function demoAdGuardHttp() {
  return axios.create({
    adapter: async config => {
      const path = config.url?.replace(/^\/control\//, '');
      const body: Fields = typeof config.data === 'string' ? JSON.parse(config.data) : config.data ?? {};
      const params: Fields = config.params ?? {};
      const data = await withAppliances(config.method === 'post', (s, net) => {
        const filters = body.whitelist ? s.filters.whitelist_filters : s.filters.filters;
        const idx = filters.findIndex(f => f.url === body.url);
        const client = s.clients.findIndex(c => c.name === body.name);
        const blocked = (domain: string) => s.protection && s.filters.enabled &&
          s.filters.user_rules.some(rule => rule === '||' + domain + '^');
        switch (path) {
          case 'stats': {
            const stats = net.adguard.stats;
            if (!stats) throw new Error('演示 DNS 统计未初始化');
            const rank = (items: {name: string; count: number}[]) => items.map(row => ({ [row.name]: row.count }));
            return {
              num_dns_queries: stats.numDnsQueries, num_blocked_filtering: stats.numBlockedFiltering,
              dns_queries: stats.history.queries, blocked_filtering: stats.history.blocked,
              avg_processing_time: stats.avgProcessingMs / 1000, time_units: 'hours',
              top_queried_domains: Array.from({ length: 9 }, (_,i) => ({ [hostFor(i)]: 584 - 44*i })),
              top_clients: rank(stats.topClients), top_blocked_domains: rank(stats.topBlockedDomains),
              top_upstreams_responses: s.dns.upstream_dns.map((addr,i) => ({ [addr]: Math.round(4000 / (i+1)) })),
              top_upstreams_avg_time: s.dns.upstream_dns.map((addr,i) => ({ [addr]: .006 + i*.004 })),
            };
          }
          case 'status': return { version: 'Demo', running: true, protection_enabled: s.protection, dns_port: 53, dns_addresses: ['192.0.2.1'] };
          case 'dns_info': return { ...s.dns, protection_enabled: s.protection,
            protection_disabled_until: s.until ? new Date(s.until).toISOString() : null };
          case 'protection':
            s.protection = body.enabled === true;
            s.until = !s.protection && body.duration ? Date.now() + Number(body.duration) : 0;
            break;
          case 'dns_config': Object.assign(s.dns,body); break;
          case 'test_upstream_dns': return Object.fromEntries((body.upstream_dns as string[]).map(d => [d,'OK']));
          case 'cache_clear': break;
          case 'filtering/status': return s.filters;
          case 'filtering/config': Object.assign(s.filters,body); break;
          case 'filtering/set_rules': s.filters.user_rules = body.rules as string[]; break;
          case 'filtering/add_url': filters.push({ ...body, id: Date.now(), rules_count: 450, enabled: true }); break;
          case 'filtering/set_url': if (idx >= 0) Object.assign(filters[idx],body.data); break;
          case 'filtering/remove_url': if (idx >= 0) filters.splice(idx,1); break;
          case 'filtering/refresh':
            filters.forEach(f => { f.last_updated = new Date().toISOString(); });
            return { updated: filters.length };
          case 'filtering/check_host': return blocked(String(params.name)) ?
            { reason: 'FilteredBlackList', rules: [{ text: '||' + params.name + '^', filter_list_id: 0 }] } : { reason: 'NotFilteredNotFound' };
          case 'clients': return { clients: s.clients, auto_clients: net.nikki.devices.map(d => ({ name: d.name, ip: d.ip, source: 'DHCP' })), supported_tags: ['device_pc','device_phone'] };
          case 'clients/add': s.clients.push(body); break;
          case 'clients/update': if (client >= 0) s.clients[client] = body.data as Fields; break;
          case 'clients/delete': if (client >= 0) s.clients.splice(client,1); break;
          case 'querylog/config': return { enabled: true, interval: 86400000, anonymize_client_ip: false };
          case 'querylog': {
            const now = Math.floor(Date.now()/5000)*5000;
            const before = Date.parse(String(params.older_than)) || now + 1;
            const rows = Array.from({ length: 960 }, (_,i) => {
              const d = net.nikki.devices[i % net.nikki.devices.length];
              const domain = i % 11 ? hostFor(i * 3 + Math.floor(i / net.nikki.devices.length)) : 'ads.example.org';
              const deny = blocked(domain);
              return { time: new Date(now-i*5000).toISOString(), client: d.ip, client_info: { name: d.name },
                question: { name: domain, type: 'A', class: 'IN' }, status: 'NOERROR', elapsedMs: 1 + i%17,
                cached: i % 3 === 0, upstream: s.dns.upstream_dns[i % s.dns.upstream_dns.length] ?? '', reason: deny ? 'FilteredBlackList' : 'NotFilteredNotFound',
                rules: deny ? [{ text: '||' + domain + '^' }] : [], answer: [{ type: 'A', value: deny ? '0.0.0.0' : '203.0.113.' + (i%200+10) }] };
            }).filter(r => Date.parse(r.time) < before && (r.question.name + ' ' + r.client + ' ' + r.client_info.name)
              .includes(String(params.search ?? '')) && (!params.response_status ||
                (params.response_status === 'processed' ? !r.rules.length :
                  ['filtered','blocked'].includes(String(params.response_status)) && r.rules.length)));
            return { data: rows.slice(0, Number(params.limit ?? 100)), oldest: rows.at(-1)?.time };
          }
          default: throw new Error('未模拟的 DNS 接口');
        }
        return {};
      });
      return { status: 200, statusText: 'OK', data, headers: {}, config };
    },
  });
}

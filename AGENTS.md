# 代理开发指南

本指南为在此代码库工作的 AI 代理提供必要的规范和最佳实践。

## 3D 户型与设备建模

- 形状、材质、可动部件和动效由 `packages/openhome-3d` 子模块提供。若目录为空，执行 `git submodule update --init --recursive`。先读 [建模 Skill](packages/openhome-3d/skills/openhome-3d/SKILL.md)。
- 布局、设备绑定和控制逻辑留在 HomeOps。新增可控设备时检查 `src/app/utils/scene-controls.ts` 的模型映射、`src/app/server/smart-home/floorplan-control.ts` 的权限与命令校验，以及演示行为。
- 子模块通常处于 detached HEAD。修改前在其仓库创建工作分支，执行 `pnpm models:check` 后先发布模型提交，确认远端可获取，再在宿主提交子模块指针和应用改动。家庭数据不得进入任一仓库。

## 命令

### 基础命令
```bash
# 开发服务器
npm run dev

# 生产构建
npm run build

# 启动生产服务器
npm start

# 代码检查
npm run lint
```

### 测试
运行 `npm test`。项目使用 Node.js 测试运行器和 `tsx`，测试文件以 `*.test.ts` 结尾。新增测试时请询问用户。

### 发行版与演示数据

- 运行 `pnpm demo` 使用单独的虚构住宅和演示数据库。开发真实接入时使用独立工作目录和数据库。
- 配置和设备数据保存在实例数据库，连接信息和启动密钥由环境注入。不要将家庭成员姓名、设备标识、照片、商品清单、本机路径或备份写进源码、注释、文档或文件名。
- 示例使用 `example.org`、`192.0.2.0/24` 和本地管理的虚构 MAC。发布前检查所有准备分发的提交及分支，排除本地数据和构建日志。

### 类型检查
TypeScript 编译检查：
```bash
npx tsc --noEmit
```

## 代码风格

### 导入规范
- 使用绝对路径别名：`@/app/...` 而非相对路径
- 类型导入使用 `import type { ... }`
- 分组导入：外部依赖 → 内部依赖 → 类型导入

示例：
```typescript
import { getRepositories } from '@/app/server/repositories';
import { SUCCESS, ERROR } from '@/app/utils';

import type { NextRequest } from 'next/server';
import type { HomeServiceCard } from '@/app/types/home-service.type';
```

### 命名约定
- **常量/枚举**：UPPER_SNAKE_CASE（如 `CORS_HEADERS`, `EMessageType`）
- **函数/变量**：camelCase（如 `mapServiceCard`, `recordTimestamp`）
- **接口/类型**：PascalCase（如 `ApiResponse`, `CreateServiceParams`）
- **布尔值**：以 `is`, `has`, `should` 开头（如 `isLoading`, `hasError`）

### TypeScript 使用
- 启用严格模式，所有代码必须通过类型检查
- 为 API 请求/响应定义明确的类型
- 使用泛型和工具类型（`Record`, `Partial`, `Omit`）
- 优先使用 `unknown` 而非 `any`

示例：
```typescript
type ApiResponse<T> = {
  success?: boolean;
  data?: T;
  message?: string;
};

type CreateServiceParams = Pick<HomeServiceCard, 'name' | 'href' | 'group'>;
```

### API 路由规范
- 使用标准 HTTP 方法：`GET`, `POST`, `PUT`, `DELETE`
- 必须导出 `OPTIONS` 方法处理 CORS 预检请求（`handleCORS()`，无参数）
- 使用 `SUCCESS` 和 `ERROR` 工具函数统一响应格式
- **CORS 策略（阶段二：无全局 wildcard CORS）**：
  - public API：使用 `PUBLIC_CORS_HEADERS`（`Access-Control-Allow-Origin: *`，不允许 credentials）
  - admin Session API（默认）：使用 `CORS_HEADERS` / `ADMIN_CORS_HEADERS`（仅同源，不返回 ACAO）
  - admin Bearer API：使用 `getAdminBearerCorsHeaders(origin)`（仅 `ADMIN_ALLOWED_ORIGINS` 显式允许的来源）
  - webhook：使用 `WEBHOOK_CORS_HEADERS`（不提供浏览器 CORS）

示例：
```typescript
import { SUCCESS, ERROR, CORS_HEADERS } from '@/app/utils';
import { handleCORS } from '@/app/api/cors-handler';

export const GET = async (request: NextRequest) => {
  try {
    const { searchParams } = new URL(request.url);
    // 处理逻辑...
    return SUCCESS({ data: result }, { headers: CORS_HEADERS });
  } catch (error) {
    console.error('操作失败:', error);
    return ERROR({ message: '操作失败' }, { status: 500, headers: CORS_HEADERS });
  }
};

export function OPTIONS() {
  return handleCORS();
}
```

### 错误处理
- 所有异步操作使用 try-catch 包装
- 错误记录使用 `console.error`，包含上下文信息
- 返回统一的 ERROR 响应，包含中文错误消息
- 验证输入参数，返回 400 状态码

示例：
```typescript
try {
  const data = await someAsyncOperation();
  return SUCCESS({ data });
} catch (error) {
  console.error('操作失败:', error);
  return ERROR({ message: '操作失败' }, { status: 500, headers: CORS_HEADERS });
}
```

### 组件开发
- 使用函数组件 + Hooks
- 使用 `'use client'` 指令标记客户端组件
- Props 使用接口定义类型
- 使用 Tailwind CSS 进行样式
- 支持深色模式（使用 `dark:` 前缀）

### 首页入口
- 每个新增的用户可见功能或页面必须同步加入首页启动台/菜单；入口、目标路由和权限可见性均验证通过，并确认窄屏下可达，才算功能完成。

### 能力面
- 新增、修改或删除可调用能力时，同时改能力注册表 `src/app/server/capabilities/`、`HOMEOPS_SKILL_MODULES`（`src/app/server/homeops-installer/skill-catalog.ts`）和 `skills/homeops/SKILL.md`。`src/app/server/homeops-skills.test.ts` 要求三者的域集合一致。

示例：
```typescript
'use client';

import type { HomeServiceCard } from '@/app/types/home-service.type';

interface ServiceCardProps {
  card: HomeServiceCard;
  onEdit: (id: string) => void;
}

export function ServiceCard({ card, onEdit }: ServiceCardProps) {
  return (
    <button type="button" className="bg-white dark:bg-gray-800 p-4 rounded-lg border" onClick={() => onEdit(card.id)}>
      {card.name}
    </button>
  );
}
```

### 数据库操作
- 双 provider（SQLite 默认 / PostgreSQL 可选），一次运行只能选择一个数据库
  （`DATABASE_PROVIDER=sqlite|postgresql`，配置错误直接启动失败，不自动回退）。
- **禁止在应用服务、Route Handler、后台任务中直接导入 Prisma Client**；
  一律通过领域 Repository（`@/app/server/repositories`）访问数据库。
- 业务时间统一使用毫秒 `BigInt`，**由应用写入默认值**（禁止 `dbgenerated`）；
  导出前转换为 Number。
- 修改 Prisma 模型时必须同时同步 `prisma/sqlite/schema.prisma` 与
  `prisma/postgresql/schema.prisma`（两套模型必须完全一致，parity 测试会拦截差异），
  并为两个 provider 各提供一份迁移。

示例：
```typescript
import { getRepositories } from '@/app/server/repositories';

function toNumber(value: bigint) {
  return Number(value);
}

// 领域 Repository 内部完成 Prisma 行 → 应用类型的映射
const row = await getRepositories().netdash.findDevicesByKeys(keys);
const timestamp = toNumber(row[0].lastSeenAt);
```

### 环境变量
- 从 `process.env` 获取环境变量
- 提供默认值以确保开发环境可用
- 敏感信息（API keys）不要提交到代码库
- 使用 `.env.local` 进行本地配置（已在 `.gitignore` 中）

### 文件组织
- API 路由：`src/app/api/[path]/route.ts`
- 类型定义：`src/app/types/*.type.ts`
- 服务器工具：`src/app/server/*.server.ts`
- 客户端组件：`src/app/[path]/page.tsx`

### 注释规范
- 关键函数添加 JSDoc 注释
- API 端点添加 Swagger/OpenAPI 注释
- 复杂逻辑添加中文注释说明

示例：
```typescript
/**
 * 首页服务目录查询接口
 * @swagger
 * /api/v1/admin/home/services:
 *   get:
 *     summary: 查询首页服务卡片
 *     tags: [Home]
 */
export const GET = async (request: NextRequest) => {
  // 实现代码
};
```

### 禁止事项
- 不要在代码中硬编码敏感信息（API keys、密码等）
- 不要使用 `any` 类型，使用具体类型或 `unknown`
- 不要直接使用 `console.log` 进行调试，完成后删除
- 不要修改 `node_modules` 或 `.next` 目录

### 完成任务后
1. 运行 `npm run lint` 检查代码规范
2. 运行 `npx tsc --noEmit` 检查类型错误
3. 确保所有测试通过（如有）
4. 删除调试代码和注释

## 项目技术栈
- **框架**: Next.js 15+ (App Router)
- **语言**: TypeScript (strict mode)
- **数据库**: Prisma ORM
- **样式**: Tailwind CSS v4
- **代码检查**: ESLint (next/core-web-vitals, next/typescript)

## 常见模式

### 统一响应格式
```typescript
SUCCESS({ data: result }, { headers: CORS_HEADERS })
ERROR({ message: '错误信息' }, { status: 400, headers: CORS_HEADERS })
```

### CORS 处理（阶段二：无全局 wildcard CORS）
```typescript
import { PUBLIC_CORS_HEADERS, CORS_HEADERS, WEBHOOK_CORS_HEADERS } from '@/app/utils';

// public API：允许任意来源（无 credentials）
return SUCCESS(data, { headers: PUBLIC_CORS_HEADERS });
// admin Session API：仅同源（不返回 ACAO）
return SUCCESS(data, { headers: CORS_HEADERS });
// webhook：不提供浏览器 CORS
return SUCCESS(data, { headers: WEBHOOK_CORS_HEADERS });
```

### 时间戳处理

向 Repository 传入 `BigInt(Date.now())` 写入毫秒时间戳，在导出边界用 `Number(value)` 转换时间戳。

## AI 用量数据源与本地历史快照（重要）

sub2api 的明细保留期有限（2026-09 固件实测）：**按 Key 明细（天/小时）约 90 天**、
**全平台 trend 约 190 天**、**dashboard/models 约 90 天**、`accounts/:id/stats?days=` 最大 90
（更大的值会回退到 30）。因此**凡是页面上出现的历史序列都必须走本地快照**，
不能依赖上游长期保留：

- 表（两套 provider 同构，按 `source_id` 隔离数据源）：
  - `ai_usage_daily_stats`：按 Key 天（`source_id + key_id + day` 唯一）
  - `ai_usage_hourly_stats`：按 Key 小时（`bucket` = `YYYY-MM-DD HH:00`）
  - `ai_usage_platform_daily_stats`：全平台天（趋势接口无 Key 过滤口径）
  - `ai_usage_account_daily_stats`：监控账号天（`accounts/:id/stats` 的 history）
  - `ai_usage_model_daily_stats`：全平台模型天（`dashboard/models` 单日回读）
- 采集：`src/app/server/ai-usage-snapshot.server.ts`，由 `instrumentation.ts` 注册
  （`AI_USAGE_DAILY_SNAPSHOT_ENABLED` 控制），**每天 Asia/Shanghai 01:10 一轮**
  （此时前一天已完整），只写**已完结**的桶（`day < 今天`、`hour < 当前小时`），
  T+1 只增不回改、全量保留不删除；进程重启时距上次成功超过 20 小时会先补一轮，
  超过 6 天未采集自动按全量窗口重扫；首次运行自动回填上游可回填窗口
  （天 120 天 / 小时 30 天 / 模型 90 天），本地补数用 `npm run ai-usage:snapshot`
  （`-- --full` 强制全量重扫缺口）
- 读取（`getAiUsageAnalysis` / `getAiUsageDashboard`）：**快照优先、稳定不回改**，
  只用实时明细补齐快照还没覆盖的最近 1-2 天（账号历史为实时 30 天与快照合并）；
  某 Key / 某账号完全没有本地历史时，才回退到上游完整窗口（首次部署、新 Key）
- 实时口径（账号额度窗口、账号/Key 元数据与 Key 发现、Key 今日费用、运维快照、
  OpenAI 状态、Neko 流量）**不再后台周期轮询**：页面/接口触发时按需查询，
  10 分钟内复用同一结果（`ai-usage-live-cache.server.ts`，同 key 并发合并、失败不缓存）；
  配置保存、换车与策略变更会立即失效。自动换车巡检（每 60s）不走该缓存。
- 快照任务状态存 `app_configs` 的 `ai-usage-snapshot-state`（记录每个 sourceId 是否已全量回填）
- DB→DB 迁移：`npm run db:sync:postgresql` 已包含全部 AI 用量表（见 `src/scripts/db-sync-core.ts`）
- 通用做法：**任何上游只短暂保留的指标，都可以按「(数据源, 业务键, 日期) 唯一 + T+1 只增」落本地库**，
  再在读取层与实时数据合并；不要让页面直接依赖上游的保留窗口。

### 上游端点采样口径（实测）

| 端点 | 用途 | 本地上表 |
| --- | --- | --- |
| `trend?granularity=day&api_key_id=` | 按 Key 天 | `ai_usage_daily_stats` |
| `trend?granularity=hour&api_key_id=` | 按 Key 小时（约 90 天） | `ai_usage_hourly_stats` |
| `trend?granularity=day`（无 key） | 全平台天（约 190 天） | `ai_usage_platform_daily_stats` |
| `accounts/:id/stats?days=90` | 账号天历史 + 窗口模型 | `ai_usage_account_daily_stats` |
| `models?start_date=D&end_date=D` | 单日模型分布 | `ai_usage_model_daily_stats` |
| `api-keys-trend?granularity=day&limit=100` | 全部 Key 天趋势（`limit` 是**全局**点位数上限，实际只有最近几天） | —（仅作首次回退） |

## iKuai 接入

核对 API、固件和字段时，优先参考 iKuai 官方 CLI 的 `internal/cmd/monitor/command.go`、`skills/monitor.md` 和 `docs/cli-reference.md`。可在本地单独准备 `.ikuai-cli/`，不要将其提交到发行仓库。

### 本项目已使用的 iKuai 端点（netdash-ikuai.server.ts）

| 端点 | 用途 | 返回字段要点 |
| --- | --- | --- |
| `/monitoring/system` | 系统快照 | `sysinfo.stream.{upload,download,total_up,total_down,connect_num}`（瞬时速率 B/s；total 为**开机累计**，非按天） |
| `/monitoring/system`（带 `TYPE`+`datetype=hour`） | 历史序列 | `results.{cpu,memory,on_terminal,conn_num,rate_stat}` |
| `/monitoring/interfaces-traffic` | WAN 质量/速率历史 | `results.wans_stat_history[]`：`interface, timestamp, avg_upload, max_upload, avg_download, max_download, min/avg/max_rtt, drop_rate`（速率单位 KB/s，需 ×1024） |
| `/monitoring/interfaces-status` | WAN 线路状态 | 各 WAN 接口的 IP/网关/拨号类型 |
| `/monitoring/clients-online` | 在线客户端 | 分页参数用 `page`+`limit` |
| `/monitoring/interfaces-physical` | 物理网口 | 协商速率/链路状态 |

### 补充监控端点（2026-08 固件）

- **`/monitoring/network`（带时间范围）** —— 全网速率分钟级历史，可算“今日流量/峰值”：
  - 参数：`datetype=hour|day|week|month`、`start_time`、`end_time`（Unix 秒）、`math=avg|max`
  - 返回：`results.rate_stat[]`：`{ timestamp, max_upload, max_download, rx_packages, tx_packages }`，粒度 60s，速率单位 **B/s**（实测全天无缺口）
  - “峰值”= 当日该序列的 max；注意字段名是 `max_*`，`math` 参数对返回字段名无影响
- **`/monitoring/app-traffic-summary`** —— 近 24h 应用层流量（DPI）：`results.proto3_day[]` 含 `appname, total_up, total_down, total`（字节），求和即 24h 总流量；分页 `page`+`limit`
- **`/monitoring/flow-shunting?TYPE=data`** —— `results.data.{today,yesterday,week}` 只有连接计数 `conn_cnt`，**无字节量**，不适用于流量统计

### 实用结论（WAN 流量展示相关）

1. **今日流量**：iKuai 没有现成的“按天计数器”字段；`total_up/total_down` 是开机累计值。可用 `/monitoring/network` 的 `rate_stat` 对当日按 60s 积分（速率×60 累加）估算，或直接求和 `app-traffic-summary` 的 `proto3_day`（更接近真实字节数，但为滚动 24h）。
2. **峰值**：用 `/monitoring/network` 当日 `rate_stat` 的 `max_upload/max_download`（分钟级瞬时峰值）；`wans_stat_history.max_*` 是 5 分钟窗口峰值且仅覆盖 WAN 口。
3. **单位陷阱**：`rate_stat` 与 `stream.upload` 是 B/s；`wans_stat_history.avg_upload/max_upload` 是 KB/s（本项目已 ×1024）。

<!-- BEGIN:nextjs-agent-rules -->

# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

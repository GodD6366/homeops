
import { APP_NAME } from '@/app/brand';
export const adminOpenApi = {
  openapi: '3.1.0',
  info: {
    title: `${APP_NAME} Admin API`,
    version: '1.0.0',
    description:
      '管理接口需要 Session（浏览器）或带 scopes 的 Bearer Token。统一响应格式：成功 `{ data, requestId }`；失败 `{ error: { message }, requestId }`。浏览器写请求强制同源；无 Origin 的 CLI 写请求必须携带 Bearer Token。公开接口见 /api/v1/public/openapi.json。',
  },
  servers: [],
  paths: {
    '/api/v1/admin/ai-usage/settings': {
      get: { summary: '读取 AI 用量配置（凭证脱敏）', tags: ['ai-usage'], security: [{ adminAuth: [] }], responses: { 200: { description: '监控配置、自动借车阈值与 3D 用量图全局配色' } } },
      put: { summary: '更新 AI 用量配置及自动借车阈值', tags: ['ai-usage'], security: [{ adminAuth: [] }],
        description: 'autoSwitchThresholdPercent 默认 5，范围 0–100。0 表示额度耗尽才换车；其他值使用严格小于。候选车必须和原车在同一个共享池，且剩余至少 max(5, 阈值)%；原车确认重置后恢复至少 5% 即回车。paletteId 为 3D 用量图全局配色（所有车辆共用），enum matrix(电子绿，默认) / neon(青洋红) / violet(紫青柠)。ignoredIps 为 IP 分组过滤规则（IPv4 支持 CIDR，IPv6 精确匹配），命中的 IP 不参于 IP 分组。sharePools 是共享池列表，最多 20 个；accounts[].poolId 指向其中一项，未加入则不能借入或借出。移出共享池后，已借出的 Key 由后台归回自己的车，不等待重置。未提交的配置项保持不变。',
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', properties: { autoSwitchThresholdPercent: { type: 'number', minimum: 0, maximum: 100, default: 5 }, paletteId: { type: 'string', enum: ['matrix', 'neon', 'violet'], default: 'matrix', description: '3D 用量图全局配色（所有车辆共用）' }, ignoredIps: { type: 'array', items: { type: 'string' }, description: 'IP 分组过滤规则（IPv4/CIDR 或精确 IP），最多 200 条' }, sharePools: { type: 'array', maxItems: 20, items: { type: 'object', required: ['id', 'name'], properties: { id: { type: 'string' }, name: { type: 'string', minLength: 1, maxLength: 24 } } } }, accounts: { type: 'array', items: { type: 'object', required: ['id', 'groupName'], properties: { id: { type: 'integer', minimum: 1 }, groupName: { type: 'string' }, energyType: { type: 'string', enum: ['generic', 'fuel', 'electric', 'hybrid'] }, poolId: { type: ['string', 'null'], description: '所属共享池 id；空表示不加入' } } } } } } } } },
        responses: { 200: { description: '配置已保存' }, 400: { description: '参数错误' } },
      },
    },
    '/api/v1/admin/ai-usage/keys': {
      get: {
        summary: '读取车辆、Key 与逐 Key 自动换车策略', tags: ['ai-usage'], security: [{ adminAuth: [] }],
        description: '需要 admin:settings；不包含真实 Key。sourceId 用于防止数据源变化后误操作。ipGroups 按 Key 最近使用 IP 汇总近 7 天有使用记录的 Key（来自上游 last_used_ip + last_used_at）。',
        responses: { 200: { description: 'Key 列表、候选车辆及运行状态' }, 401: { description: '未登录' }, 403: { description: '权限不足' } },
      },
    },
    '/api/v1/admin/ai-usage/keys/{id}/policy': {
      put: {
        summary: '保存 Key 原车及自动开关', tags: ['ai-usage'], security: [{ adminAuth: [] }],
        description: '原车写入该 Key 的 homeGroupId 与 homeAccountId。改到当前所在车辆会清掉回车基准；改到同池其他车则记下新原车的周窗口，额度重置后再回去；改到不同共享池会尽快归回。响应 message 说明这次保存的结果。',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'integer', minimum: 1 } }],
        requestBody: { required: true, content: { 'application/json': { schema: {
          type: 'object', required: ['sourceId', 'enabled', 'homeGroupId'], additionalProperties: false,
          properties: { sourceId: { type: 'string' }, enabled: { type: 'boolean' }, homeGroupId: { type: 'integer', minimum: 1 } },
        } } } },
        responses: { 200: { description: '原车已保存，message 说明回车方式' }, 400: { description: '参数或车辆不可用' }, 409: { description: '操作冲突或需核实上次请求' } },
      },
    },
    '/api/v1/admin/ai-usage/keys/{id}/switch': {
      post: {
        summary: '手动换车，关闭自动借车但保留重置回车', tags: ['ai-usage'], security: [{ adminAuth: [] }],
        description: '只能换到和原车同一个共享池里的车，或回自己的车。仅修改上游 group_id，不生成 Key 或重置用量。失败时自动借车仍关闭。离开原车后继续检查原车 OAuth 周窗口，确认重置且剩余达到5%后自动回原车。',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'integer', minimum: 1 } }],
        requestBody: { required: true, content: { 'application/json': { schema: {
          type: 'object', required: ['sourceId', 'targetGroupId'], additionalProperties: false,
          properties: { sourceId: { type: 'string' }, targetGroupId: { type: 'integer', minimum: 1 }, expectedHomeGroupId: { type: 'integer', minimum: 1, description: '一键回车时传入，服务端核对原车未变更' } },
        } } } },
        responses: { 200: { description: '已核实实际归属' }, 409: { description: '正在操作或待核实' }, 502: { description: '上游请求失败或结果待核实' } },
      },
    },
    '/api/v1/admin/features': {
      get: {
        summary: '全部模块状态',
        description: '列出所有功能的可用性、开关与匿名只读状态。',
        tags: ['features'],
        security: [{ adminAuth: [] }],
        responses: {
          200: { description: '模块状态列表' },
          401: { description: '未认证' },
        },
      },
    },
    '/api/v1/admin/features/{key}': {
      put: {
        summary: '更新模块开关',
        description: '修改模块的 enabled / anonymousRead 状态。',
        tags: ['features'],
        security: [{ adminAuth: [] }],
        parameters: [
          { name: 'key', in: 'path', required: true, schema: { type: 'string' }, description: '功能键（如 mk001）' },
        ],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: {
                  enabled: { type: 'boolean', description: '是否启用' },
                  anonymousRead: { type: 'boolean', description: '是否允许匿名只读' },
                },
              },
            },
          },
        },
        responses: {
          200: { description: '更新成功' },
          401: { description: '未认证' },
          404: { description: '功能键不存在' },
        },
      },
    },
    '/api/v1/admin/{module}/settings': {
      get: {
        summary: '读取模块设置（敏感值脱敏）',
        description: '读取 global / ai-usage / netdash / ai-config 等模块设置，密钥类字段脱敏显示。',
        tags: ['settings'],
        security: [{ adminAuth: [] }],
        parameters: [
          { name: 'module', in: 'path', required: true, schema: { type: 'string' }, description: '模块名（global/ai-usage/netdash/ai-config）' },
        ],
        responses: {
          200: { description: '脱敏后的模块设置' },
          401: { description: '未认证' },
          404: { description: '模块不存在' },
        },
      },
      put: {
        summary: '更新模块设置',
        description: '保存模块配置；未提供值的字段保持原样，允许部分更新。',
        tags: ['settings'],
        security: [{ adminAuth: [] }],
        parameters: [
          { name: 'module', in: 'path', required: true, schema: { type: 'string' }, description: '模块名（global/ai-usage/netdash/ai-config）' },
        ],
        requestBody: {
          required: true,
          content: { 'application/json': { schema: { type: 'object' } } },
        },
        responses: {
          200: { description: '保存成功（返回脱敏后的最新配置）' },
          401: { description: '未认证' },
          404: { description: '模块不存在' },
          400: { description: '配置校验失败' },
        },
      },
    },
    '/api/v1/admin/{module}/actions/test': {
      post: {
        summary: '模块连接测试',
        description: '使用当前已保存的配置执行一次连接测试（当前支持 ai-usage）。',
        tags: ['actions'],
        security: [{ adminAuth: [] }],
        parameters: [
          { name: 'module', in: 'path', required: true, schema: { type: 'string' }, description: '模块名（ai-usage）' },
        ],
        responses: {
          200: { description: '测试通过，返回测试结果' },
          401: { description: '未认证' },
          400: { description: '连接失败或配置不完整' },
        },
      },
    },
    '/api/v1/admin/security/tokens': {
      get: {
        summary: 'API Token 列表',
        description: '列出全部 API Token（不包含明文值）。',
        tags: ['security'],
        security: [{ adminAuth: [] }],
        responses: {
          200: { description: 'Token 列表（明文仅创建时返回一次）' },
          401: { description: '未认证' },
        },
      },
      post: {
        summary: '创建 API Token',
        description: '创建新 Token 并为其分配 scopes；明文只在本次响应中返回一次。',
        tags: ['security'],
        security: [{ adminAuth: [] }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: {
                  name: { type: 'string', description: 'Token 名称' },
                  scopes: { type: 'array', items: { type: 'string' }, description: '授权范围' },
                  expiresAt: { type: ['string', 'null'], description: '过期时间（ISO 8601，可空表示不过期）' },
                },
                required: ['name'],
              },
            },
          },
        },
        responses: {
          200: { description: '创建成功，返回明文 token（仅一次）' },
          401: { description: '未认证' },
          400: { description: '参数校验失败' },
        },
      },
    },
    '/api/v1/admin/security/tokens/{id}': {
      delete: {
        summary: '吊销 API Token',
        tags: ['security'],
        security: [{ adminAuth: [] }],
        parameters: [
          { name: 'id', in: 'path', required: true, schema: { type: 'string' }, description: 'Token ID' },
        ],
        responses: {
          200: { description: '已吊销' },
          401: { description: '未认证' },
          404: { description: 'Token 不存在' },
        },
      },
    },
    '/api/v1/admin/backups': {
      get: {
        summary: '备份列表',
        description: '列出全部备份记录（类型、时间、大小、上传状态）。',
        tags: ['backups'],
        security: [{ adminAuth: [] }],
        responses: {
          200: { description: '备份列表' },
          401: { description: '未认证' },
        },
      },
      post: {
        summary: '手动加密备份',
        description: '立即执行一次加密归档备份，并上传到所有已配置目标（SMB / WebDAV，各目标独立容错）。',
        tags: ['backups'],
        security: [{ adminAuth: [] }],
        responses: {
          200: { description: '备份任务已创建，返回备份信息与上传结果（可轮询备份列表查看结果）' },
          401: { description: '未认证' },
          500: { description: '备份失败' },
        },
      },
      delete: {
        summary: '删除备份记录',
        description: '删除本地备份文件，支持逗号分隔批量删除（如 ?backupId=a,b,c）。',
        tags: ['backups'],
        security: [{ adminAuth: [] }],
        parameters: [
          {
            name: 'backupId',
            in: 'query',
            required: true,
            schema: { type: 'string' },
            description: '备份记录 ID（多个用逗号分隔）',
          },
        ],
        responses: {
          200: { description: '删除成功，返回已删除数量与失败列表' },
          400: { description: '缺少 backupId' },
          401: { description: '未认证' },
          404: { description: '备份不存在' },
        },
      },
    },
    '/api/v1/admin/backups/retention': {
      get: {
        summary: '读取保留版本数',
        description: '读取备份保留版本数（数据库配置优先，BACKUP_RETAIN_COUNT 环境变量兜底，默认 30）。',
        tags: ['backups'],
        security: [{ adminAuth: [] }],
        responses: {
          200: { description: '保留版本数' },
          401: { description: '未认证' },
        },
      },
      put: {
        summary: '设置保留版本数',
        description: '设置备份保留版本数（1-100），超出部分在下次备份时自动清理。',
        tags: ['backups'],
        security: [{ adminAuth: [] }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: {
                  retainCount: { type: 'integer', minimum: 1, maximum: 100, description: '保留版本数' },
                },
                required: ['retainCount'],
              },
            },
          },
        },
        responses: {
          200: { description: '保存成功' },
          400: { description: '保留版本数必须是 1-100 的整数' },
          401: { description: '未认证' },
        },
      },
    },
    '/api/v1/admin/backups/targets': {
      get: {
        summary: '上传目标配置',
        description: '读取当前生效的 WebDAV 上传目标（数据库配置优先，环境变量兜底；密码不回传，仅返回是否已设置）。',
        tags: ['backups'],
        security: [{ adminAuth: [] }],
        responses: {
          200: { description: '目标配置' },
          401: { description: '未认证' },
        },
      },
      put: {
        summary: '保存上传目标配置',
        description: '保存 WebDAV 目标（URL / 账号 / 密码 / 路径拆分；密码留空表示保留原密码，全部留空清除配置）。',
        tags: ['backups'],
        security: [{ adminAuth: [] }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: {
                  webdav: {
                    type: 'object',
                    properties: {
                      baseUrl: { type: 'string', description: 'WebDAV 服务地址（http(s)://host），可空' },
                      username: { type: 'string', description: '账号，可空' },
                      password: { type: 'string', description: '密码（留空保留原密码），可空' },
                      path: { type: 'string', description: '远端目录（如 /Backup/HomeOps），可空' },
                    },
                  },
                },
              },
            },
          },
        },
        responses: {
          200: { description: '保存成功' },
          400: { description: '配置校验失败' },
          401: { description: '未认证' },
        },
      },
    },
    '/api/v1/admin/backups/restore-jobs': {
      post: {
        summary: '生成恢复命令',
        description: '为指定备份生成一次性恢复命令（15 分钟有效）。',
        tags: ['backups'],
        security: [{ adminAuth: [] }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: {
                  backupId: { type: 'string', description: '备份记录 ID' },
                },
                required: ['backupId'],
              },
            },
          },
        },
        responses: {
          200: { description: '生成成功，返回恢复命令' },
          401: { description: '未认证' },
          404: { description: '备份不存在' },
        },
      },
    },
    '/api/health/live': {
      get: { summary: '存活探针', tags: ['health'], responses: { 200: { description: 'ok' } } },
    },
    '/api/health': {
      get: {
        summary: '公开健康检查（应用与数据库）',
        tags: ['health'],
        responses: { 200: { description: 'ok' }, 503: { description: '服务未就绪' } },
      },
      head: {
        summary: '公开健康检查（HEAD）',
        tags: ['health'],
        responses: { 200: { description: 'ok' }, 503: { description: '服务未就绪' } },
      },
    },
    '/api/health/ready': {
      get: {
        summary: '就绪探针（数据库）',
        tags: ['health'],
        responses: { 200: { description: 'ready' }, 503: { description: '数据库不可用' } },
      },
    },
  },
  components: {
    securitySchemes: {
      adminAuth: {
        type: 'http',
        scheme: 'bearer',
        description: '管理员 Bearer Token（带 scopes）；浏览器场景亦可使用 Session Cookie。',
      },
    },
  },
} as const;

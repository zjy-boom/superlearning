import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { fileURLToPath } from 'node:url';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

const opts = { timeout: 5500, maxTotalTimeout: 5500 };
const validName = /^[A-Za-z][A-Za-z0-9_]{0,43}$/;
const validDate = /^\d{4}-\d{2}-\d{2}$/;
const forbidden = new Set(['__proto__', 'constructor', 'prototype']);
const makeClient = () => new Client({ name: 'kanshan-study-desk', version: '1.0.0' });

export function isDate(value) {
  if (typeof value !== 'string' || !validDate.test(value)) return false;
  const date = new Date(value + 'T00:00:00Z');
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}
async function call(client, name, args) {
  const response = await client.callTool({ name, arguments: args }, undefined, opts);
  if (response.isError) throw new Error('MCP 工具未能处理这组参数。');
  const text = response.content
    .filter((c) => c.type === 'text')
    .map((c) => c.text)
    .join('\n');
  const result = (text || JSON.stringify(response.structuredContent || {})).slice(0, 4000);
  return { text: result };
}
export async function reviewDates(args) {
  if (
    !isDate(args.start) ||
    !Array.isArray(args.intervals) ||
    !args.intervals.length ||
    args.intervals.length > 20 ||
    !args.intervals.every((n) => Number.isInteger(n) && n >= 0 && n <= 366)
  )
    throw new Error('请输入 YYYY-MM-DD 的起始日，以及 1 至 20 个间隔天数（0 至 366）。');
  const dir = await mkdtemp(path.join(tmpdir(), 'kanshan-mcp-'));
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [fileURLToPath(new URL('./review-mcp.js', import.meta.url))],
    cwd: dir,
    env: {},
    stderr: 'ignore',
    maxBufferSize: 65536,
  });
  const client = makeClient();
  try {
    await client.connect(transport, opts);
    const { tools } = await client.listTools({}, opts);
    if (!tools.some((t) => t.name === 'review_schedule')) throw new Error('缺少复习日期工具。');
    return await call(client, 'review_schedule', { start: args.start, intervals: args.intervals });
  } finally {
    await client.close().catch(() => {});
    await rm(dir, { recursive: true, force: true });
  }
}

// Keep credentials on the single configured origin. Bound JSON and SSE response bytes alike.
function boundedFetch(endpoint) {
  return async (input, init = {}) => {
    if (new URL(input instanceof Request ? input.url : input).origin !== endpoint.origin)
      throw new Error('MCP 服务地址不匹配。');
    const signal = AbortSignal.timeout(6500);
    const response = await fetch(input, {
      ...init,
      redirect: 'error',
      signal: init.signal ? AbortSignal.any([init.signal, signal]) : signal,
    });
    if (!response.body) return response;
    let count = 0;
    const body = response.body.pipeThrough(
      new TransformStream({
        transform(chunk, controller) {
          count += chunk.length;
          if (count > 256 * 1024) throw new Error('MCP 响应过大。');
          controller.enqueue(chunk);
        },
      }),
    );
    return new Response(body, {
      status: response.status,
      statusText: response.statusText,
      headers: response.headers,
    });
  };
}
function scalarSchema(def) {
  if (!def || typeof def !== 'object' || def.oneOf || def.anyOf || def.allOf || def.$ref)
    return null;
  if (['number', 'integer', 'boolean'].includes(def.type)) {
    const scalar = { type: def.type };
    for (const key of ['minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum'])
      if (Number.isFinite(def[key])) scalar[key] = def[key];
    return scalar;
  }
  if (def.type !== 'string') return null;
  if (
    Array.isArray(def.enum) &&
    def.enum.length > 0 &&
    def.enum.length <= 32 &&
    def.enum.every((v) => typeof v === 'string' && v.length <= 48)
  )
    return { type: 'string', enum: def.enum };
  if (def.format === 'date' || def.pattern === '^\\d{4}-\\d{2}-\\d{2}$')
    return { type: 'string', format: 'date' };
  return null;
}
function acceptedSchema(input) {
  if (
    input?.type !== 'object' ||
    input.oneOf ||
    input.anyOf ||
    input.allOf ||
    input.$ref ||
    Object.keys(input.properties || {}).length > 12
  )
    return null;
  const properties = {};
  for (const [key, def] of Object.entries(input.properties || {})) {
    if (!validName.test(key) || forbidden.has(key)) return null;
    let safe = scalarSchema(def);
    if (def?.type === 'array') {
      const items = scalarSchema(def.items);
      if (items)
        safe = {
          type: 'array',
          items,
          minItems: Math.max(0, def.minItems || 0),
          maxItems: Math.min(64, def.maxItems ?? 64),
        };
    }
    if (!safe) return null;
    properties[key] = safe;
  }
  const required = input.required || [];
  if (!Array.isArray(required) || required.some((name) => !Object.hasOwn(properties, name)))
    return null;
  return { type: 'object', properties, required, additionalProperties: false };
}
function matches(value, schema) {
  if (schema.type === 'array')
    return (
      Array.isArray(value) &&
      value.length >= schema.minItems &&
      value.length <= schema.maxItems &&
      value.every((v) => matches(v, schema.items))
    );
  if (schema.type === 'boolean') return typeof value === 'boolean';
  if (schema.type === 'string') return schema.enum ? schema.enum.includes(value) : isDate(value);
  return (
    Number.isFinite(value) &&
    Math.abs(value) <= 1e12 &&
    (schema.type !== 'integer' || Number.isInteger(value)) &&
    value >= (schema.minimum ?? -Infinity) &&
    value <= (schema.maximum ?? Infinity) &&
    value > (schema.exclusiveMinimum ?? -Infinity) &&
    value < (schema.exclusiveMaximum ?? Infinity)
  );
}
export async function openRemoteTools(env) {
  const address = new URL(env.KANSHAN_MCP_URL);
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(address.hostname);
  if (
    !(address.protocol === 'https:' || (local && address.protocol === 'http:')) ||
    address.username ||
    address.password ||
    address.search ||
    address.hash
  )
    throw new Error('配置的 MCP 地址无效。');
  const allowed = new Set(
    (env.KANSHAN_MCP_TOOLS || 'review_schedule')
      .split(',')
      .map((x) => x.trim())
      .filter((x) => validName.test(x) && !forbidden.has(x))
      .slice(0, 12),
  );
  const transport = new StreamableHTTPClientTransport(address, {
    fetch: boundedFetch(address),
    requestInit: {
      redirect: 'error',
      headers: env.KANSHAN_MCP_TOKEN ? { Authorization: 'Bearer ' + env.KANSHAN_MCP_TOKEN } : {},
    },
    reconnectionOptions: { maxRetries: 0 },
  });
  const client = makeClient();
  const close = async () => {
    if (transport.sessionId) await transport.terminateSession().catch(() => {});
    await client.close().catch(() => {});
  };
  try {
    await client.connect(transport, opts);
    const tools = [];
    let cursor;
    for (let page = 0; page < 4; page++) {
      const list = await client.listTools(cursor ? { cursor } : {}, opts);
      for (const t of list.tools) {
        if (
          !allowed.has(t.name) ||
          t.annotations?.readOnlyHint !== true ||
          tools.some((x) => x.remoteName === t.name)
        )
          continue;
        const parameters = acceptedSchema(t.inputSchema);
        if (!parameters) continue;
        const run = (args) => {
          if (
            parameters.required.some((key) => !Object.hasOwn(args, key)) ||
            Object.entries(args).some(
              ([key, value]) =>
                !Object.hasOwn(parameters.properties, key) ||
                !matches(value, parameters.properties[key]),
            )
          )
            throw new Error('参数不符合已授权 MCP 工具的类型和范围。');
          return call(client, t.name, args);
        };
        tools.push({
          name: 'mcp_remote_' + t.name,
          remoteName: t.name,
          label: t.name,
          kind: 'mcp',
          description: (t.description || t.name).slice(0, 240),
          parameters,
          run,
        });
      }
      cursor = list.nextCursor;
      if (!cursor || tools.length >= allowed.size) break;
    }
    return { tools, close };
  } catch (err) {
    await close();
    throw err;
  }
}

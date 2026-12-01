import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';

const server = new McpServer({ name: 'kanshan-study-tools', version: '1.0.0' });
server.registerTool(
  'review_schedule',
  {
    description: '按起始日和间隔天数计算复习日期。只计算日期，不建立提醒。',
    annotations: { readOnlyHint: true },
    inputSchema: {
      start: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      intervals: z.array(z.number().int().min(0).max(366)).min(1).max(20),
    },
  },
  ({ start, intervals }) => {
    const date = new Date(start + 'T00:00:00Z');
    if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== start)
      return { isError: true, content: [{ type: 'text', text: '起始日期无效。' }] };
    const dates = intervals.map((days) =>
      new Date(date.getTime() + days * 86400000).toISOString().slice(0, 10),
    );
    return { content: [{ type: 'text', text: dates.join('、') }] };
  },
);
await server.connect(new StdioServerTransport());

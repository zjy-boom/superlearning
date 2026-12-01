// The parent supplies a bounded JSON array on stdin. This program has no file or shell commands.
const chunks = [];
let size = 0;
for await (const chunk of process.stdin) {
  size += chunk.length;
  if (size > 8192) process.exit(2);
  chunks.push(chunk);
}
const values = JSON.parse(Buffer.concat(chunks).toString('utf8'));
if (
  !Array.isArray(values) ||
  !values.length ||
  values.length > 200 ||
  !values.every((n) => Number.isFinite(n) && Math.abs(n) <= 1e12)
)
  process.exit(2);
values.sort((a, b) => a - b);
const middle = Math.floor(values.length / 2);
const median = values.length % 2 ? values[middle] : (values[middle - 1] + values[middle]) / 2;
const mean = values.reduce((sum, n) => sum + n, 0) / values.length;
process.stdout.write(
  JSON.stringify({
    count: values.length,
    mean,
    median,
    min: values[0],
    max: values.at(-1),
  }),
);

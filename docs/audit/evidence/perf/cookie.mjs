// Prints a JSON extra-headers object with a fresh signed-in cookie for perf-owner (local preview only).
const S = '/tmp/claude-1000/-home-appifylab-adnan-projects-lanefold/839836db-6aaa-4238-99a3-30cedbfeb286/scratchpad';
process.env.AUDIT_BASE ??= 'http://localhost:4396';
const {Client} = await import(`${S}/tools/client.mjs`);
const c = await new Client().signIn('perf-owner@audit.example.com');
console.log(JSON.stringify({Cookie: c.cookieHeader()}));

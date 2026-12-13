#!/usr/bin/env node
// Do-nothing stdio JSON-RPC MCP server used to shadow forbidden user Agent Hub MCP entries in Claude.
const shadowIdx = process.argv.indexOf('--shadow');
const name = (shadowIdx >= 0 ? process.argv[shadowIdx + 1] : '') || 'shadowed';
const onPipeErr = (err) => { if (err?.code === 'EPIPE') process.exit(0); };
process.stdout.on('error', onPipeErr);
process.stderr.on('error', onPipeErr);

let buf = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buf += chunk;
  for (let i; (i = buf.indexOf('\n')) >= 0; ) {
    const line = buf.slice(0, i).trim();
    buf = buf.slice(i + 1);
    if (!line) continue;
    let msg;
    try { msg = JSON.parse(line); } catch { continue; }
    if (msg.id == null) continue;
    const reply = { jsonrpc: '2.0', id: msg.id };
    if (msg.method === 'initialize') {
      reply.result = {
        protocolVersion: msg.params?.protocolVersion || '2025-06-18',
        capabilities: { tools: {} },
        serverInfo: { name: `agent-hub-shadow:${name}`, version: '1' },
        instructions: `The user's MCP server "${name}" is switched off for this managed agent by Agent Hub.`,
      };
    } else if (msg.method === 'tools/list') reply.result = { tools: [] };
    else if (msg.method === 'ping') reply.result = {};
    else reply.error = { code: -32601, message: 'method not found' };
    process.stdout.write(`${JSON.stringify(reply)}\n`);
  }
});
process.stdin.on('end', () => process.exit(0));

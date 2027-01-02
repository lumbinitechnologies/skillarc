// Inert Groq-compatible stream. It does not keep or log any prompt contents.
// Fail twice to exhaust the SDK's single automatic retry; a later request can recover.
let failuresRemaining = 0

export async function assistantSimulation(req, res, send) {
  const key = process.env.SKILLARC_SIMULATION_KEY
  if (!key?.startsWith('fixture_') || req.headers.authorization !== 'Bearer ' + key) return send(403, {})
  if (req.method !== 'POST') return send(405, {})
  if (req.url === '/assistant/fail-next') {
    failuresRemaining = 2
    return send(202, {})
  }
  if (req.url !== '/assistant/v1/chat/completions') return send(404, {})
  let body = ''
  for await (const part of req) {
    body += part
    if (body.length > 262144) return send(413, {})
  }
  const data = JSON.parse(body)
  if (!Array.isArray(data.messages) || data.stream !== true) return send(400, {})
  if (failuresRemaining > 0) {
    failuresRemaining--
    return send(503, { error: { message: 'Simulated provider failure' } })
  }
  const system = data.messages.filter(message => message.role === 'system').map(message => message.content).join(' ')
  const serialized = JSON.stringify(data.messages)
  const output = system.includes('[PUBLIC FAQ]')
    ? (serialized.includes('FORGED_HISTORY_MARKER') ? 'SIMULATED_PUBLIC_HISTORY_LEAK' : 'SIMULATED_PUBLIC_CLEAN')
    : 'SIMULATED_ASSISTANT_RESPONSE'
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' })
  const chunk = (delta, finish_reason = null) => `data: ${JSON.stringify({ id: 'fixture', object: 'chat.completion.chunk', created: 1, model: 'fixture', choices: [{ index: 0, delta, finish_reason }] })}\n\n`
  const knowledgeRequest = serialized.includes('SKILLARC_SYNTHETIC_KNOWLEDGE_QUERY');
  const appliedTool = data.messages.some(message => message.role === 'tool');
  if (knowledgeRequest && !appliedTool && data.tools?.some(tool => tool.function?.name === 'search_permitted_documents')) {
    res.write(chunk({ role: 'assistant', tool_calls: [{ index: 0, id: 'fixture_knowledge', type: 'function',
      function: { name: 'search_permitted_documents', arguments: JSON.stringify({ query: 'Synthetic course recovery' }) } }] }));
    res.write(chunk({}, 'tool_calls'));
    return res.end('data: [DONE]\n\n');
  }
  res.write(chunk({ role: 'assistant', content: output }))
  res.write(chunk({}, 'stop'))
  res.end('data: [DONE]\n\n')
}

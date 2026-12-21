const client = window.createLNbitsSupportChatClient({
  extensionId: 'supportchat'
})
const el = id => document.getElementById(id)
client.context().catch(() => {})
el('code').addEventListener('input', () => {
  el('thread').replaceChildren()
  el('compose').hidden = true
  el('reply').value = ''
})
el('refresh').onclick = () => openTicket()
el('submit').onclick = () => {
  const text = el('reply').value.trim()
  if (text) openTicket(text)
}

async function openTicket(body) {
  el('refresh').disabled = el('submit').disabled = el('code').disabled = true
  el('status').textContent = 'Loading…'
  el('compose').hidden = true
  el('thread').replaceChildren()
  try {
    const [id, secret, extra] = el('code').value.trim().split('.')
    if (
      !/^[a-zA-Z0-9_-]+$/.test(id) ||
      !/^[0-9a-f]{64}$/.test(secret) ||
      extra !== undefined
    )
      throw new Error()
    const {canReply, messages} = await client.agentChat(id, secret, body)
    el('status').textContent = canReply
      ? 'You can reply to this ticket.'
      : 'Read only'
    for (const message of messages) {
      const node = document.createElement('p')
      node.className = 'sc-bubble'
      node.textContent =
        (message.senderType === 'agent' ? 'Support' : 'Visitor') +
        ' · ' +
        message.body
      el('thread').append(node)
    }
    el('thread').scrollTop = el('thread').scrollHeight
    if (body) el('reply').value = ''
    el('compose').hidden = !canReply
  } catch {
    el('status').textContent = body
      ? 'Reply unconfirmed. Refresh before sending again.'
      : 'Unable to open ticket. Check the code or ask for renewed access.'
  } finally {
    el('refresh').disabled = el('submit').disabled = el('code').disabled = false
  }
}

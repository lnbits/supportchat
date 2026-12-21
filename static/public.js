const client = window.createLNbitsSupportChatClient({
  extensionId: 'supportchat'
})

const state = {
  billing: {},
  amount: '100',
  paymentHash: '',
  draft: '',
  debit: null,
  remind: false,
  reminder: null,
  unread: false,
  context: null,
  conversation: null,
  error: '',
  inbox: null,
  loading: 'initial',
  messages: [],
  mode: '',
  unsubscribeConversation: null,
  visitor: {
    email: '',
    name: '',
    subject: ''
  }
}

const root = document.getElementById('supportchat-public-app')

init()

async function init() {
  render()
  await load()
}

async function load() {
  await withError(async () => {
    state.loading = 'initial'
    render()
    state.context = await client.context()
    const params = state.context.routeParams || {}
    if (params.conversationId) {
      state.mode = 'conversation'
      await loadConversation(params.conversationId)
      return
    }
    if (params.inboxId) {
      const response = await client.getPublicInbox(params.inboxId)
      state.inbox = response.inbox
      const conversationId = await restoreConversationId(params.inboxId)
      if (conversationId) {
        try {
          state.mode = 'conversation'
          await loadConversation(conversationId)
          return
        } catch (_error) {
          await forgetConversation(params.inboxId)
        }
      }
      state.mode = 'start'
      return
    }
    throw new Error('Support page not found.')
  }, 'Could not load support chat.')
  state.loading = ''
  render()
  scrollThreadToBottom()
}

async function loadConversation(conversationId) {
  const response = await client.getPublicConversation(conversationId, {
    rowsPerPage: 100
  })
  state.inbox = response.inbox
  state.conversation = response.conversation
  state.billing = response.billing || {}
  state.messages = response.messages || []
  state.visitor.name = await restoreVisitorName(conversationId)
  await rememberConversation(state.inbox.id, conversationId)
  await subscribeConversation(conversationId)
}

async function startConversation() {
  if (!state.inbox) return
  const container = document.getElementById('start-box')
  const name = cleanVisitorName(fieldValue(container, 'name'))
  const body = fieldValue(container, 'body').trim()
  if (!body) return
  await withError(async () => {
    state.loading = 'sending'
    render()
    const response = await client.startConversation(state.inbox.id, {
      name,
      email: fieldValue(container, 'email'),
      subject: fieldValue(container, 'subject'),
      body
    })
    const conversationId = response.conversation.id
    state.visitor.name =
      name || cleanVisitorName(response.conversation.visitorName)
    await rememberVisitorName(conversationId)
    await rememberConversation(state.inbox.id, conversationId)
    await client.replaceRoute(
      `/ext/supportchat/c/${encodeURIComponent(conversationId)}`
    )
  }, 'Could not start conversation.')
  state.loading = ''
  render()
}

async function postMessage() {
  if (!state.conversation || state.loading) return
  const container = document.getElementById('message-box')
  const nameInput = container?.querySelector('[name="name"]')
  const name = cleanVisitorName(nameInput?.value)
  const body = fieldValue(container, 'body').trim()
  if (!name) {
    nameInput?.reportValidity()
    return
  }
  if (!body) return
  state.visitor.name = name
  await withError(async () => {
    state.loading = 'sending'
    render()
    const id = state.conversation.id
    await rememberVisitorName(id)
    const payload = {name, body}
    if (state.debit && (state.debit.body !== body || state.debit.name !== name))
      state.debit = null
    if (!state.debit && state.inbox.rate && state.billing.credit > 0) {
      const {amount} = await client.quote(id, body)
      if (amount > 0 && amount <= state.billing.credit) {
        const bytes = window.crypto.getRandomValues(new Uint8Array(16))
        const requestId = Array.from(bytes, b =>
          b.toString(16).padStart(2, '0')
        ).join('')
        state.debit = {body, name, requestId, maxDebit: amount}
        return
      }
    }
    const response = await client.postPublicMessage(id, state.debit || payload)
    state.debit = null
    state.draft = ''
    if (response.payment) {
      state.billing.pending = [
        response.payment,
        ...(state.billing.pending || [])
      ]
    } else {
      addMessage(response.message)
      if (state.inbox.rate) await refreshBilling()
    }
  }, 'Could not send message.')
  state.loading = ''
  render()
  scrollThreadToBottom()
}

async function startAnotherConversation() {
  if (!state.inbox) return
  await forgetConversation(state.inbox.id)
  await client.replaceRoute(
    `/ext/supportchat/i/${encodeURIComponent(state.inbox.id)}`
  )
}

async function subscribeConversation(conversationId) {
  if (state.unsubscribeConversation) state.unsubscribeConversation()
  state.unsubscribeConversation = await client.subscribeWebsocket(
    `conversation:${conversationId}`,
    event => {
      if (event.event !== 'websocket.message') return
      // Browser relay messages are hints, never evidence of a reply or payment.
      refreshBilling().catch(() => {})
    }
  )
}

function addMessage(message) {
  if (!message || !message.id) return
  if (state.messages.some(existing => existing.id === message.id)) return
  state.messages.push(message)
  state.messages.sort((left, right) => left.createdAt - right.createdAt)
}

async function withError(fn, fallback) {
  state.error = ''
  try {
    await fn()
  } catch (error) {
    state.error = error instanceof Error ? error.message : fallback
    client.notifyError(state.error).catch(() => {})
  }
}

async function refreshBilling() {
  const id = state.conversation.id
  const result = await client.getPublicConversation(id, {rowsPerPage: 100})
  if (state.conversation?.id !== id) return
  if (
    document.hidden &&
    state.remind &&
    result.messages?.some(
      m =>
        m.senderType === 'agent' && !state.messages.some(row => row.id === m.id)
    )
  ) {
    state.unread = true
    if (!state.reminder)
      state.reminder = setTimeout(remindGuest, 15 * 60 * 1000)
  }
  state.billing = result.billing || {}
  state.messages = result.messages || []
  state.conversation = result.conversation
  state.inbox = result.inbox
  render()
  scrollThreadToBottom()
}

function remindGuest() {
  state.reminder = null
  if (state.unread && state.remind)
    client.notify('You have an unread support reply.').catch(() => {})
}

document.addEventListener?.('visibilitychange', () => {
  if (!document.hidden && state.unread) {
    clearTimeout(state.reminder)
    remindGuest()
    state.unread = false
    render()
  }
})

async function billingAction(kind) {
  if (state.loading) return
  const id = state.conversation.id
  const amount = Number(
    fieldValue(document.getElementById('billing-box'), 'amount')
  )
  state.loading = 'sending'
  await withError(async () => {
    if (kind === 'settle') {
      const hash = fieldValue(
        document.getElementById('billing-box'),
        'paymentHash'
      ).trim()
      const result = await client.reconcile(id, hash)
      if (result.credited) state.paymentHash = ''
      await client.notify(
        result.credited ? 'Payment confirmed' : 'No newly settled payments'
      )
    } else await client.charge(id, kind, amount)
    await refreshBilling()
  }, 'Payment request failed.')
  state.loading = ''
  render()
}

function renderBilling() {
  const {pending = [], credit = 0, fundUrl = ''} = state.billing
  if (!(state.inbox.rate || state.inbox.tips || credit || pending.length))
    return ''
  return `<section class="q-gutter-sm" id="billing-box">
    <strong>Credit · ${Number(credit)} sats</strong>
    ${
      state.inbox.tips || state.inbox.topup
        ? `<label class="block">Amount (sats)
      <input type="number" name="amount" class="sc-input" min="1" max="1000000" value="${attr(state.amount)}"></label>`
        : ''
    }
    ${state.inbox.tips ? '<button class="q-btn" data-action="tip">Tip</button>' : ''}
    ${state.inbox.topup ? '<button class="q-btn" data-action="credit">Add credit</button>' : ''}
    <details><summary>Recover an older payment</summary>
      <input class="sc-input" name="paymentHash" maxlength="64" value="${attr(state.paymentHash)}" placeholder="Payment hash from your wallet">
    </details>
    <button class="q-btn" data-action="settle">Check payments</button>
    ${fundUrl ? paymentCode('Reusable credit LNURL', encodeLnurl(fundUrl), false) : ''}
    ${pending.map((bill, i) => paymentCode(`${bill.kind} · ${bill.amount} sats`, bill.invoice, i === 0)).join('')}
  </section>`
}

function paymentCode(label, value, open) {
  return `<details ${open ? 'open' : ''}><summary>${escapeHtml(label)}</summary>
    <div data-qr="${attr(value.toUpperCase())}"></div>
    <textarea class="sc-input" readonly aria-label="Lightning payment">${escapeHtml(value)}</textarea>
    <small>Scan or copy into a Lightning wallet. Check payments after paying.</small>
  </details>`
}

function render() {
  const accent = state.inbox?.accentColor || '#f2a900'
  root.innerHTML = `
    <main class="sc-shell q-pa-md column items-center">
      <section class="sc-public-card sc-panel q-pa-md">
        <div class="row items-start justify-between q-gutter-md q-mb-md">
          <div>
            <h1 class="text-h5 text-weight-bold q-my-none">${escapeHtml(
              state.inbox ? state.inbox.name : 'Support Chat'
            )}</h1>
            ${
              state.inbox && state.mode === 'start'
                ? `<p class="sc-muted q-my-xs">${escapeHtml(
                    state.inbox.welcomeMessage
                  )}</p>`
                : ''
            }
            ${
              state.conversation
                ? `<p class="sc-muted q-my-xs">${escapeHtml(
                    state.conversation.subject
                  )} · ${escapeHtml(state.conversation.status)}</p>`
                : state.inbox
                  ? `<p class="sc-presence ${
                      state.inbox.isOnline ? 'sc-presence--online' : ''
                    }">${state.inbox.isOnline ? 'Online' : 'Offline'}</p>`
                  : ''
            }
          </div>
          ${
            state.conversation
              ? `<span class="sc-badge">${escapeHtml(
                  state.conversation.status
                )}</span>`
              : ''
          }
        </div>

        ${state.error ? `<div class="q-banner bg-negative text-white q-mb-md q-pa-md">${escapeHtml(state.error)}</div>` : ''}
        ${
          state.inbox && !state.inbox.isOnline
            ? `<div class="q-banner sc-offline-banner q-mb-md q-pa-md">${escapeHtml(
                state.inbox.offlineMessage
              )}</div>`
            : ''
        }
        ${state.loading === 'initial' ? '<div class="sc-empty q-pa-md text-center">Loading...</div>' : ''}
        ${state.inbox?.rate ? `<p>Visitor messages cost ${state.inbox.rate / 1000} ${escapeHtml(state.inbox.currency || 'sat')} per character, rounded up to whole sats. Delivery requires payment or sufficient credit.</p>` : ''}
        ${state.mode === 'start' && state.inbox ? renderStartForm() : ''}
        ${
          state.mode === 'conversation' && state.conversation
            ? renderConversation()
            : ''
        }
      </section>
    </main>
  `
  root.style?.setProperty('--sc-accent', accent)
  bindEvents()
  if (window.Vue && window.QrcodeVue) {
    root.querySelectorAll('[data-qr]').forEach(node => {
      const draw = () => {
        if (node.childNodes.length || !node.closest('details').open) return
        window.Vue.createApp({
          render: () =>
            window.Vue.h(window.QrcodeVue.QrcodeCanvas, {
              value: node.dataset.qr,
              size: 216,
              margin: 4,
              level: 'M'
            })
        }).mount(node)
      }
      node.closest('details').addEventListener('toggle', draw)
      draw()
    })
  }
}

function renderStartForm() {
  return `
    <div id="start-box" class="q-gutter-md">
      <label class="block">
        <span class="text-caption sc-muted">Name</span>
        <input class="sc-input" name="name" maxlength="80" value="${attr(
          state.visitor.name
        )}" />
      </label>
      <label class="block">
        <span class="text-caption sc-muted">Email</span>
        <input class="sc-input" name="email" maxlength="160" value="${attr(
          state.visitor.email
        )}" />
      </label>
      <label class="block">
        <span class="text-caption sc-muted">Subject</span>
        <input class="sc-input" name="subject" maxlength="120" value="${attr(
          state.visitor.subject
        )}" />
      </label>
      <label class="block">
        <span class="text-caption sc-muted">Message</span>
        <textarea class="sc-input" name="body" maxlength="2000"></textarea>
      </label>
      <button class="q-btn bg-primary text-white" type="button" data-action="start-conversation" ${
        state.loading === 'sending' || !state.inbox.isActive ? 'disabled' : ''
      } data-testid="start-conversation">Send</button>
    </div>
  `
}

function renderConversation() {
  return `
    <div class="q-gutter-md">
      <div id="thread" class="sc-thread q-pr-xs">
        ${renderMessages()}
      </div>
      <label class="block"><input type="checkbox" name="remind" ${state.remind ? 'checked' : ''}> Remind me about unread replies while this tab stays open</label>
      ${renderBilling()}
      <div id="message-box" class="q-gutter-sm">
        <label class="block">
          <span class="text-caption sc-muted">Name</span>
          <input class="sc-input" name="name" maxlength="80" required value="${attr(
            state.visitor.name
          )}" />
        </label>
        <textarea class="sc-input" name="body" maxlength="2000" placeholder="Message" ${
          state.conversation.status === 'resolved' ? 'disabled' : ''
        }>${escapeHtml(state.draft)}</textarea>
        <button class="q-btn bg-primary text-white" type="button" data-action="send-message" ${
          state.loading === 'sending' ||
          state.conversation.status === 'resolved'
            ? 'disabled'
            : ''
        } data-testid="visitor-send">${state.debit ? `Confirm ${state.debit.maxDebit} sats from credit` : 'Send'}</button>
        ${state.debit ? '<button class="q-btn" data-action="cancel-debit">Cancel</button>' : ''}
      </div>
      <button class="q-btn q-btn--flat" type="button" data-action="start-another-conversation">Start another conversation</button>
    </div>
  `
}

function renderMessages() {
  if (!state.messages.length) {
    return '<div class="sc-empty q-pa-md text-center">No messages</div>'
  }
  return state.messages
    .map(
      message => `
        <div class="sc-message ${
          message.senderType === 'agent'
            ? 'sc-message--agent sc-message--theirs'
            : 'sc-message--mine'
        }">
          <div class="sc-bubble">
            <div class="sc-message-meta">${escapeHtml(
              message.senderName || ''
            )} · ${escapeHtml(formatTime(message.createdAt))}</div>
            <div>${escapeHtml(message.body || '')}</div>
          </div>
        </div>
      `
    )
    .join('')
}

function bindEvents() {
  for (const key of ['amount', 'paymentHash']) {
    root
      .querySelector(`#billing-box [name="${key}"]`)
      ?.addEventListener('input', event => {
        state[key] = event.currentTarget.value
      })
  }
  root.querySelector('[name="remind"]')?.addEventListener('change', event => {
    state.remind = event.currentTarget.checked
    if (!state.remind) {
      clearTimeout(state.reminder)
      state.unread = false
      state.reminder = null
    }
  })
  root.querySelectorAll('[data-action]').forEach(element => {
    element.addEventListener('click', event => {
      const action = event.currentTarget.dataset.action
      if (action === 'start-conversation') startConversation()
      if (['tip', 'settle', 'credit'].includes(action)) billingAction(action)
      if (action === 'send-message') postMessage()
      if (action === 'cancel-debit') {
        state.debit = null
        render()
      }
      if (action === 'start-another-conversation') startAnotherConversation()
    })
  })
  root
    .querySelector('#message-box [name="body"]')
    ?.addEventListener('input', event => {
      state.draft = event.currentTarget.value
      if (state.debit) {
        state.debit = null
        root.querySelector('[data-action="send-message"]').textContent = 'Send'
      }
    })
  root
    .querySelector('#message-box [name="name"]')
    ?.addEventListener('input', event => {
      state.visitor.name = cleanVisitorName(event.currentTarget.value)
    })
}

function scrollThreadToBottom() {
  const thread = document.getElementById('thread')
  if (thread) thread.scrollTop = thread.scrollHeight
}

function formatTime(timestamp) {
  if (!timestamp) return ''
  return new Date(timestamp * 1000).toLocaleString()
}

function fieldValue(container, name) {
  return String(container?.querySelector(`[name="${name}"]`)?.value || '')
}

function cleanVisitorName(value) {
  return String(value || '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80)
}

function conversationSessionKey(inboxId) {
  return `conversation:${inboxId}`
}

async function restoreConversationId(inboxId) {
  try {
    const response = await client.getSessionValue(
      conversationSessionKey(inboxId)
    )
    return String(response?.value || '')
  } catch (_error) {
    return ''
  }
}

async function rememberConversation(inboxId, conversationId) {
  try {
    await client.setSessionValue(
      conversationSessionKey(inboxId),
      conversationId
    )
  } catch (_error) {}
}

async function forgetConversation(inboxId) {
  try {
    await client.setSessionValue(conversationSessionKey(inboxId), '')
  } catch (_error) {}
}

function visitorNameSessionKey(conversationId) {
  return `visitor-name:${conversationId}`
}

async function restoreVisitorName(conversationId) {
  try {
    const response = await client.getSessionValue(
      visitorNameSessionKey(conversationId)
    )
    return cleanVisitorName(response?.value)
  } catch (_error) {
    return ''
  }
}

async function rememberVisitorName(conversationId) {
  if (!state.visitor.name) return
  try {
    await client.setSessionValue(
      visitorNameSessionKey(conversationId),
      state.visitor.name
    )
  } catch (_error) {}
}

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, char => {
    return {
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;'
    }[char]
  })
}

function attr(value) {
  return escapeHtml(value).replace(/`/g, '&#96;')
}

// Adapted from LNbits Trackshop (MIT).
// BIP-173 with the LNURL human-readable prefix and no address-length restriction.
function encodeLnurl(url) {
  const values = []
  let acc = 0,
    bits = 0
  for (const byte of new TextEncoder().encode(url)) {
    acc = (acc << 8) | byte
    bits += 8
    while (bits >= 5) {
      bits -= 5
      values.push((acc >>> bits) & 31)
    }
  }
  if (bits) values.push((acc << (5 - bits)) & 31)
  const hrp = [...'lnurl'].map(c => c.charCodeAt(0))
  const generators = [
    0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3
  ]
  let check = 1
  for (const v of [
    ...hrp.map(n => n >>> 5),
    0,
    ...hrp.map(n => n & 31),
    ...values,
    0,
    0,
    0,
    0,
    0,
    0
  ]) {
    const top = check >>> 25
    check = ((check & 0x1ffffff) << 5) ^ v
    for (let i = 0; i < 5; i++) if ((top >>> i) & 1) check ^= generators[i]
  }
  check ^= 1
  for (let i = 5; i >= 0; i--) values.push((check >>> (5 * i)) & 31)
  return (
    'LNURL1' + values.map(n => 'QPZRY9X8GF2TVDW0S3JN54KHCE6MUA7L'[n]).join('')
  )
}

const client = window.createLNbitsSupportChatClient({
  extensionId: 'supportchat'
})

const state = {
  wallets: [],
  currencies: [],
  agentCode: null,
  splits: [],
  cannedReplies: [],
  cannedReplyForm: {title: '', body: ''},
  conversations: [],
  conversationSearch: '',
  conversationStatus: '',
  conversationPriority: '',
  error: '',
  form: emptyForm(),
  inboxes: [],
  loading: '',
  messages: [],
  internalNoteDraft: '',
  replyDraft: '',
  selectedConversation: null,
  selectedInbox: null,
  unsubscribeConversation: null,
  unsubscribeInbox: null
}

const root = document.getElementById('supportchat-admin-app')

init()

async function init() {
  render()
  await withError(async () => {
    await client.context()
    const {wallets, currencies} = await client.wallets()
    state.wallets = wallets
    state.currencies = currencies
  }, 'Could not load receiving wallets.')
  await fetchInboxes()
}

function emptyForm() {
  return {
    id: '',
    name: 'Support',
    welcomeMessage: 'Send us a message and we will reply here.',
    isActive: true,
    accentColor: '#f2a900',
    launcherText: 'Chat with support',
    offlineMessage:
      'We are currently offline. Leave a message and we will reply.',
    officeHoursEnabled: false,
    officeHoursStart: 9,
    officeHoursEnd: 17
  }
}

async function fetchInboxes() {
  await withError(async () => {
    state.loading = 'inboxes'
    render()
    const response = await client.listInboxes({
      rowsPerPage: 100,
      sortBy: 'created_at',
      descending: true
    })
    state.inboxes = response.inboxes || []
    if (!state.selectedInbox && state.inboxes.length) {
      await selectInbox(state.inboxes[0].id, {skipRender: true})
    } else if (state.selectedInbox) {
      state.selectedInbox =
        state.inboxes.find(inbox => inbox.id === state.selectedInbox.id) || null
    }
  }, 'Could not load inboxes.')
  state.loading = ''
  render()
}

async function saveInbox() {
  const container = byId('inbox-form')
  const payload = {
    origin: new URL(window.location.href).origin,
    wallet: fieldValue(container, 'wallet'),
    rate: Number(fieldValue(container, 'rate')),
    currency: fieldValue(container, 'currency'),
    tips: !!container.querySelector('[name="tips"]')?.checked,
    topup: !!container.querySelector('[name="topup"]')?.checked,
    agent: fieldValue(container, 'agent'),
    split: Number(fieldValue(container, 'split')),
    reminder: fieldValue(container, 'reminder'),
    name: fieldValue(container, 'name'),
    welcomeMessage: fieldValue(container, 'welcomeMessage'),
    isActive: Boolean(container?.querySelector('[name="isActive"]')?.checked),
    accentColor: fieldValue(container, 'accentColor'),
    launcherText: fieldValue(container, 'launcherText'),
    offlineMessage: fieldValue(container, 'offlineMessage'),
    officeHoursEnabled: Boolean(
      container?.querySelector('[name="officeHoursEnabled"]')?.checked
    ),
    officeHoursStart: Number(fieldValue(container, 'officeHoursStart')),
    officeHoursEnd: Number(fieldValue(container, 'officeHoursEnd'))
  }
  await withError(async () => {
    state.form = {...state.form, ...payload}
    state.loading = 'saving'
    render()
    const response = state.form.id
      ? await client.updateInbox(state.form.id, payload)
      : await client.createInbox(payload)
    state.form = emptyForm()
    await fetchInboxes()
    if (response.inbox) await selectInbox(response.inbox.id)
  }, 'Could not save inbox.')
  state.loading = ''
  render()
}

async function deleteSelectedInbox() {
  if (!state.selectedInbox) return
  if (!window.confirm('Delete this inbox?')) return
  await withError(async () => {
    state.loading = 'deleting'
    render()
    await client.deleteInbox(state.selectedInbox.id)
    state.selectedInbox = null
    state.selectedConversation = null
    state.messages = []
    await fetchInboxes()
  }, 'Could not delete inbox.')
  state.loading = ''
  render()
}

async function selectInbox(inboxId, options = {}) {
  const inbox = state.inboxes.find(item => item.id === inboxId) || null
  if (!inbox) return
  state.selectedInbox = inbox
  state.selectedConversation = null
  state.messages = []
  if (!options.skipRender) render()
  await subscribeInbox(inbox.id)
  await Promise.all([fetchConversations(), fetchCannedReplies()])
}

async function fetchConversations() {
  if (!state.selectedInbox) return
  const searchInput = byId('conversation-search')
  if (searchInput) state.conversationSearch = searchInput.value || ''
  const statusInput = byId('conversation-status-filter')
  if (statusInput) state.conversationStatus = statusInput.value || ''
  const priorityInput = byId('conversation-priority-filter')
  if (priorityInput) state.conversationPriority = priorityInput.value || ''
  await withError(async () => {
    state.loading = 'conversations'
    render()
    const response = await client.listConversations(state.selectedInbox.id, {
      rowsPerPage: 100,
      search: state.conversationSearch,
      status: state.conversationStatus,
      priority: state.conversationPriority,
      sortBy: 'last_message_at',
      descending: true
    })
    state.conversations = response.conversations || []
    if (state.selectedConversation) {
      state.selectedConversation =
        state.conversations.find(
          conversation => conversation.id === state.selectedConversation.id
        ) || state.selectedConversation
    }
  }, 'Could not load conversations.')
  state.loading = ''
  render()
}

async function selectConversation(conversationId) {
  const conversation =
    state.conversations.find(item => item.id === conversationId) || null
  if (!conversation) return
  state.selectedConversation = conversation
  state.agentCode = null
  state.splits = []
  state.internalNoteDraft = ''
  state.replyDraft = ''
  render()
  await subscribeConversation(conversation.id)
  await Promise.all([
    fetchMessages(),
    client.markConversationRead(conversation.id)
  ])
  state.selectedConversation.unreadCount = 0
  const stored = state.conversations.find(item => item.id === conversation.id)
  if (stored) stored.unreadCount = 0
  render()
}

async function fetchMessages() {
  if (!state.selectedConversation) return
  await withError(async () => {
    state.loading = 'messages'
    render()
    const id = state.selectedConversation.id
    const response = await client.listMessages(id, {
      rowsPerPage: 50
    })
    if (state.selectedConversation?.id !== id) return
    state.messages = response.messages || []
    state.splits = response.splits || []
  }, 'Could not load messages.')
  state.loading = ''
  render()
  scrollThreadToBottom()
}

async function replyToConversation() {
  if (!state.selectedConversation) return
  const body = state.replyDraft.trim()
  if (!body) return
  await withError(async () => {
    state.loading = 'replying'
    render()
    const response = await client.replyConversation(
      state.selectedConversation.id,
      {body}
    )
    state.selectedConversation =
      response.conversation || state.selectedConversation
    state.replyDraft = ''
    addMessage(response.message)
    await fetchConversations()
  }, 'Could not send reply.')
  state.loading = ''
  render()
  scrollThreadToBottom()
}

async function resolveSelectedConversation() {
  if (!state.selectedConversation) return
  await withError(async () => {
    state.loading = 'resolving'
    render()
    const response = await client.resolveConversation(
      state.selectedConversation.id
    )
    state.selectedConversation =
      response.conversation || state.selectedConversation
    await fetchConversations()
  }, 'Could not resolve conversation.')
  state.loading = ''
  render()
}

async function updateSelectedConversation(patch) {
  if (!state.selectedConversation) return
  await withError(async () => {
    state.loading = 'updating-conversation'
    render()
    const response = await client.updateConversation(
      state.selectedConversation.id,
      patch
    )
    state.selectedConversation =
      response.conversation || state.selectedConversation
    await fetchConversations()
  }, 'Could not update conversation.')
  state.loading = ''
  render()
}

async function saveConversationDetails() {
  const container = byId('conversation-details')
  await updateSelectedConversation({
    status: fieldValue(container, 'status'),
    priority: fieldValue(container, 'priority'),
    agentAddress: fieldValue(container, 'agentAddress'),
    tags: fieldValue(container, 'tags')
  })
}

async function addInternalNote() {
  if (!state.selectedConversation) return
  const body = state.internalNoteDraft.trim()
  if (!body) return
  await withError(async () => {
    state.loading = 'adding-note'
    render()
    const response = await client.addInternalNote(
      state.selectedConversation.id,
      {body}
    )
    state.internalNoteDraft = ''
    addMessage(response.note)
  }, 'Could not add internal note.')
  state.loading = ''
  render()
  scrollThreadToBottom()
}

async function fetchCannedReplies() {
  if (!state.selectedInbox) return
  await withError(async () => {
    const response = await client.listCannedReplies(state.selectedInbox.id, {
      rowsPerPage: 100
    })
    state.cannedReplies = response.cannedReplies || []
  }, 'Could not load canned replies.')
  render()
}

async function saveCannedReply() {
  if (!state.selectedInbox) return
  const container = byId('canned-reply-form')
  const title = fieldValue(container, 'title').trim()
  const body = fieldValue(container, 'body').trim()
  if (!title || !body) return
  await withError(async () => {
    await client.saveCannedReply(state.selectedInbox.id, {title, body})
    state.cannedReplyForm = {title: '', body: ''}
    await fetchCannedReplies()
  }, 'Could not save canned reply.')
}

async function deleteCannedReply(replyId) {
  await withError(async () => {
    await client.deleteCannedReply(replyId)
    await fetchCannedReplies()
  }, 'Could not delete canned reply.')
}

function applyCannedReply(replyId) {
  const reply = state.cannedReplies.find(item => item.id === replyId)
  const textarea = byId('reply-box')?.querySelector('[name="body"]')
  if (reply && textarea) {
    state.replyDraft = reply.body
    textarea.value = reply.body
    textarea.focus()
  }
}

async function subscribeInbox(inboxId) {
  if (state.unsubscribeInbox) state.unsubscribeInbox()
  state.unsubscribeInbox = await client.subscribeWebsocket(
    `inbox:${inboxId}`,
    event => {
      if (event.event === 'websocket.message') fetchConversations()
    }
  )
}

async function subscribeConversation(conversationId) {
  if (state.unsubscribeConversation) state.unsubscribeConversation()
  state.unsubscribeConversation = await client.subscribeWebsocket(
    `conversation:${conversationId}`,
    event => {
      if (event.event !== 'websocket.message') return
      if (conversationId === state.selectedConversation?.id) fetchMessages()
    }
  )
}

function addMessage(message) {
  if (!message || !message.id) return
  if (state.messages.some(existing => existing.id === message.id)) return
  state.messages.push(message)
  state.messages.sort((left, right) => left.createdAt - right.createdAt)
}

function editInbox(inboxId) {
  const inbox = state.inboxes.find(item => item.id === inboxId)
  if (!inbox) return
  state.form = {
    ...inbox,
    id: inbox.id,
    name: inbox.name,
    welcomeMessage: inbox.welcomeMessage,
    isActive: inbox.isActive,
    accentColor: inbox.accentColor,
    launcherText: inbox.launcherText,
    offlineMessage: inbox.offlineMessage,
    officeHoursEnabled: inbox.officeHoursEnabled,
    officeHoursStart: inbox.officeHoursStart,
    officeHoursEnd: inbox.officeHoursEnd
  }
  render()
}

async function copyInboxUrl() {
  if (!state.selectedInbox) return
  await navigator.clipboard.writeText(publicInboxUrl(state.selectedInbox))
  client.notify('Public inbox URL copied.', 'positive')
}

async function copyEmbedCode() {
  if (!state.selectedInbox) return
  const scriptUrl = `${window.location.origin}/ext-assets/supportchat/widget.js`
  const code = `<script src="${scriptUrl}" data-inbox="${state.selectedInbox.id}" data-label="${attr(
    state.selectedInbox.launcherText
  )}"></script>`
  await navigator.clipboard.writeText(code)
  client.notify('Same-origin widget snippet copied.', 'positive')
}

function publicInboxUrl(inbox) {
  return `${window.location.origin}/ext/supportchat/i/${encodeURIComponent(
    inbox.id
  )}`
}

function publicConversationUrl(conversation) {
  return `${window.location.origin}/ext/supportchat/c/${encodeURIComponent(
    conversation.id
  )}`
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

function render() {
  root.innerHTML = `
    <main class="sc-shell q-pa-md" data-loading="${attr(state.loading)}">
      <header class="row items-center justify-between q-mb-md q-gutter-md">
        <div>
          <h1 class="text-h5 text-weight-bold q-my-none">Support Chat</h1>
          <p class="text-caption sc-muted q-my-none">${state.inboxes.length} inbox${
            state.inboxes.length === 1 ? '' : 'es'
          }</p>
        </div>
        <button class="q-btn q-btn-item non-selectable q-btn--flat q-btn--rectangle q-btn--actionable" data-action="refresh-inboxes" type="button">Refresh</button>
      </header>

      ${state.error ? `<div class="q-banner bg-negative text-white q-mb-md q-pa-md">${escapeHtml(state.error)}</div>` : ''}

      <div class="row q-col-gutter-md">
        <section class="col-12 col-md-4">
          ${renderInboxForm()}
          ${renderInboxList()}
        </section>
        <section class="col-12 col-md-8">
          ${state.selectedInbox ? renderInboxWorkspace() : renderEmpty('Select or create an inbox.')}
        </section>
      </div>
    </main>
  `
  bindEvents()
}

function renderInboxForm() {
  return `
    <div class="sc-panel q-pa-md q-mb-md" id="inbox-form">
      <div class="row items-center justify-between q-mb-md">
        <h2 class="text-subtitle1 text-weight-bold q-my-none">${state.form.id ? 'Edit inbox' : 'New inbox'}</h2>
        ${
          state.form.id
            ? '<button class="q-btn q-btn--flat" data-action="cancel-edit" type="button">Cancel</button>'
            : ''
        }
      </div>
      <label class="block q-mb-md">
        <span class="text-caption sc-muted">Name</span>
        <input class="q-field__native sc-input" name="name" maxlength="80" value="${attr(state.form.name)}" />
      </label>
      <label class="block q-mb-md">
        <span class="text-caption sc-muted">Welcome message</span>
        <textarea class="q-field__native sc-input" name="welcomeMessage" maxlength="280">${escapeHtml(
          state.form.welcomeMessage
        )}</textarea>
      </label>
      <label class="row items-center q-mb-md">
        <input name="isActive" type="checkbox" ${state.form.isActive ? 'checked' : ''} />
        <span class="q-ml-sm">Active</span>
      </label>
      <div class="row q-col-gutter-sm">
        <label class="col-12 col-sm-6 q-mb-md">
          <span class="text-caption sc-muted">Accent color</span>
          <input class="sc-input" name="accentColor" type="color" value="${attr(
            state.form.accentColor
          )}" />
        </label>
        <label class="col-12 col-sm-6 q-mb-md">
          <span class="text-caption sc-muted">Launcher text</span>
          <input class="sc-input" name="launcherText" maxlength="40" value="${attr(
            state.form.launcherText
          )}" />
        </label>
      </div>
      <label class="block q-mb-md">
        <span class="text-caption sc-muted">Offline message</span>
        <textarea class="sc-input" name="offlineMessage" maxlength="280">${escapeHtml(
          state.form.offlineMessage
        )}</textarea>
      </label>
      <label class="row items-center q-mb-sm">
        <input name="officeHoursEnabled" type="checkbox" ${
          state.form.officeHoursEnabled ? 'checked' : ''
        } />
        <span class="q-ml-sm">Use office hours (UTC)</span>
      </label>
      <div class="row q-col-gutter-sm q-mb-md">
        <label class="col-6">
          <span class="text-caption sc-muted">Start hour</span>
          <input class="sc-input" name="officeHoursStart" type="number" min="0" max="23" value="${attr(
            state.form.officeHoursStart
          )}" />
        </label>
        <label class="col-6">
          <span class="text-caption sc-muted">End hour</span>
          <input class="sc-input" name="officeHoursEnd" type="number" min="0" max="23" value="${attr(
            state.form.officeHoursEnd
          )}" />
        </label>
      </div>
      <details>
        <summary>Billing and reminders</summary>
        <div class="q-gutter-sm q-mt-sm">
          <label class="block">Receiving wallet
            <select class="sc-input" name="wallet">
              <option value="">Free chat</option>
              ${state.wallets.map(w => `<option value="${attr(w.value)}" ${w.value === state.form.wallet ? 'selected' : ''}>${escapeHtml(w.label)}</option>`).join('')}
            </select>
          </label>
          <label class="block">Price currency
            <select class="sc-input" name="currency">${selectOptions(['sat', ...state.currencies], state.form.currency || 'sat')}</select>
          </label>
          <label class="block">Thousandths per character (0 for free, 1000 for one unit)
            <input class="sc-input" name="rate" type="number" min="0" max="500000" value="${attr(state.form.rate || 0)}">
          </label>
          <label class="block"><input type="checkbox" name="topup" ${state.form.topup ? 'checked' : ''}> Allow prepaid LNURL credit</label>
          <label class="block"><input type="checkbox" name="tips" ${state.form.tips ? 'checked' : ''}> Accept tips</label>
          <label class="block">Default agent Lightning address
            <input class="sc-input" name="agent" placeholder="agent@example.com" value="${attr(state.form.agent || '')}">
          </label>
          <label class="block">Agent share of message fees (%)
            <input class="sc-input" name="split" type="number" min="0" max="100" value="${attr(state.form.split || 0)}">
          </label>
          <p>Agent payments require a background spending grant. Shares round down to whole sats. The owner pays routing fees. Outstanding invoices keep their original destination.</p>
          <label class="block">Maximum agent payment (sats)
            <input class="sc-input" name="maxAmount" type="number" min="1" max="1000000" value="1000">
          </label>
          <label class="block"><input type="checkbox" name="external"> Allow external destinations</label>
          <button type="button" class="q-btn" data-action="grant">Review wallet grant</button>
          <p>Approve this separately for payouts. Use LNbits permissions to change or revoke it.</p>
          <label class="block">Unread reminder via account settings
            <select class="sc-input" name="reminder">${selectOptions(['', 'email', 'telegram', 'nostr'], state.form.reminder, 'Disabled')}</select>
          </label>
          <p>After 15 minutes, then hourly until read. Configure the channel in LNbits.</p>
        </div>
      </details>
      <button class="q-btn bg-primary text-white full-width" type="button" data-action="save-inbox" ${
        ['inboxes', 'saving'].includes(state.loading) ? 'disabled' : ''
      }>${state.form.id ? 'Save inbox' : 'Create inbox'}</button>
    </div>
  `
}

function renderInboxList() {
  if (!state.inboxes.length) return renderEmpty('No inboxes')
  return `
    <div class="sc-panel q-pa-sm sc-list">
      ${state.inboxes
        .map(
          inbox => `
            <button class="sc-row ${state.selectedInbox?.id === inbox.id ? 'sc-row--active' : ''}" data-action="select-inbox" data-id="${attr(
              inbox.id
            )}" type="button">
              <span>
                <strong>${escapeHtml(inbox.name)}</strong>
                <small class="sc-url sc-muted">${escapeHtml(publicInboxUrl(inbox))}</small>
              </span>
              <span class="sc-badge">${inbox.isActive ? 'active' : 'paused'}</span>
            </button>
          `
        )
        .join('')}
    </div>
  `
}

function renderInboxWorkspace() {
  return `
    <div class="q-gutter-md">
      <div class="sc-panel q-pa-md">
        <div class="row items-start justify-between q-gutter-md">
          <div>
            <h2 class="text-subtitle1 text-weight-bold q-my-none">${escapeHtml(
              state.selectedInbox.name
            )}</h2>
            <p class="sc-url sc-muted q-my-xs">${escapeHtml(publicInboxUrl(state.selectedInbox))}</p>
          </div>
          <div class="row q-gutter-sm">
            <button class="q-btn q-btn--flat" data-action="copy-url" type="button">Copy URL</button>
            <button class="q-btn q-btn--flat" data-action="copy-embed" type="button">Copy widget</button>
            <button class="q-btn q-btn--flat" data-action="edit-inbox" data-id="${attr(
              state.selectedInbox.id
            )}" type="button">Edit</button>
            <button class="q-btn q-btn--flat text-negative" data-action="delete-inbox" type="button">Delete</button>
          </div>
        </div>
      </div>

      <div class="row q-col-gutter-md">
        <section class="col-12 col-md-5">
          ${renderConversationList()}
          ${renderCannedReplies()}
        </section>
        <section class="col-12 col-md-7">${renderConversationThread()}</section>
      </div>
    </div>
  `
}

function renderCannedReplies() {
  return `
    <div class="sc-panel q-pa-md q-mt-md">
      <h3 class="text-subtitle2 text-weight-bold q-mt-none q-mb-sm">Canned replies</h3>
      <div id="canned-reply-form" class="q-gutter-sm">
        <input class="sc-input" name="title" maxlength="80" placeholder="Reply title" value="${attr(
          state.cannedReplyForm.title
        )}" />
        <textarea class="sc-input" name="body" maxlength="2000" placeholder="Reply text">${escapeHtml(
          state.cannedReplyForm.body
        )}</textarea>
        <button class="q-btn q-btn--flat full-width" type="button" data-action="save-canned-reply">Add canned reply</button>
      </div>
      ${
        state.cannedReplies.length
          ? `<div class="sc-list q-mt-sm">${state.cannedReplies
              .map(
                reply => `
                  <div class="sc-canned-row">
                    <button class="sc-canned-apply" type="button" data-action="apply-canned-reply" data-id="${attr(
                      reply.id
                    )}">${escapeHtml(reply.title)}</button>
                    <button class="sc-icon-button text-negative" type="button" aria-label="Delete ${attr(
                      reply.title
                    )}" data-action="delete-canned-reply" data-id="${attr(
                      reply.id
                    )}">×</button>
                  </div>
                `
              )
              .join('')}</div>`
          : '<p class="text-caption sc-muted q-mb-none">No canned replies yet.</p>'
      }
    </div>
  `
}

function renderConversationList() {
  return `
    <div class="sc-panel q-pa-sm">
      <div id="conversation-search-form" class="row items-center q-pa-sm q-gutter-sm">
        <input id="conversation-search" class="sc-input col" name="search" placeholder="Search" value="${attr(
          state.conversationSearch
        )}" />
        <button class="q-btn q-btn--flat" type="button" data-action="refresh-conversations">Refresh</button>
      </div>
      <div class="row q-col-gutter-sm q-px-sm q-pb-sm">
        <label class="col-6">
          <span class="text-caption sc-muted">Status</span>
          <select id="conversation-status-filter" class="sc-input">
            ${selectOptions(
              ['', 'open', 'pending', 'snoozed', 'resolved'],
              state.conversationStatus,
              'All statuses'
            )}
          </select>
        </label>
        <label class="col-6">
          <span class="text-caption sc-muted">Priority</span>
          <select id="conversation-priority-filter" class="sc-input">
            ${selectOptions(
              ['', 'low', 'normal', 'high', 'urgent'],
              state.conversationPriority,
              'All priorities'
            )}
          </select>
        </label>
      </div>
      ${
        state.conversations.length
          ? `<div class="sc-list">${state.conversations
              .map(
                conversation => `
                  <button class="sc-row ${
                    state.selectedConversation?.id === conversation.id
                      ? 'sc-row--active'
                      : ''
                  }" data-action="select-conversation" data-id="${attr(
                    conversation.id
                  )}" type="button">
                    <span>
                      <strong>${escapeHtml(
                        conversation.subject || conversation.visitorName
                      )}</strong>
                      <small class="sc-muted">${escapeHtml(
                        conversation.visitorName || ''
                      )}${conversation.visitorEmail ? ` · ${escapeHtml(conversation.visitorEmail)}` : ''}</small>
                      <small class="sc-muted">${escapeHtml(
                        conversation.priority || 'normal'
                      )}${conversation.tags?.length ? ` · ${conversation.tags.map(escapeHtml).join(', ')}` : ''}</small>
                    </span>
                    <span class="column items-end q-gutter-xs">
                      ${
                        conversation.unreadCount
                          ? `<span class="sc-unread" data-testid="unread-count">${conversation.unreadCount}</span>`
                          : ''
                      }
                      <span class="sc-badge">${escapeHtml(conversation.status)}</span>
                    </span>
                  </button>
                `
              )
              .join('')}</div>`
          : renderEmpty('No conversations')
      }
    </div>
  `
}

function renderConversationThread() {
  if (!state.selectedConversation) return renderEmpty('Select a conversation.')
  return `
    <div class="sc-panel q-pa-md">
      <div class="row items-start justify-between q-gutter-md q-mb-md">
        <div>
          <h3 class="text-subtitle1 text-weight-bold q-my-none">${escapeHtml(
            state.selectedConversation.subject
          )}</h3>
          <p class="sc-muted q-my-xs">${escapeHtml(
            state.selectedConversation.visitorName || ''
          )}${state.selectedConversation.visitorEmail ? ` · ${escapeHtml(state.selectedConversation.visitorEmail)}` : ''}</p>
          <p class="sc-url sc-muted q-my-none">${escapeHtml(
            publicConversationUrl(state.selectedConversation)
          )}</p>
        </div>
        ${
          state.selectedConversation.status !== 'resolved'
            ? '<button class="q-btn q-btn--flat" data-action="resolve-conversation" type="button">Resolve</button>'
            : ''
        }
      </div>

      <details class="q-mb-sm" ${state.agentCode?.id === state.selectedConversation.id ? 'open' : ''}>
        <summary>Delegate this ticket</summary>
        <p>Send the agent a code privately and direct them to <span class="sc-url">${escapeHtml(new URL('/ext/supportchat/agent', window.location.href).href)}</span>. Codes expire in 24 hours. Issuing a new code replaces the previous one.</p>
        <button class="q-btn" data-action="agent-access" data-id="read">Read only</button>
        <button class="q-btn" data-action="agent-access" data-id="reply">Read and reply</button>
        <button class="q-btn" data-action="agent-access" data-id="revoke">Revoke</button>
        ${state.agentCode?.id === state.selectedConversation.id ? `<textarea readonly class="sc-input" aria-label="Private agent code">${escapeHtml(state.agentCode.code)}</textarea>` : ''}
      </details>
      ${
        state.splits.length
          ? `<details class="q-mb-sm"><summary>Recent agent payments</summary>
      ${state.splits
        .map(
          p => `<p class="sc-url">${escapeHtml(p.agent)} · ${Number(p.amount)} sats · ${escapeHtml(p.state)}<br>${escapeHtml(p.hash || p.id)}
      ${p.state === 'review' && p.hash ? `<button type="button" class="q-btn" data-id="${attr(p.id)}" data-action="recover">Verify transfer</button>` : ''}</p>`
        )
        .join('')}
      <p>Reserved entries are queued for automatic payment. Verify review entries against wallet history before taking action.</p></details>`
          : ''
      }
      <div id="conversation-details" class="sc-details-grid q-mb-md">
        <label class="sc-details-tags">Assigned agent Lightning address
          <input class="sc-input" name="agentAddress" placeholder="Use inbox default" value="${attr(state.selectedConversation.agentAddress || '')}">
        </label>
        <label>
          <span class="text-caption sc-muted">Status</span>
          <select class="sc-input" name="status" data-testid="conversation-status">
            ${selectOptions(
              ['open', 'pending', 'snoozed', 'resolved'],
              state.selectedConversation.status
            )}
          </select>
        </label>
        <label>
          <span class="text-caption sc-muted">Priority</span>
          <select class="sc-input" name="priority" data-testid="conversation-priority">
            ${selectOptions(
              ['low', 'normal', 'high', 'urgent'],
              state.selectedConversation.priority
            )}
          </select>
        </label>
        <label class="sc-details-tags">
          <span class="text-caption sc-muted">Tags (comma separated)</span>
          <input class="sc-input" name="tags" maxlength="330" value="${attr(
            (state.selectedConversation.tags || []).join(', ')
          )}" data-testid="conversation-tags" />
        </label>
        <button class="q-btn q-btn--flat" data-action="save-conversation-details" type="button">Save ticket</button>
      </div>

      <div id="thread" class="sc-thread q-pr-xs q-mb-md">
        ${renderMessages()}
      </div>

      <div id="reply-box" class="q-gutter-sm">
        ${
          state.cannedReplies.length
            ? `<select class="sc-input" data-action="choose-canned-reply" aria-label="Canned reply">
                <option value="">Choose a canned reply</option>
                ${state.cannedReplies
                  .map(
                    reply =>
                      `<option value="${attr(reply.id)}">${escapeHtml(reply.title)}</option>`
                  )
                  .join('')}
              </select>`
            : ''
        }
        <textarea class="sc-input" name="body" maxlength="2000" placeholder="Reply" ${
          state.selectedConversation.status === 'resolved' ? 'disabled' : ''
        } data-testid="agent-reply">${escapeHtml(state.replyDraft)}</textarea>
        <button class="q-btn bg-primary text-white" type="button" data-action="send-reply" ${
          state.selectedConversation.status === 'resolved' ? 'disabled' : ''
        }>Send</button>
      </div>

      <div id="note-box" class="q-gutter-sm q-mt-md">
        <textarea class="sc-input sc-note-input" name="body" maxlength="2000" placeholder="Internal note (visitors cannot see this)" data-testid="internal-note">${escapeHtml(
          state.internalNoteDraft
        )}</textarea>
        <button class="q-btn q-btn--flat" type="button" data-action="add-note">Add internal note</button>
      </div>
    </div>
  `
}

function renderMessages() {
  if (!state.messages.length) return renderEmpty('No messages')
  return state.messages
    .map(
      message => `
        <div class="sc-message ${
          message.senderType === 'agent'
            ? 'sc-message--agent sc-message--mine'
            : message.senderType === 'internal_note'
              ? 'sc-message--note sc-message--mine'
              : 'sc-message--theirs'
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

function renderEmpty(message) {
  return `<div class="sc-empty q-pa-md text-center">${escapeHtml(message)}</div>`
}

function bindEvents() {
  root.querySelectorAll('[data-action]').forEach(element => {
    element.addEventListener('click', event => {
      const target = event.currentTarget
      const action = target.dataset.action
      const id = target.dataset.id
      if (action === 'refresh-inboxes') fetchInboxes()
      if (action === 'save-inbox') saveInbox()
      if (action === 'agent-access')
        withError(async () => {
          const ticket = state.selectedConversation.id
          const result = await client.agentGrant(ticket, id)
          state.agentCode = result.code ? {id: ticket, code: result.code} : null
          if (!result.code) await client.notify('Agent access revoked')
          render()
        }, 'Could not change agent access.')
      if (action === 'grant')
        withError(async () => {
          const form = byId('inbox-form')
          const wallet = fieldValue(form, 'wallet')
          const max = Number(fieldValue(form, 'maxAmount'))
          if (!wallet || !Number.isSafeInteger(max) || max < 1 || max > 1000000)
            throw new Error('Choose a wallet and a valid limit.')
          await client.requestGrant(
            wallet,
            max,
            form.querySelector('[name="external"]').checked
          )
        }, 'Could not request grant.')
      if (action === 'recover')
        withError(async () => {
          const {paid} = await client.recoverSplit(id)
          await client.notify(
            paid
              ? 'Payment confirmed'
              : 'Payment remains uncertain. Check wallet history.'
          )
          await fetchMessages()
        }, 'Could not verify transfer.')
      if (action === 'cancel-edit') {
        state.form = emptyForm()
        render()
      }
      if (action === 'select-inbox') selectInbox(id)
      if (action === 'edit-inbox') editInbox(id)
      if (action === 'delete-inbox') deleteSelectedInbox()
      if (action === 'copy-url') copyInboxUrl()
      if (action === 'copy-embed') copyEmbedCode()
      if (action === 'refresh-conversations') fetchConversations()
      if (action === 'select-conversation') selectConversation(id)
      if (action === 'resolve-conversation') resolveSelectedConversation()
      if (action === 'save-conversation-details') saveConversationDetails()
      if (action === 'send-reply') replyToConversation()
      if (action === 'add-note') addInternalNote()
      if (action === 'save-canned-reply') saveCannedReply()
      if (action === 'apply-canned-reply') applyCannedReply(id)
      if (action === 'delete-canned-reply') deleteCannedReply(id)
    })
  })
  const statusFilter = byId('conversation-status-filter')
  if (statusFilter) statusFilter.addEventListener('change', fetchConversations)
  const priorityFilter = byId('conversation-priority-filter')
  if (priorityFilter) {
    priorityFilter.addEventListener('change', fetchConversations)
  }
  const cannedSelect = root.querySelector('[data-action="choose-canned-reply"]')
  if (cannedSelect) {
    cannedSelect.addEventListener('change', event => {
      applyCannedReply(event.currentTarget.value)
      event.currentTarget.value = ''
    })
  }
  const replyInput = byId('reply-box')?.querySelector('[name="body"]')
  if (replyInput) {
    replyInput.addEventListener('input', event => {
      state.replyDraft = event.currentTarget.value
    })
  }
  const noteInput = byId('note-box')?.querySelector('[name="body"]')
  if (noteInput) {
    noteInput.addEventListener('input', event => {
      state.internalNoteDraft = event.currentTarget.value
    })
  }
}

function byId(id) {
  return document.getElementById(id)
}

function fieldValue(container, name) {
  return String(container?.querySelector(`[name="${name}"]`)?.value || '')
}

function scrollThreadToBottom() {
  const thread = byId('thread')
  if (thread) thread.scrollTop = thread.scrollHeight
}

function formatTime(timestamp) {
  if (!timestamp) return ''
  return new Date(timestamp * 1000).toLocaleString()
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

function selectOptions(values, selected, emptyLabel = '') {
  return values
    .map(value => {
      const label = value || emptyLabel
      return `<option value="${attr(value)}" ${
        value === selected ? 'selected' : ''
      }>${escapeHtml(label)}</option>`
    })
    .join('')
}

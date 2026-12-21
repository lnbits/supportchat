import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import test from 'node:test'
import vm from 'node:vm'

async function publicPage({sessionName = ''} = {}) {
  const source = await readFile(
    new URL('../../static/public.js', import.meta.url),
    'utf8'
  )
  const postedMessages = []
  const routes = []
  const sessionWrites = []
  const fields = {
    'message-box': {name: '', body: ''},
    'start-box': {name: '', email: '', subject: '', body: ''}
  }

  const container = id => ({
    querySelector(selector) {
      const name = selector.match(/name="([^"]+)"/)?.[1]
      if (!name) return null
      return {
        get value() {
          return fields[id][name] || ''
        },
        set value(value) {
          fields[id][name] = value
        },
        addEventListener() {},
        reportValidity() {}
      }
    }
  })
  const root = {
    innerHTML: '',
    querySelector() {
      return null
    },
    querySelectorAll() {
      return []
    }
  }
  const client = {
    context: () => Promise.resolve({routeParams: {}}),
    getPublicConversation: () =>
      Promise.resolve({
        inbox: {id: 'inbox-1', name: 'Support'},
        conversation: {
          id: 'conversation-1',
          visitorName: 'Original visitor',
          subject: 'Help',
          status: 'open'
        },
        messages: []
      }),
    getSessionValue: () => Promise.resolve({value: sessionName}),
    setSessionValue: (key, value) => {
      sessionWrites.push({key, value})
      return Promise.resolve({ok: true})
    },
    startConversation: (_inboxId, payload) =>
      Promise.resolve({
        conversation: {
          id: 'conversation-1',
          visitorName: payload.name || 'Guest'
        }
      }),
    postPublicMessage: (_conversationId, payload) => {
      postedMessages.push(JSON.parse(JSON.stringify(payload)))
      return Promise.resolve({
        message: {
          id: `message-${postedMessages.length}`,
          senderName: payload.name,
          body: payload.body,
          createdAt: 1
        }
      })
    },
    replaceRoute: path => {
      routes.push(path)
      return Promise.resolve()
    },
    subscribeWebsocket: () => Promise.resolve(() => {}),
    notifyError: () => Promise.resolve()
  }
  const document = {
    getElementById(id) {
      if (id === 'supportchat-public-app') return root
      if (id === 'thread') return null
      if (fields[id]) return container(id)
      return null
    }
  }
  const window = {
    createLNbitsSupportChatClient: () => client
  }
  const context = vm.createContext({
    console,
    document,
    window,
    URLSearchParams,
    setTimeout,
    clearTimeout
  })
  vm.runInContext(source, context)
  await new Promise(resolve => setImmediate(resolve))

  return {
    context,
    fields,
    postedMessages,
    routes,
    sessionWrites
  }
}

test('the browser SDK exposes extension-scoped session storage', async () => {
  const source = await readFile(
    new URL('../../static/lnbits-extension-sdk.js', import.meta.url),
    'utf8'
  )

  assert.match(
    source,
    /getSessionValue\(key\)[\s\S]+action: 'storage\.session\.get'/
  )
  assert.match(
    source,
    /setSessionValue\(key, value\)[\s\S]+action: 'storage\.session\.set'/
  )
})

test('an existing conversation does not inherit its original visitor name', async () => {
  const page = await publicPage()

  await vm.runInContext('loadConversation("conversation-1")', page.context)

  assert.equal(vm.runInContext('state.visitor.name', page.context), '')
})

test('each browser posts and remembers its own message name', async () => {
  const alice = await publicPage({sessionName: 'Alice'})
  await vm.runInContext('loadConversation("conversation-1")', alice.context)
  alice.fields['message-box'] = {name: 'Alice', body: 'From Alice'}
  await vm.runInContext('postMessage()', alice.context)

  const bob = await publicPage()
  await vm.runInContext('loadConversation("conversation-1")', bob.context)
  bob.fields['message-box'] = {name: 'Bob', body: 'From Bob'}
  await vm.runInContext('postMessage()', bob.context)

  assert.deepEqual(alice.postedMessages, [{name: 'Alice', body: 'From Alice'}])
  assert.deepEqual(bob.postedMessages, [{name: 'Bob', body: 'From Bob'}])
  assert.deepEqual(alice.sessionWrites, [
    {key: 'conversation:inbox-1', value: 'conversation-1'},
    {key: 'visitor-name:conversation-1', value: 'Alice'}
  ])
  assert.deepEqual(bob.sessionWrites, [
    {key: 'conversation:inbox-1', value: 'conversation-1'},
    {key: 'visitor-name:conversation-1', value: 'Bob'}
  ])
})

test('the conversation creator keeps their name after the route change', async () => {
  const page = await publicPage()
  vm.runInContext(
    "state.inbox = {id: 'inbox-1', isActive: true}; state.mode = 'start'",
    page.context
  )
  page.fields['start-box'] = {
    name: 'Alice',
    email: 'alice@example.com',
    subject: 'Help',
    body: 'Hello'
  }

  await vm.runInContext('startConversation()', page.context)

  assert.deepEqual(page.sessionWrites, [
    {key: 'visitor-name:conversation-1', value: 'Alice'},
    {key: 'conversation:inbox-1', value: 'conversation-1'}
  ])
  assert.deepEqual(page.routes, ['/ext/supportchat/c/conversation-1'])
})

test('billing shows authorized payment choices and escapes unpaid invoices', async () => {
  const {context} = await publicPage()
  const html = vm.runInContext(
    `
    state.inbox = {tips:true, topup:false}
    state.billing = {credit:12, pending:[{kind:'message',amount:3,invoice:'<bad>'}]}
    renderBilling()
  `,
    context
  )
  assert.match(html, /Credit · 12 sats/)
  assert.match(html, /data-action="tip"/)
  assert.doesNotMatch(html, /data-action="credit"/)
  assert.doesNotMatch(html, /<bad>/)
  assert.match(html, /paymentHash/)
})

test('inbox with no payment options retains the free message view', async () => {
  const {context} = await publicPage()
  assert.equal(
    vm.runInContext('state.inbox = {}; renderBilling()', context),
    ''
  )
})

test('prepaid debit confirms the quoted amount and reuses the same ID after a lost reply', async () => {
  const page = await publicPage()
  page.fields['message-box'] = {name: 'Charlie', body: 'One paid message'}
  await vm.runInContext('loadConversation("conversation-1")', page.context)
  vm.runInContext(
    `
    state.loading=''
    state.billing.credit=10
    state.inbox.rate=500
    client.quote=async()=>({amount:8})
    window.crypto={getRandomValues:b=>b.fill(171)}
    const attempts=[]
    client.postPublicMessage=async (id,payload)=>{
      attempts.push(payload)
      throw new Error('Uncertain response')
    }
  `,
    page.context
  )
  await vm.runInContext('postMessage()', page.context)
  assert.equal(vm.runInContext('attempts.length', page.context), 0)
  assert.match(
    vm.runInContext('renderConversation()', page.context),
    /Confirm 8 sats from credit/
  )
  await vm.runInContext('postMessage()', page.context)
  await vm.runInContext('postMessage()', page.context)
  assert.equal(vm.runInContext('attempts.length', page.context), 2)
  assert.equal(
    vm.runInContext('attempts[0].requestId', page.context),
    'ab'.repeat(16)
  )
  assert.equal(
    vm.runInContext(
      'attempts[0].requestId===attempts[1].requestId',
      page.context
    ),
    true
  )
  assert.equal(vm.runInContext('attempts[0].maxDebit', page.context), 8)
})

test('guest reminders use verified replies and never reveal message contents', async () => {
  const {context} = await publicPage()
  await vm.runInContext('loadConversation("conversation-1")', context)
  vm.runInContext(
    `
    document.hidden=true
    const notices=[]
    client.notify=async n=>notices.push(n)
    client.getPublicConversation=async()=>({
      inbox:state.inbox,conversation:state.conversation,
      messages:[{id:'one',senderType:'agent',body:'private'}]
    })
    state.remind=true
    let callback
    setTimeout=fn=>{callback=fn;return 1}
  `,
    context
  )
  await vm.runInContext('refreshBilling()', context)
  vm.runInContext('callback()', context)
  assert.equal(
    vm.runInContext('notices.join()', context),
    'You have an unread support reply.'
  )
})

test('billing preserves the visitor payment amount across live refreshes', async () => {
  const {context} = await publicPage()
  const html = vm.runInContext(
    "state.amount='37';state.inbox={tips:true};renderBilling()",
    context
  )
  assert.match(html, /value="37"/)
})

test('agent view hides replies on read-only tickets and clears the previous conversation on failure', async () => {
  const source = await readFile(
    new URL('../../static/agent.js', import.meta.url),
    'utf8'
  )
  const elements = Object.fromEntries(
    ['code', 'refresh', 'submit', 'reply', 'compose', 'status', 'thread'].map(
      id => [
        id,
        {
          value: '',
          children: [],
          addEventListener() {},
          replaceChildren() {
            this.children = []
          },
          append(el) {
            this.children.push(el)
          }
        }
      ]
    )
  )
  const client = {
    context: async () => ({}),
    agentChat: async () => ({
      canReply: false,
      messages: [{body: '<script>', senderType: 'visitor'}]
    })
  }
  const context = vm.createContext({
    document: {getElementById: id => elements[id], createElement: () => ({})},
    window: {createLNbitsSupportChatClient: () => client}
  })
  vm.runInContext(source, context)
  elements.code.value = 'access.' + 'b'.repeat(64)
  await elements.refresh.onclick()
  assert.equal(elements.compose.hidden, true)
  assert.equal(elements.thread.children[0].textContent, 'Visitor · <script>')
  elements.code.value = 'wrong'
  await elements.refresh.onclick()
  assert.equal(elements.thread.children.length, 0)
  assert.equal(elements.compose.hidden, true)
})

test('the bridge applies the parent theme and responsive panels fit narrow windows', async () => {
  const sdk = await readFile(
    new URL('../../static/lnbits-extension-sdk.js', import.meta.url),
    'utf8'
  )
  const classes = new Map()
  const document = {
    body: {
      classList: {toggle: (key, enabled) => classes.set(key, enabled)},
      dataset: {}
    }
  }
  const window = {}
  vm.runInNewContext(
    sdk.replace(
      '  function createLNbitsSupportChatClient',
      '  window.testTheme=theme; function createLNbitsSupportChatClient'
    ),
    {document, window}
  )
  for (const dark of [true, false]) {
    window.testTheme({name: 'bitcoin', dark})
    assert.equal(classes.get('body--dark'), dark)
    assert.equal(classes.get('body--light'), !dark)
  }
  const css = await readFile(
    new URL('../../static/app.css', import.meta.url),
    'utf8'
  )
  assert.match(css, /\.body--light \.sc-panel/)
  assert.match(css, /\.sc-panel canvas\s*\{\s*max-width: 100%/)
  assert.match(
    css,
    /@media \(max-width: 599px\)[\s\S]*grid-template-columns: 1fr/
  )
})

import test from 'node:test'
import assert from 'node:assert/strict'
import {
  catalogCommandLabel, chooseModel, defaultHerdrAgent, getModelCatalog, groupModelOptions,
  herdrAgents, herdrAgentId, hydrateProviderModels, loadAgentModels, modelKey,
  resetModelCatalog, selectedModel, validModelId,
} from '../src/agentModels.ts'

test('custom model IDs reject flags, whitespace and shell characters without changing the selection', () => {
  const key = modelKey('custom', 'herdr:codex')
  const selected = () => selectedModel('custom', 'herdr:codex')
  for (const id of ['0', 'team/model_1.2:tag@A+B-1', 'x'.repeat(128)]) {
    assert.equal(validModelId(id), true)
    chooseModel(key, id)
    assert.equal(selected(), id)
  }
  for (const id of ['--help', '-x', '.x', ' ', ' gpt', 'gpt ', 'a b', 'a\tb', 'a\n', 'a&b', 'a|b', 'a%b', 'a"b', 'x'.repeat(129)]) {
    assert.equal(validModelId(id), false)
    chooseModel(key, id)
    assert.equal(selected(), 'x'.repeat(128))
  }
  assert.equal(validModelId(''), true)
  chooseModel(key, '')
  assert.equal(selected(), '')
})

test('invalid model IDs already in storage are ignored', () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  try {
    Object.defineProperty(globalThis, 'localStorage', {configurable: true, value: {getItem: () => '--flag'}})
    assert.equal(selectedModel('old vault', 'herdr:agy'), '')
  } finally {
    if (original) Object.defineProperty(globalThis, 'localStorage', original)
    else delete globalThis.localStorage
  }
})

test('pre-warmed provider models hydrate immediately and avoid redundant fetches', async () => {
  resetModelCatalog()
  hydrateProviderModels([
    {
      id: 'herdr:codex', name: 'Codex', runtime: 'herdr', available: true, command: 'codex', args: [],
      models: [{id: 'gpt-6.3-astra', name: 'GPT-6.3-Astra'}], models_synced_at: 1700000000000,
    },
    {
      id: 'herdr:agy', name: 'Antigravity', runtime: 'herdr', available: true, command: 'agy', args: [],
      models: [
        {id: 'gemini-4-neon-high', name: 'Gemini Neon (High)'},
        {id: 'claude-opus-5-5-high', name: 'Claude Opus 5.5 (High)'},
      ],
      models_synced_at: 1700000000000,
    },
  ])
  assert.equal(getModelCatalog('codex').models?.[0]?.id, 'gpt-6.3-astra')
  assert.equal(catalogCommandLabel('codex'), 'codex debug models')
  assert.equal(catalogCommandLabel('agy'), 'agy models')

  let fetches = 0
  const cached = await loadAgentModels('codex', async () => {
    fetches++
    return [{id: 'gpt-6.2-sol', name: 'GPT-6.2-Sol'}]
  })
  assert.equal(fetches, 0)
  assert.equal(cached[0].id, 'gpt-6.3-astra')

  // Force refresh fetches fresh models; errors preserve the last known snapshot.
  const refreshed = await loadAgentModels('codex', async (_provider, force) => {
    fetches++
    assert.equal(force, true)
    return [{id: 'gpt-6.2-sol', name: 'GPT-6.2-Sol'}]
  }, true)
  assert.equal(fetches, 1)
  assert.equal(refreshed[0].id, 'gpt-6.2-sol')

  const fallback = await loadAgentModels('codex', async () => {
    throw Error('timeout')
  }, true)
  assert.equal(fallback[0].id, 'gpt-6.2-sol')
  assert.equal(getModelCatalog('codex').error, 'timeout')
  assert.equal(getModelCatalog('codex').models?.[0]?.id, 'gpt-6.2-sol')

  // Machine-scoped catalogs stay isolated from local and from each other.
  let seenMachine = ''
  const remote = await loadAgentModels('codex', async (_provider, _force, machine) => {
    seenMachine = machine || ''
    return [{id: 'gpt-remote-1', name: 'GPT Remote 1'}]
  }, false, 'workspace')
  assert.equal(seenMachine, 'workspace')
  assert.equal(remote[0].id, 'gpt-remote-1')
  assert.equal(getModelCatalog('codex', 'workspace').models?.[0]?.id, 'gpt-remote-1')
  assert.equal(getModelCatalog('codex', 'windows').models, undefined)
  assert.equal(getModelCatalog('codex').models?.[0]?.id, 'gpt-6.2-sol')
  resetModelCatalog()
})

test('agy catalogs with multiple families group cleanly into GEMINI and CLAUDE sections', () => {
  const groups = groupModelOptions('agy', [
    {value: 'gemini-4-neon-high', label: 'Gemini Neon (High)'},
    {value: 'gemini-4-neon-medium', label: 'Gemini Neon (Medium)'},
    {value: 'gemini-4-carbon-high', label: 'Gemini Carbon (High)'},
    {value: 'gemini-helium-high', label: 'Gemini Helium (High)'},
    {value: 'gemini-4-hydrogen-high', label: 'Gemini Hydrogen (High)'},
    {value: 'claude-opus-5-5-high', label: 'Claude Opus 5.5 (High)'},
    {value: 'claude-sonnet-5-5-high', label: 'Claude Sonnet 5.5 (High)'},
  ])
  assert.deepEqual(groups.map(g => g.label), ['GEMINI', 'CLAUDE'])
  assert.equal(groups[0].items.length, 5)
  assert.equal(groups[1].items.length, 2)
})

test('models are scoped by vault and Herdr agent and never applied to shell sessions', () => {
  const key = modelKey('vault A', 'herdr:codex')
  chooseModel(key, 'pro')
  chooseModel(modelKey('vault A', 'herdr:agy'), 'quick')
  assert.equal(selectedModel('vault A', 'herdr:codex'), 'pro')
  assert.equal(selectedModel('vault A', 'herdr:agy'), 'quick')
  assert.equal(selectedModel('vault B', 'herdr:codex'), '')
  assert.equal(selectedModel('vault A', 'codex'), '')
  assert.equal(selectedModel('vault A', 'herdr:shell'), '')
  chooseModel(key, '')
  assert.equal(selectedModel('vault A', 'herdr:codex'), '')
})

test('only installed Herdr agents can handle AI requests or resume legacy traces', () => {
  const list = ['herdr:shell', 'herdr:terminal', 'herdr:codex', 'herdr:agy', 'herdr:gemini', 'gemini'].map(id =>
    ({id, runtime: id.includes(':') ? 'herdr' : 'acp', available: id !== 'herdr:gemini'}))
  assert.deepEqual(herdrAgents(list).map(p => p.id), ['herdr:codex', 'herdr:agy'])
  assert.equal(defaultHerdrAgent(list, 'gemini'), 'herdr:agy')
  assert.equal(herdrAgentId(list, 'codex'), 'herdr:codex')
  assert.equal(herdrAgentId(list, 'herdr:claude'), '')
  assert.equal(defaultHerdrAgent(list.slice(0, 2)), '')
})

test('model storage failure is reported while the session keeps the choice', () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  const key = modelKey('temporary', 'herdr:codex')
  try {
    Object.defineProperty(globalThis, 'localStorage', {configurable: true, value: {
      setItem() { throw Error('quota') },
      removeItem() { throw Error('quota') },
    }})
    assert.equal(chooseModel(key, 'test-model'), false)
    assert.equal(selectedModel('temporary', 'herdr:codex'), 'test-model')
    assert.equal(chooseModel(key, ''), false)
    assert.equal(selectedModel('temporary', 'herdr:codex'), '')
  } finally {
    if (original) Object.defineProperty(globalThis, 'localStorage', original)
    else delete globalThis.localStorage
  }
})

test('pre-warmed provider models hydrate immediately and avoid redundant fetches', async () => {
  resetModelCatalog()
  hydrateProviderModels([
    {
      id: 'herdr:codex', name: 'Codex', runtime: 'herdr', available: true, command: 'codex', args: [],
      models: [{id: 'gpt-6.3-astra', name: 'GPT-6.3-Astra'}], models_synced_at: 1700000000000,
    },
    {
      id: 'herdr:agy', name: 'Antigravity', runtime: 'herdr', available: true, command: 'agy', args: [],
      models: [
        {id: 'gemini-4-neon-high', name: 'Gemini Neon (High)'},
        {id: 'claude-opus-5-5-high', name: 'Claude Opus 5.5 (High)'},
      ],
      models_synced_at: 1700000000000,
    },
  ])
  assert.equal(getModelCatalog('codex').models?.[0]?.id, 'gpt-6.3-astra')
  assert.equal(catalogCommandLabel('codex'), 'codex debug models')
  assert.equal(catalogCommandLabel('agy'), 'agy models')

  let fetches = 0
  const cached = await loadAgentModels('codex', async () => {
    fetches++
    return [{id: 'gpt-6.2-sol', name: 'GPT-6.2-Sol'}]
  })
  assert.equal(fetches, 0)
  assert.equal(cached[0].id, 'gpt-6.3-astra')

  // Force refresh fetches fresh models; errors preserve the last known snapshot.
  const refreshed = await loadAgentModels('codex', async (_provider, force) => {
    fetches++
    assert.equal(force, true)
    return [{id: 'gpt-6.2-sol', name: 'GPT-6.2-Sol'}]
  }, true)
  assert.equal(fetches, 1)
  assert.equal(refreshed[0].id, 'gpt-6.2-sol')

  const fallback = await loadAgentModels('codex', async () => {
    throw Error('timeout')
  }, true)
  assert.equal(fallback[0].id, 'gpt-6.2-sol')
  assert.equal(getModelCatalog('codex').error, 'timeout')
  assert.equal(getModelCatalog('codex').models?.[0]?.id, 'gpt-6.2-sol')

  // Machine-scoped catalogs stay isolated from local and from each other.
  let seenMachine = ''
  const remote = await loadAgentModels('codex', async (_provider, _force, machine) => {
    seenMachine = machine || ''
    return [{id: 'gpt-remote-1', name: 'GPT Remote 1'}]
  }, false, 'workspace')
  assert.equal(seenMachine, 'workspace')
  assert.equal(remote[0].id, 'gpt-remote-1')
  assert.equal(getModelCatalog('codex', 'workspace').models?.[0]?.id, 'gpt-remote-1')
  assert.equal(getModelCatalog('codex', 'windows').models, undefined)
  assert.equal(getModelCatalog('codex').models?.[0]?.id, 'gpt-6.2-sol')
  resetModelCatalog()
})

test('agy catalogs with multiple families group cleanly into GEMINI and CLAUDE sections', () => {
  const groups = groupModelOptions('agy', [
    {value: 'gemini-4-neon-high', label: 'Gemini Neon (High)'},
    {value: 'gemini-4-neon-medium', label: 'Gemini Neon (Medium)'},
    {value: 'gemini-4-carbon-high', label: 'Gemini Carbon (High)'},
    {value: 'gemini-helium-high', label: 'Gemini Helium (High)'},
    {value: 'gemini-4-hydrogen-high', label: 'Gemini Hydrogen (High)'},
    {value: 'claude-opus-5-5-high', label: 'Claude Opus 5.5 (High)'},
    {value: 'claude-sonnet-5-5-high', label: 'Claude Sonnet 5.5 (High)'},
  ])
  assert.deepEqual(groups.map(g => g.label), ['GEMINI', 'CLAUDE'])
  assert.equal(groups[0].items.length, 5)
  assert.equal(groups[1].items.length, 2)
})

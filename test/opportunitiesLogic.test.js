import { describe, expect, it } from 'vitest'
import {
  OPPORTUNITY_ACTIONS,
  canAfford,
  canStepUpAsset,
  computeOpportunityProjection,
  countOpportunities,
  getAssets,
  getAvailableActions,
  getGmOpponentIds,
  hasOpportunityOutcomes,
  stepDownComplication,
  stepUpAsset,
  toAssetsObject,
  toComplicationsObject
} from '../module/scripts/opportunitiesLogic.js'

const { NONE, STEP_DOWN_COMPLICATION, STEP_UP_ASSET } = OPPORTUNITY_ACTIONS

const challenge = overrides => ({
  type: 'test',
  initiatorId: null,
  responderIds: [],
  updatedAt: 0,
  interference: null,
  group: null,
  ...overrides
})

describe('countOpportunities', () => {
  it('counts one per natural 1', () => {
    expect(countOpportunities([{ faces: 8, result: 1 }, { faces: 6, result: 3 }, { faces: 4, result: 1 }])).toBe(2)
  })

  it('is 0 for no dice', () => {
    expect(countOpportunities(undefined)).toBe(0)
    expect(countOpportunities([])).toBe(0)
  })
})

describe('getGmOpponentIds', () => {
  it('is empty with no challenge', () => {
    expect(getGmOpponentIds(challenge({ type: null }))).toEqual([])
  })

  it('GM initiating a Test is opposed by every responder', () => {
    expect(getGmOpponentIds(challenge({ initiatorId: 'gm', responderIds: ['a', 'b'] }))).toEqual(['a', 'b'])
  })

  it('GM responding to a Test is opposed by the initiator', () => {
    expect(getGmOpponentIds(challenge({ initiatorId: 'a', responderIds: ['gm'] }))).toEqual(['a'])
  })

  it('GM in a Contest is opposed by the other side, either way round', () => {
    expect(getGmOpponentIds(challenge({ type: 'contest', initiatorId: 'gm', responderIds: ['a'] }))).toEqual(['a'])
    expect(getGmOpponentIds(challenge({ type: 'contest', initiatorId: 'a', responderIds: ['gm'] }))).toEqual(['a'])
  })

  it('GM interfering is opposed by the initiator', () => {
    expect(getGmOpponentIds(challenge({
      type: 'contest', initiatorId: 'a', responderIds: ['b'], interference: { interfererId: 'gm', startedAt: 1 }
    }))).toEqual(['a'])
  })

  it('a GM not in the challenge has no opponent', () => {
    expect(getGmOpponentIds(challenge({ initiatorId: 'a', responderIds: ['b'] }))).toEqual([])
  })

  it('GM duelling in a Group is opposed by the champion', () => {
    expect(getGmOpponentIds(challenge({
      type: 'group', group: { phase: 'dueling', participantIds: ['a', 'b', 'gm'], queue: ['gm', 'b'], championId: 'a' }
    }))).toEqual(['a'])
  })

  it('Group initiative has no direct opponent', () => {
    expect(getGmOpponentIds(challenge({
      type: 'group', group: { phase: 'initiative', participantIds: ['a', 'b', 'gm'], queue: [], championId: null }
    }))).toEqual([])
  })
})

describe('getAvailableActions', () => {
  it('only offers what the player has', () => {
    expect(getAvailableActions({ hasComplications: false, hasAssets: false })).toEqual([NONE])
    expect(getAvailableActions({ hasComplications: true, hasAssets: true })).toEqual([NONE, STEP_DOWN_COMPLICATION, STEP_UP_ASSET])
    expect(getAvailableActions({ hasComplications: false, hasAssets: true })).toEqual([NONE, STEP_UP_ASSET])
  })
})

describe('stepDownComplication', () => {
  it('steps the largest die down', () => {
    expect(stepDownComplication({ label: 'Hurt', dice: ['6', '10'] })).toEqual({ label: 'Hurt', dice: ['6', '8'] })
  })

  it('a lone d4 removes the complication', () => {
    expect(stepDownComplication({ label: 'Hurt', dice: ['4'] })).toBeNull()
  })

  it('a d4 among several dice is dropped, leaving the rest', () => {
    expect(stepDownComplication({ label: 'Hurt', dice: ['4', '4'] })).toEqual({ label: 'Hurt', dice: ['4'] })
  })
})

describe('Assets', () => {
  const asset = (value, temporaryValue = {}) => ({ label: 'Rope', value, temporaryValue })

  it('getAssets normalises the actor shape', () => {
    const actor = { system: { actorType: { assets: { 0: { label: 'Rope', dice: { value: { 0: '6' } } } } } } }
    expect(getAssets(actor)).toEqual([{ label: 'Rope', value: { 0: '6' }, temporaryValue: {} }])
  })

  it('steps the largest effective die up temporarily, leaving value alone', () => {
    expect(stepUpAsset(asset({ 0: '6', 1: '8' }))).toEqual(asset({ 0: '6', 1: '8' }, { 1: '10' }))
  })

  it('stacks on an existing temporary step', () => {
    expect(stepUpAsset(asset({ 0: '6' }, { 0: '8' }))).toEqual(asset({ 0: '6' }, { 0: '10' }))
  })

  it('a d12 (or diceless) Asset cannot step up', () => {
    expect(canStepUpAsset(asset({ 0: '12' }))).toBe(false)
    expect(canStepUpAsset(asset({ 0: '8' }, { 0: '12' }))).toBe(false)
    expect(canStepUpAsset(asset({}))).toBe(false)
    expect(canStepUpAsset(asset({ 0: '10' }))).toBe(true)
  })
})

describe('computeOpportunityProjection', () => {
  const complications = [{ label: 'Hurt', dice: ['8'] }, { label: 'Tired', dice: ['4'] }, { label: 'Lost', dice: ['6'] }]
  const assets = [{ label: 'Rope', value: { 0: '6' }, temporaryValue: {} }, { label: 'Sword', value: { 0: '10' }, temporaryValue: {} }]
  const project = rows => computeOpportunityProjection({ rows, complications, assets })

  it('costs nothing and changes nothing when every row is NONE or untargeted', () => {
    const projection = project([{ action: NONE, targetIndex: '' }, { action: STEP_DOWN_COMPLICATION, targetIndex: '' }])
    expect(projection.cost).toBe(0)
    expect(hasOpportunityOutcomes(projection)).toBe(false)
    expect(projection.complications.map(entry => entry.label)).toEqual(['Hurt', 'Tired', 'Lost'])
  })

  it('steps a complication down and an Asset up, one Plot Point each', () => {
    const projection = project([
      { action: STEP_DOWN_COMPLICATION, targetIndex: '0' },
      { action: STEP_UP_ASSET, targetIndex: '0' }
    ])

    expect(projection.cost).toBe(2)
    expect(projection.changedComplications).toEqual([{ label: 'Hurt', from: ['8'], to: ['6'] }])
    expect(projection.changedAssets).toEqual([{ label: 'Rope', from: ['6'], to: ['8'] }])
    expect(projection.assets[0].temporaryValue).toEqual({ 0: '8' })
  })

  it('removes a d4 complication and keeps the survivors\' source indexes', () => {
    const projection = project([{ action: STEP_DOWN_COMPLICATION, targetIndex: '1' }])

    expect(projection.removedComplications).toEqual(['Tired'])
    expect(projection.complications.map(entry => [entry.label, entry.sourceIndex])).toEqual([['Hurt', 0], ['Lost', 2]])
  })

  it('two rows on one complication step it twice; a row on an already-removed one is free', () => {
    const twice = project([
      { action: STEP_DOWN_COMPLICATION, targetIndex: '2' },
      { action: STEP_DOWN_COMPLICATION, targetIndex: '2' }
    ])
    expect(twice.cost).toBe(2)
    expect(twice.removedComplications).toEqual(['Lost'])

    const thrice = project([
      { action: STEP_DOWN_COMPLICATION, targetIndex: '2' },
      { action: STEP_DOWN_COMPLICATION, targetIndex: '2' },
      { action: STEP_DOWN_COMPLICATION, targetIndex: '2' }
    ])
    expect(thrice.cost).toBe(2)
  })

  it('a second step up past d12 is free and does nothing', () => {
    const projection = project([
      { action: STEP_UP_ASSET, targetIndex: '1' },
      { action: STEP_UP_ASSET, targetIndex: '1' }
    ])
    expect(projection.cost).toBe(1)
    expect(projection.changedAssets).toEqual([{ label: 'Sword', from: ['10'], to: ['12'] }])
  })
})

describe('canAfford', () => {
  it('compares cost to available Plot Points', () => {
    expect(canAfford(2, 2)).toBe(true)
    expect(canAfford(2, 1)).toBe(false)
    expect(canAfford(0, undefined)).toBe(true)
  })
})

describe('write-back shapes', () => {
  it('toComplicationsObject reindexes past removed entries and keeps untouched fields', () => {
    const existing = {
      0: { label: 'Hurt', hidden: true, dice: { value: { 0: '8' }, temporaryValue: { 0: '10' } } },
      1: { label: 'Tired', dice: { value: { 0: '4' } } },
      2: { label: 'Lost', description: 'x', dice: { value: { 0: '6' } } }
    }
    const projection = computeOpportunityProjection({
      rows: [{ action: STEP_DOWN_COMPLICATION, targetIndex: '0' }, { action: STEP_DOWN_COMPLICATION, targetIndex: '1' }],
      complications: [{ label: 'Hurt', dice: ['8'] }, { label: 'Tired', dice: ['4'] }, { label: 'Lost', dice: ['6'] }],
      assets: []
    })

    expect(toComplicationsObject(existing, projection.complications)).toEqual({
      0: { label: 'Hurt', hidden: true, dice: { value: { 0: '6' } } },
      1: { label: 'Lost', description: 'x', dice: { value: { 0: '6' } } }
    })
  })

  it('toAssetsObject only rewrites changed Assets\' temporaryValue', () => {
    const existing = {
      0: { label: 'Rope', description: 'y', dice: { value: { 0: '6' } } },
      1: { label: 'Sword', dice: { value: { 0: '10' } } }
    }
    const projected = [
      { label: 'Rope', value: { 0: '6' }, temporaryValue: { 0: '8' }, changed: true },
      { label: 'Sword', value: { 0: '10' }, temporaryValue: {}, changed: false }
    ]

    expect(toAssetsObject(existing, projected)).toEqual({
      0: { label: 'Rope', description: 'y', dice: { value: { 0: '6' }, temporaryValue: { 0: '8' } } },
      1: existing[1]
    })
  })
})

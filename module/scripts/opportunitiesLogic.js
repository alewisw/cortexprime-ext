// Pure decision logic for the Opportunity dialog — the player-side mirror of Hitches. When the GM
// rolls a natural 1 during a challenge, the GM's direct opponent may spend a Plot Point per 1 to
// either permanently step down one of their complications or step up one of their Assets for the
// rest of the scene (a temporary step, stored in dice.temporaryValue like any other). Kept free of
// Foundry globals so it's unit-testable; the flag hand-off, actor writes and the dialog itself
// live in opportunities.js / OpportunityDialog.js.
//
// Complications use the same normalized { label, dice: ['6', '8'] } shape as hitchesLogic.js.
// Assets keep their raw { value, temporaryValue } maps, since a temporary step is expressed
// against those directly (computeSteppedTemporaryValue).
import { getBeatTargetIdFor } from './rollToBeat.js'
import { isHitch, toDiceObject } from './hitchesLogic.js'
import { computeSteppedTemporaryValue, getEffectiveDiceMap, stepFaceDown } from './traitDiceTemporary.js'

export const OPPORTUNITY_ACTIONS = {
  NONE: 'none',
  STEP_DOWN_COMPLICATION: 'step-down-complication',
  STEP_UP_ASSET: 'step-up-asset'
}

const CHALLENGE_TYPES = ['test', 'contest', 'group']
const MIN_DIE = '4'
const MAX_DIE = '12'

// One Opportunity per natural 1 the GM rolled.
export const countOpportunities = dice => (dice ?? []).filter(isHitch).length

// Who the GM's roll was directly opposed by, for a challenge snapshot taken BEFORE that roll
// advanced it. As initiator of a Test/Contest the GM is opposed by every responder; as a
// responder, interferer or group duelist the GM is shooting at one target (getBeatTargetIdFor).
// A group's initiative phase has no direct opponent at all. Only players can buy an Opportunity,
// so the GM's own id never comes back.
export const getGmOpponentIds = challenge => {
  if (!CHALLENGE_TYPES.includes(challenge?.type)) return []

  const ids = challenge.type !== 'group' && challenge.initiatorId === 'gm' && !challenge.interference
    ? (challenge.responderIds ?? [])
    : [getBeatTargetIdFor(challenge, 'gm')]

  return [...new Set(ids)].filter(id => id && id !== 'gm')
}

export const getAssets = actor =>
  Object.values(actor.system.actorType?.assets ?? {}).map(asset => ({
    label: asset.label,
    value: asset.dice?.value ?? {},
    temporaryValue: asset.dice?.temporaryValue ?? {}
  }))

// [[key, face], ...] -> the key holding the largest face, or undefined for no dice. A trait is
// represented by its largest die, so that's the one either step acts on.
const largestKey = entries => entries
  .map(([key, face]) => ({ key, size: parseInt(face, 10) }))
  .filter(entry => entry.size > 0)
  .sort((a, b) => b.size - a.size)[0]?.key

export const getEffectiveAssetFaces = asset => Object.values(getEffectiveDiceMap(asset.value, asset.temporaryValue)).map(String)

// An Asset already at d12 (or with no dice) has nowhere to step up to.
export const canStepUpAsset = asset => {
  const faces = getEffectiveAssetFaces(asset)
  const key = largestKey(Object.entries(faces))

  return key !== undefined && faces[key] !== MAX_DIE
}

export const stepUpAsset = asset => {
  const effective = getEffectiveDiceMap(asset.value, asset.temporaryValue)
  const key = largestKey(Object.entries(effective))

  if (key === undefined || effective[key] === MAX_DIE) return asset

  return { ...asset, temporaryValue: computeSteppedTemporaryValue(asset.value, asset.temporaryValue, key, 'up') }
}

// Steps the complication's largest die down permanently. A d4 can't step lower, so it leaves the
// complication entirely; once no dice are left the complication itself is gone (null).
export const stepDownComplication = complication => {
  const key = largestKey(Object.entries(complication.dice))

  if (key === undefined) return null

  const index = parseInt(key, 10)
  const dice = complication.dice[index] === MIN_DIE
    ? complication.dice.filter((_, i) => i !== index)
    : complication.dice.map((face, i) => i === index ? stepFaceDown(face) : face)

  return dice.length ? { ...complication, dice } : null
}

export const getAvailableActions = ({ hasComplications, hasAssets }) => [
  OPPORTUNITY_ACTIONS.NONE,
  ...(hasComplications ? [OPPORTUNITY_ACTIONS.STEP_DOWN_COMPLICATION] : []),
  ...(hasAssets ? [OPPORTUNITY_ACTIONS.STEP_UP_ASSET] : [])
]

// Applies every row in order against the player's current complications and Assets. A row only
// costs a Plot Point when it actually changed something — e.g. a second row stepping down a
// complication the first already removed, or stepping up an Asset another row already took to
// d12, is free because it does nothing.
export const computeOpportunityProjection = ({ rows, complications, assets }) => {
  const complicationState = complications.map((complication, sourceIndex) => ({
    ...complication,
    dice: [...complication.dice],
    sourceIndex,
    removed: false,
    changed: false
  }))
  const assetState = assets.map(asset => ({ ...asset, temporaryValue: { ...asset.temporaryValue }, changed: false }))

  const cost = rows.reduce((acc, row) => {
    const index = parseInt(row.targetIndex, 10)

    if (row.action === OPPORTUNITY_ACTIONS.STEP_DOWN_COMPLICATION) {
      const target = complicationState[index]

      if (!target || target.removed) return acc

      const stepped = stepDownComplication(target)

      complicationState[index] = stepped
        ? { ...target, dice: stepped.dice, changed: true }
        : { ...target, removed: true }

      return acc + 1
    }

    if (row.action === OPPORTUNITY_ACTIONS.STEP_UP_ASSET) {
      const target = assetState[index]

      if (!target || !canStepUpAsset(target)) return acc

      assetState[index] = { ...stepUpAsset(target), changed: true }

      return acc + 1
    }

    return acc
  }, 0)

  return {
    cost,
    // Written back to the actor: survivors only, each still carrying the index it came from so
    // the untouched fields (hidden, description...) are read off the right original entry.
    complications: complicationState.filter(entry => !entry.removed),
    changedComplications: complicationState
      .filter(entry => entry.changed && !entry.removed)
      .map(entry => ({ label: entry.label, from: complications[entry.sourceIndex].dice, to: entry.dice })),
    removedComplications: complicationState.filter(entry => entry.removed).map(entry => entry.label),
    assets: assetState,
    changedAssets: assetState
      .map((entry, index) => ({ entry, index }))
      .filter(({ entry }) => entry.changed)
      .map(({ entry, index }) => ({
        label: entry.label,
        from: getEffectiveAssetFaces(assets[index]),
        to: getEffectiveAssetFaces(entry)
      }))
  }
}

export const hasOpportunityOutcomes = projection => projection.cost > 0

export const canAfford = (cost, plotPoints) => cost <= (parseInt(plotPoints, 10) || 0)

// Rebuilds the complications object from the projection, reindexed past any removed entry,
// preserving every field this dialog doesn't touch. A changed complication's temporaryValue is
// dropped — it was keyed to dice that no longer exist in that shape.
export const toComplicationsObject = (existingComplications, projectedComplications) => {
  const existing = Object.values(existingComplications ?? {})

  return projectedComplications.reduce((acc, complication, index) => {
    const source = existing[complication.sourceIndex] ?? {}
    const { temporaryValue, ...dice } = source.dice ?? {}

    return {
      ...acc,
      [index]: {
        ...source,
        dice: complication.changed
          ? { ...dice, value: toDiceObject(complication.dice) }
          : source.dice
      }
    }
  }, {})
}

// Rebuilds the assets object with each projected Asset's temporaryValue, every other field as-is.
export const toAssetsObject = (existingAssets, projectedAssets) => {
  const existing = Object.values(existingAssets ?? {})

  return existing.reduce((acc, source, index) => ({
    ...acc,
    [index]: projectedAssets[index]?.changed
      ? { ...source, dice: { ...source.dice, temporaryValue: projectedAssets[index].temporaryValue } }
      : source
  }), {})
}

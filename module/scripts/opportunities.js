// Foundry integration for the Opportunity dialog — the player-side mirror of Hitches. When the GM
// rolls a natural 1 during an active challenge, the GM's direct opponent(s) get a dialog offering,
// per 1 rolled, to spend a Plot Point stepping down one of their complications (permanently) or
// stepping up one of their Assets (temporarily, for the rest of the scene). All the decisions live
// in the pure opportunitiesLogic.js.
//
// Split across clients the same way as Paradox (module/mage/paradox.js): only the GM's client can
// read the challenge as it stood when the GM rolled (before rollToBeat.js advances it), so it
// decides who gets an Opportunity and hands it over on a `pendingOpportunity` flag on each
// opponent's actor. The player's client opens the dialog and writes to its own actor.
import { localizer, onSettingChanged, showPlotPointSpendAnimation } from './foundryHelpers.js'
import { getActiveChallenge } from './rollToBeat.js'
import { replaceAt } from './documentUpdateLogic.js'
import { countOpportunities, getGmOpponentIds, toAssetsObject, toComplicationsObject } from './opportunitiesLogic.js'

const NS = 'cortexprime-ext'
const FLAG = 'pendingOpportunity'

// ---- GM side: decide and hand over ----

// lastGmRoll is rewritten with the same rolledAt (e.g. a Contest effect-die step-down), so the
// most recent roll already handled is tracked to fire exactly once per roll.
let handledGmRoll = 0

const onGmRollRecorded = async setting => {
  if (setting.key !== `${NS}.lastGmRoll`) return
  if (game.user !== game.users.activeGM) return

  // Read synchronously, before rollToBeat.js's handler for this same hook advances or clears the
  // challenge — once advanced, the GM's opponent can no longer be worked out.
  const challenge = getActiveChallenge()
  const record = game.settings.get(NS, 'lastGmRoll')

  if (!record?.rolledAt || record.rolledAt === handledGmRoll) return

  handledGmRoll = record.rolledAt

  const count = countOpportunities(record.dice)

  if (!count) return

  for (const actorId of getGmOpponentIds(challenge)) {
    const actor = game.actors.get(actorId)

    if (!actor) continue

    try {
      await actor.setFlag(NS, FLAG, { rolledAt: record.rolledAt, count, dice: record.dice })
    } catch (error) {
      console.warn('CP | Opportunity: could not hand over to', actor.name, error)
    }
  }
}

// ---- Player side: show and apply ----

const handledOpportunities = {}

const onPendingOpportunity = async (actor, data) => {
  if (!foundry.utils.hasProperty(data, `flags.${NS}.${FLAG}`)) return
  if (game.user.isGM || actor.id !== game.user.character?.id) return

  // Off the actor, not out of `data` — that's the update diff, which drops any key that didn't
  // change (two GM rolls with the same number of 1s would arrive without `count`).
  const pending = actor.getFlag(NS, FLAG)

  if (!pending?.rolledAt || !pending.count) return
  if (handledOpportunities[actor.id] === pending.rolledAt) return

  handledOpportunities[actor.id] = pending.rolledAt

  // Lazily imported for the same reasons as HitchesDialog/ParadoxDialog: the dialog imports this
  // module back, and its base class can't be evaluated where the Foundry globals are absent.
  const { OpportunityDialog } = await import('../applications/OpportunityDialog.js')

  new OpportunityDialog({ actor, pending }).render(true)
}

export const applyOpportunityOutcomes = async ({ actor, projection, summaryHtml }) => {
  await actor.changePpBy(-projection.cost, false, localizer('OpportunityPlotPointReason'))
  showPlotPointSpendAnimation(projection.cost)

  const actorType = actor.system.actorType ?? {}

  if (projection.changedComplications.length || projection.removedComplications.length) {
    await actor.update(replaceAt('system.actorType', {
      complications: toComplicationsObject(actorType.complications, projection.complications)
    }))
  }

  if (projection.changedAssets.length) {
    await actor.update(replaceAt('system.actorType', {
      assets: toAssetsObject(actorType.assets, projection.assets)
    }))
  }

  if (summaryHtml) await ChatMessage.create({ content: summaryHtml })
}

export const registerOpportunities = () => {
  onSettingChanged(onGmRollRecorded)
  Hooks.on('updateActor', onPendingOpportunity)
}

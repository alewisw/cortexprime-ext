import { test, expect } from '@playwright/test'
import { openAs } from './foundry.js'
import { openTray, buildUniformPool, clearPool, clearRollRecord, rollExactly, seedRollRecord } from './helpers/dicePool.js'
import { setChallengeType, setInitiator, checkResponder, challengeIdFor, getActiveChallenge, anyRollButtonEnabled, allRollButtonsDisabled } from './helpers/challenge.js'
import {
  awaitSetting,
  clearChallenge,
  enableTestMode,
  getRollRecord,
  requireActiveGM,
  restoreSettings,
  snapshotSettings
} from './helpers/world.js'

// Undo Roll had no E2E coverage: rollUndoLogic.js decides WHETHER a roll may be undone and what
// the challenge becomes afterwards, but nothing tested the half that matters to a table — that
// the button is injected onto the right card on the GM's client only, and that using it actually
// puts the player back in a position to roll again.
//
// Uses PlaywrightPlayer2 / Cameron James.

const PLAYER2_ACTOR = 'Cameron James'
const WRITES = ['activeChallenge', 'lastGmRoll', 'testModeSelectDiceValues', 'rollUndoSnapshots']

// Two logins plus a real roll through the picker; the 180s default is not enough.
test.setTimeout(360_000)

test('the GM can undo a player\'s roll from its chat card, restoring the challenge and freeing them to roll again', async ({ browser }) => {
  const gm = await openAs(browser, 'gm')
  const player2 = await openAs(browser, 'player2')

  // The dialog / card refresh under test runs on Foundry's elected active GM only.
  const notActiveGM = await requireActiveGM(gm.page)

  if (notActiveGM) {
    await gm.context.close()
    await player2.context.close()
    test.skip(true, notActiveGM)
  }

  const before = await snapshotSettings(gm.page, WRITES)

  try {
    await clearChallenge(gm.page)
    await clearRollRecord(gm.page)
    await clearRollRecord(gm.page, PLAYER2_ACTOR)
    await enableTestMode(gm.page)
    // World settings reach the other sessions over a socket, and the picker reads this one when
    // it opens — roll before it lands and the dice come out random.
    await awaitSetting(player2.page, 'testModeSelectDiceValues', true)

    await openTray(gm.page)
    await openTray(player2.page)

    const gmId = await challengeIdFor(gm.page, 'gm')
    const player2Id = await challengeIdFor(gm.page, 'player2')

    await setChallengeType(gm.page, 'test')
    await setInitiator(gm.page, gmId)
    await checkResponder(gm.page, player2Id)

    await seedRollRecord(gm.page, { total: 20, effectDice: [8] })

    // The roll buttons are only rendered once the pool has dice in it, so build it before
    // asking whether they are enabled.
    await buildUniformPool(player2.page, { count: 3, face: 6, prefix: 'P2 Die' })
    await expect.poll(() => anyRollButtonEnabled(player2.page)).toBe(true)

    // A real roll, so the whole snapshot pipeline runs: the roll writes lastRoll, the GM
    // client's updateActor listener stores the pre-roll challenge under rollUndoSnapshots.
    await rollExactly(player2.page, [3, 2, 2])

    await expect.poll(() => getRollRecord(gm.page, PLAYER2_ACTOR).then(r => r?.rolledAt ?? 0))
      .toBeGreaterThan(0)

    // They were the only responder, so answering ends the Test outright.
    await expect.poll(() => getActiveChallenge(gm.page).then(c => c?.type ?? null)).toBeNull()

    // The snapshot is what makes the roll undoable at all.
    const snapshots = await gm.page.evaluate(() =>
      window.game.settings.get('cortexprime-ext', 'rollUndoSnapshots')
    )
    expect(snapshots[player2Id]).toBeTruthy()

    // The button is injected onto the roll's own card, and only for the GM.
    const undo = gm.page.locator('.undo-roll')
    await expect(undo).toHaveCount(1, { timeout: 15_000 })
    await expect(player2.page.locator('.undo-roll')).toHaveCount(0)

    const cardsBefore = await gm.page.evaluate(() => window.game.messages.contents.length)

    await expect(undo).toBeVisible()

    // dispatchEvent rather than click(): undoing DELETES the card the button lives on, so the
    // node detaches while Playwright is still in its actionability/retry loop and it then waits
    // forever for an element that no longer exists. The visibility assertion above keeps the
    // "a GM can actually see and press this" guarantee; dispatching just skips the retry race.
    await undo.dispatchEvent('click')

    // The challenge comes back with that responder re-added — computeUndoChallenge restores a
    // cleared Test with only the undone responder in it.
    await expect.poll(() => getActiveChallenge(gm.page).then(c => c?.type ?? null)).toBe('test')

    const restored = await getActiveChallenge(gm.page)
    expect(restored.initiatorId).toBe(gmId)
    expect(restored.responderIds).toContain(player2Id)

    // The roll record is blanked — a rolledAt of 0 is what makes every downstream reactor skip
    // it, so the player counts as not having rolled this round.
    await expect.poll(() => getRollRecord(gm.page, PLAYER2_ACTOR).then(r => r?.rolledAt ?? 0)).toBe(0)

    // The card is gone, replaced by a notice, and the button with it.
    await expect(gm.page.locator('.undo-roll')).toHaveCount(0)
    expect(await gm.page.evaluate(() => window.game.messages.contents.length))
      .toBeLessThanOrEqual(cardsBefore)

    // And the player can roll again: their tray re-enables live, with no reload.
    await openTray(player2.page)
    await buildUniformPool(player2.page, { count: 3, face: 6, prefix: 'P2 Die' })
    await expect.poll(() => allRollButtonsDisabled(player2.page)).toBe(false)
  } finally {
    await clearChallenge(gm.page)
    await clearRollRecord(gm.page)
    await clearRollRecord(gm.page, PLAYER2_ACTOR)
    await clearPool(player2.page)
    await restoreSettings(gm.page, before)

    await gm.context.close()
    await player2.context.close()
  }
})

// The one thing the undo DOES reverse beyond the challenge: the roll's own automatic effects
// (record.autoEffects). A challenged trait's step-down and a hindered trait's Plot Point both fire
// with no GM confirmation, so without this the re-roll the undo exists for would apply them twice.
// The pool is seeded straight onto the player's flag - the sheet controls that build it have
// their own coverage in actor-sheet.spec.js; this is about rollDice.js and rollUndo.js.
test('undoing a roll takes back a Challenge step-down and a Hinder Plot Point', async ({ browser }) => {
  const gm = await openAs(browser, 'gm')
  const player2 = await openAs(browser, 'player2')

  const notActiveGM = await requireActiveGM(gm.page)

  if (notActiveGM) {
    await gm.context.close()
    await player2.context.close()
    test.skip(true, notActiveGM)
  }

  // Any top-level Trait with a die will do - the step-down only needs the entry's actorId and
  // traitPath, and the roller (player2) owning the actor.
  const target = await gm.page.evaluate(name => {
    const actor = window.game.actors.getName(name)
    for (const [setIndex, traitSet] of Object.entries(actor?.system.actorType?.traitSets ?? {})) {
      for (const [traitIndex, trait] of Object.entries(traitSet.traits ?? {})) {
        if (trait?.dice?.value?.[0]) {
          return { actorId: actor.id, dicePath: `system.actorType.traitSets.${setIndex}.traits.${traitIndex}.dice` }
        }
      }
    }
    return null
  }, PLAYER2_ACTOR)
  test.skip(target === null, `${PLAYER2_ACTOR} has no Trait with a die`)

  const { actorId, dicePath } = target
  const diceBefore = await gm.page.evaluate(({ id, path }) => window.foundry.utils.getProperty(window.game.actors.get(id), path), { id: actorId, path: dicePath })
  const ppBefore = await gm.page.evaluate(id => window.game.actors.get(id).system.pp?.value ?? 0, actorId)
  const before = await snapshotSettings(gm.page, WRITES)

  const readActor = () => gm.page.evaluate(({ id, path }) => {
    const actor = window.game.actors.get(id)
    return {
      temporaryValue: window.foundry.utils.getProperty(actor, `${path}.temporaryValue`) ?? {},
      pp: actor.system.pp?.value ?? 0
    }
  }, { id: actorId, path: dicePath })

  try {
    await clearChallenge(gm.page)
    await clearRollRecord(gm.page)
    await clearRollRecord(gm.page, PLAYER2_ACTOR)
    await enableTestMode(gm.page)
    await awaitSetting(player2.page, 'testModeSelectDiceValues', true)

    // A known d8 with no temporary step, and Plot Points to give back.
    await gm.page.evaluate(async ({ id, path }) => {
      await window.game.actors.get(id).update({ [`${path}.==value`]: { 0: '8' }, [`${path}.==temporaryValue`]: {}, 'system.pp.value': 2 })
    }, { id: actorId, path: dicePath })

    await openTray(gm.page)

    const gmId = await challengeIdFor(gm.page, 'gm')
    const player2Id = await challengeIdFor(gm.page, 'player2')

    // A Test, so the Hinder Plot Point is actually awarded (getHinderRewards).
    await setChallengeType(gm.page, 'test')
    await setInitiator(gm.page, gmId)
    await checkResponder(gm.page, player2Id)
    await seedRollRecord(gm.page, { total: 20, effectDice: [8] })

    await player2.page.evaluate(async ({ id, path, source }) => {
      await window.game.user.setFlag('cortexprime-ext', 'dicePool', {
        customAdd: { label: '', value: { 0: '8' } },
        spendPlotPointForExtraDie: false,
        pool: {
          [source]: {
            0: { label: 'Challenged', value: { 0: '8', 1: '8', 2: '8' }, traitPath: path, traitSetId: null, hindered: false, challenged: true, actorId: id },
            1: { label: 'Hindered', value: { 0: '4' }, traitPath: null, traitSetId: null, hindered: true, challenged: false, actorId: id }
          }
        }
      })
    }, { id: actorId, path: dicePath, source: PLAYER2_ACTOR })

    await openTray(player2.page)
    await player2.page.evaluate(() => window.game.cortexprime.UserDicePool.render(true))
    await expect.poll(() => anyRollButtonEnabled(player2.page)).toBe(true)

    await rollExactly(player2.page, [3, 2, 2, 2])

    // Both automatic effects landed: d8 -> d6 temporarily, and one Plot Point for the hinder.
    await expect.poll(readActor).toEqual({ temporaryValue: { 0: '6' }, pp: 3 })

    const undo = gm.page.locator('.undo-roll')
    await expect(undo).toHaveCount(1, { timeout: 15_000 })
    await expect(undo).toBeVisible()
    // dispatchEvent: the click deletes the card under it - see the test above.
    await undo.dispatchEvent('click')

    await expect.poll(() => getRollRecord(gm.page, PLAYER2_ACTOR).then(r => r?.rolledAt ?? 0)).toBe(0)
    await expect.poll(readActor).toEqual({ temporaryValue: {}, pp: 2 })

    // The blanked record carries no autoEffects, so nothing could be reversed a second time.
    expect((await getRollRecord(gm.page, PLAYER2_ACTOR)).autoEffects ?? null).toBeNull()
  } finally {
    await clearChallenge(gm.page)
    await clearRollRecord(gm.page)
    await clearRollRecord(gm.page, PLAYER2_ACTOR)
    await clearPool(player2.page)
    await gm.page.evaluate(async ({ id, path, dice, pp }) => {
      await window.game.actors.get(id).update({ [`${path.replace(/\.dice$/, '')}.==dice`]: dice, 'system.pp.value': pp })
    }, { id: actorId, path: dicePath, dice: diceBefore, pp: ppBefore })
    await restoreSettings(gm.page, before)

    await gm.context.close()
    await player2.context.close()
  }
})

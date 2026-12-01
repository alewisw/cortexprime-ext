import { test, expect } from '@playwright/test'
import { openAs } from './foundry.js'
import { TRAY, clearRollRecord, openTray } from './helpers/dicePool.js'
import { setChallengeType, setInitiator, checkResponder, challengeIdFor } from './helpers/challenge.js'
import { clearChallenge, requireActiveGM, restoreSettings, snapshotSettings } from './helpers/world.js'
import { getActorPath, updateActor } from './helpers/sheet.js'

// The Opportunity dialog (opportunities.js, OpportunityDialog.js): a natural 1 in the GM's roll
// during a challenge hands the GM's direct opponent a dialog on THEIR client, one row per 1, to buy
// a complication step-down or a temporary Asset step-up with Plot Points. The GM watches it via
// Player Prompts. opportunitiesLogic.js covers the maths; this covers the hand-off and the writes.
//
// The GM's roll is written straight to lastGmRoll rather than rolled: the GM-side handler reacts
// to that setting, and seeding it keeps the test about the Opportunity rather than the picker.

const PLAYER2_ACTOR = 'Cameron James'
const COMPLICATIONS = 'system.actorType.complications'
const ASSETS = 'system.actorType.assets'
const PP = 'system.pp.value'
const DIALOG = '[id^="opportunity-dialog-"]'

const WRITES = ['activeChallenge', 'lastGmRoll']

const seedGmRoll = (page, dice) => page.evaluate(async dice => {
  await window.game.settings.set('cortexprime-ext', 'lastGmRoll', {
    total: 7, effectDice: [8], won: null, rolledAt: Date.now(), dice, poolEntries: [], autoEffects: null
  })
}, dice)

test('a GM\'s 1 opens the Opportunity dialog on the opponent\'s client, mirrored to the GM, and Confirm spends Plot Points on the picks', async ({ browser }) => {
  const gm = await openAs(browser, 'gm')
  const player2 = await openAs(browser, 'player2')

  const notActiveGM = await requireActiveGM(gm.page)

  if (notActiveGM) {
    await gm.context.close()
    await player2.context.close()
    test.skip(true, notActiveGM)
  }

  const before = await snapshotSettings(gm.page, WRITES)
  const complicationsBefore = await getActorPath(gm.page, PLAYER2_ACTOR, COMPLICATIONS)
  const assetsBefore = await getActorPath(gm.page, PLAYER2_ACTOR, ASSETS)
  const ppBefore = await getActorPath(gm.page, PLAYER2_ACTOR, PP)

  try {
    await clearChallenge(gm.page)
    await clearRollRecord(gm.page)
    await clearRollRecord(gm.page, PLAYER2_ACTOR)

    await updateActor(gm.page, PLAYER2_ACTOR, {
      'system.actorType.-=complications': null,
      'system.actorType.-=assets': null
    })
    await updateActor(gm.page, PLAYER2_ACTOR, {
      [COMPLICATIONS]: { 0: { label: 'Opp Complication', dice: { value: { 0: '8' } } } },
      [ASSETS]: { 0: { label: 'Opp Asset', dice: { value: { 0: '6' } } } },
      [PP]: 2
    })

    await openTray(gm.page)

    const gmId = await challengeIdFor(gm.page, 'gm')
    const player2Id = await challengeIdFor(gm.page, 'player2')

    await setChallengeType(gm.page, 'test')
    await setInitiator(gm.page, gmId)
    await checkResponder(gm.page, player2Id)

    // Two 1s -> two rows.
    await seedGmRoll(gm.page, [{ faces: 8, result: 1 }, { faces: 6, result: 4 }, { faces: 10, result: 1 }])

    // The dialog belongs to the opponent's client alone.
    const dialog = player2.page.locator(DIALOG)
    await expect(dialog).toBeVisible({ timeout: 15_000 })
    await expect(gm.page.locator(DIALOG)).toHaveCount(0)

    const rows = dialog.locator('.opportunity-row')
    await expect(rows).toHaveCount(2)

    await rows.nth(0).locator('select.opportunity-action').selectOption('step-down-complication')
    await rows.nth(0).locator('select.opportunity-complication-select').selectOption('0')
    await rows.nth(1).locator('select.opportunity-action').selectOption('step-up-asset')
    await rows.nth(1).locator('select.opportunity-asset-select').selectOption('0')

    await expect(dialog.locator('.opportunity-cost')).toContainText('2 / 2')

    // The GM sees the prompt in Player Prompts while it's open.
    const promptRow = gm.page.locator(`${TRAY} .player-prompt-row`).filter({ hasText: PLAYER2_ACTOR }).filter({ hasText: 'Opportunity' })
    await expect(promptRow).toHaveCount(1, { timeout: 15_000 })

    // Nothing written before Confirm.
    expect(await getActorPath(gm.page, PLAYER2_ACTOR, PP)).toBe(2)

    await dialog.locator('.opportunity-confirm').click()
    await expect(dialog).toBeHidden({ timeout: 15_000 })

    await expect.poll(() => getActorPath(gm.page, PLAYER2_ACTOR, PP)).toBe(0)
    await expect
      .poll(async () => Object.values((await getActorPath(gm.page, PLAYER2_ACTOR, COMPLICATIONS))?.[0]?.dice?.value ?? {}))
      .toEqual(['6'])

    const assets = await getActorPath(gm.page, PLAYER2_ACTOR, ASSETS)
    // Temporary: the actual value is untouched, the step lives in temporaryValue.
    expect(assets[0].dice.value).toEqual({ 0: '6' })
    expect(assets[0].dice.temporaryValue).toEqual({ 0: '8' })

    await expect(promptRow).toHaveCount(0, { timeout: 15_000 })
  } finally {
    await updateActor(gm.page, PLAYER2_ACTOR, {
      'system.actorType.-=complications': null,
      'system.actorType.-=assets': null
    })
    await updateActor(gm.page, PLAYER2_ACTOR, {
      [COMPLICATIONS]: complicationsBefore ?? {},
      [ASSETS]: assetsBefore ?? {},
      [PP]: ppBefore ?? 1
    })

    await clearChallenge(gm.page)
    await clearRollRecord(gm.page)
    await clearRollRecord(gm.page, PLAYER2_ACTOR)
    await restoreSettings(gm.page, before)

    await gm.context.close()
    await player2.context.close()
  }
})

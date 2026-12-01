import { test, expect } from '@playwright/test'
import { openAs } from './foundry.js'
import { SHEET, openActorSheet, closeAllSheets, getActorPath, updateActor } from './helpers/sheet.js'
import { clearPool, getPool, openTray, rollExactly } from './helpers/dicePool.js'
import { enableTestMode, setSetting, snapshotSettings, restoreSettings } from './helpers/world.js'
import { confirmYes } from './helpers/dialog.js'
import { closeOpenApps } from './helpers/apps.js'

const ACTOR = 'Amanda Singh'

/**
 * Index of the first trait set on the rendered sheet that actually offers
 * poolable traits, read off its own trait-set-edit button so the index
 * always matches the actor data path. Returns null when none do.
 */
async function findPoolableTraitSetIndex(sheet) {
  return sheet.evaluate(root => {
    for (const block of root.querySelectorAll('.column-item')) {
      if (!block.querySelector('.add-to-pool')) continue

      const edit = block.querySelector('button.trait-set-edit[data-trait-set]')
      if (edit) return edit.dataset.traitSet
    }

    return null
  })
}

const blockFor = (page, index) =>
  page.locator(`${SHEET} .column-item`).filter({
    has: page.locator(`button.trait-set-edit[data-trait-set="${index}"]`)
  })

// The trait-set "shutdown" toggle is the actor sheet's most consequential
// control: it doesn't just grey a trait set out, it strips the add-to-pool
// affordance so those traits can no longer be rolled with. That
// class-and-behaviour pairing is exactly what a unit test can't see.

test('shutting down a trait set dims it and makes its traits unpoolable', async ({ browser }) => {
  const gm = await openAs(browser, 'gm')

  const sheet = await openActorSheet(gm.page, ACTOR)

  // Not every trait set has poolable traits (Distinctions, for instance,
  // may carry only descriptive text), so find one that actually does
  // rather than assuming an index.
  const index = await findPoolableTraitSetIndex(sheet)
  test.skip(index === null, `${ACTOR} has no trait set with poolable traits`)

  const path = `system.actorType.traitSets.${index}.shutdown`
  const before = await getActorPath(gm.page, ACTOR, path)

  try {
    const setBlock = blockFor(gm.page, index)
    await expect(setBlock.locator('.add-to-pool').first()).toHaveCount(1)

    // Shut it down through the sheet's own edit view.
    await sheet.locator(`button.trait-set-edit[data-trait-set="${index}"]`).click()
    await sheet.locator('button.toggle-item.shutdown-toggle').first().click()

    await expect
      .poll(() => getActorPath(gm.page, ACTOR, path))
      .toBe(true)

    await sheet.locator('button.close-trait-set-edit').click()

    // Now the set reads as shut down and offers nothing to the pool.
    const shutBlock = blockFor(gm.page, index)
    await expect(shutBlock.locator('.shutdown').first()).toHaveCount(1)
    await expect(shutBlock.locator('.add-to-pool')).toHaveCount(0)
  } finally {
    await updateActor(gm.page, ACTOR, { [path]: before ?? false })
    await closeAllSheets(gm.page)
    await gm.context.close()
  }
})

test('a GM shutting down a trait set re-renders the owning player\'s open sheet', async ({ browser }) => {
  const gm = await openAs(browser, 'gm')
  const player1 = await openAs(browser, 'player1')

  const isOwner = await player1.page.evaluate(() => !!window.game.user.character?.isOwner)
  test.skip(!isOwner, 'PlaywrightPlayer1 does not own their assigned character')

  const playerSheet = await openActorSheet(player1.page, ACTOR)

  const index = await findPoolableTraitSetIndex(playerSheet)
  test.skip(index === null, `${ACTOR} has no trait set with poolable traits`)

  const path = `system.actorType.traitSets.${index}.shutdown`
  const before = await getActorPath(gm.page, ACTOR, path)

  try {
    const block = blockFor(player1.page, index)
    await expect(block.locator('.add-to-pool').first()).toHaveCount(1)

    // GM shuts it down from their own client — Foundry's updateActor
    // propagation should redraw the player's already-open sheet.
    await updateActor(gm.page, ACTOR, { [path]: true })

    await expect(block.locator('.add-to-pool')).toHaveCount(0)
  } finally {
    await updateActor(gm.page, ACTOR, { [path]: before ?? false })
    await closeAllSheets(player1.page)

    await gm.context.close()
    await player1.context.close()
  }
})

test('additional tabs configured for an actor type render on the sheet', async ({ browser }) => {
  const gm = await openAs(browser, 'gm')

  const tabs = Object.values(await getActorPath(gm.page, ACTOR, 'system.actorType.additionalTabs') ?? {})
  test.skip(tabs.length === 0, `${ACTOR}'s actor type has no additional tabs configured`)

  try {
    const sheet = await openActorSheet(gm.page, ACTOR)

    // The default Traits tab plus one per configured additional tab. The GM sees owner-only
    // tabs too, so every configured tab counts.
    await expect(sheet.locator('nav.sheet-tabs a.item')).toHaveCount(tabs.length + 1)

    // Located by id, and the name matched exactly: a `hasText` filter is a case-insensitive
    // substring match, so a tab called "Notes" also matched "Private Notes".
    for (const { id, name } of tabs) {
      const tab = sheet.locator(`nav.sheet-tabs a.item[data-tab="${id}"]`)

      await expect(tab).toHaveCount(1)
      await expect(tab).toHaveText(name)
    }

    // Switching to one actually shows its panel.
    const firstId = tabs[0].id
    await sheet.locator(`nav.sheet-tabs a.item[data-tab="${firstId}"]`).click()
    await expect(sheet.locator(`section.tab[data-tab="${firstId}"]`)).toBeVisible()
  } finally {
    await closeAllSheets(gm.page)
    await gm.context.close()
  }
})

// .notes-field (_forms.scss) shrinks to fit a short note rather than showing
// a big empty box, but editing should still expand it to the field's full
// max-height rather than opening at the shrunk size (foundryHelpers.js,
// the capture-phase expandNotesFieldOnEdit listener).
test('opening a note for editing expands it to the field\'s max height', async ({ browser }) => {
  const gm = await openAs(browser, 'gm')

  const tabs = await getActorPath(gm.page, ACTOR, 'system.actorType.additionalTabs')
  const tabEntries = Object.entries(tabs ?? {})
  test.skip(tabEntries.length === 0, `${ACTOR}'s actor type has no additional tabs configured`)

  const [tabIndex, tab] = tabEntries[0]
  const noteIndex = Object.keys(tab.notes ?? {}).length
  const notePath = `system.actorType.additionalTabs.${tabIndex}.notes.${noteIndex}`
  const deleteKey = `system.actorType.additionalTabs.${tabIndex}.notes.-=${noteIndex}`

  try {
    // Short enough that shrink-to-fit leaves it well under the max.
    await updateActor(gm.page, ACTOR, {
      [`${notePath}.label`]: 'E2E max-height check',
      [`${notePath}.value`]: '<p>Short.</p>'
    })

    const sheet = await openActorSheet(gm.page, ACTOR)
    await sheet.locator(`nav.sheet-tabs a.item[data-tab="${tab.id}"]`).click()

    // Scoped to the tab the note was actually created in. The sheet renders every additional
    // tab's markup at once and only marks one .active, so a bare '.notes-field' .last() reaches
    // into whichever tab happens to sort last — and a hidden one has no used height, so
    // getComputedStyle().height comes back 'auto' and every measurement below turns into NaN.
    const notesField = sheet.locator(`section.tab[data-tab="${tab.id}"] .notes-field`).last()
    const maxHeight = await notesField.evaluate(el => getComputedStyle(el).maxHeight)
    const shrunkHeight = await notesField.evaluate(el => getComputedStyle(el).height)

    expect(parseFloat(shrunkHeight)).toBeLessThan(parseFloat(maxHeight))

    // The pencil is display:none until <prose-mirror> is hovered (_forms.scss:
    // `prose-mirror:hover button.toggle`), so hover first.
    await notesField.hover()
    await notesField.locator('prose-mirror button.toggle').click()

    await expect
      .poll(() => notesField.evaluate(el => getComputedStyle(el).height))
      .toBe(maxHeight)
  } finally {
    await updateActor(gm.page, ACTOR, { [deleteKey]: null })
    await closeAllSheets(gm.page)
    await gm.context.close()
  }
})

// Clicking the sidebar portrait should open Foundry's FilePicker, and picking a file should save
// it as the actor's image. Under ApplicationV2 that is DocumentSheetV2's built-in `editImage`
// action: the click handler is bound by data-action, while data-edit only names the field the
// form submission reads the new src back from.
test('clicking the profile image opens a file picker, and the chosen image is saved to the actor', async ({ browser }) => {
  const gm = await openAs(browser, 'gm')

  // A core asset that every Foundry install ships, so the path is valid in any world.
  const NEW_IMAGE = 'icons/svg/item-bag.svg'

  const originalImage = await getActorPath(gm.page, ACTOR, 'img')
  const originalShowProfileImage = await getActorPath(gm.page, ACTOR, 'system.actorType.showProfileImage')
  test.skip(originalImage === NEW_IMAGE, `${ACTOR} already uses ${NEW_IMAGE}, so a change could not be observed`)

  try {
    // The portrait only renders when the actor type turns it on.
    await updateActor(gm.page, ACTOR, { 'system.actorType.showProfileImage': true })

    const sheet = await openActorSheet(gm.page, ACTOR)
    await sheet.locator('img.profile-image').click()

    const picker = gm.page.locator('#file-picker')
    await expect(picker).toBeVisible()

    await picker.locator('input[name="file"]').fill(NEW_IMAGE)
    await picker.locator('button[type="submit"]').click()

    await expect.poll(() => getActorPath(gm.page, ACTOR, 'img')).toBe(NEW_IMAGE)
  } finally {
    await closeOpenApps(gm.page, { id: 'file-picker' })
    await updateActor(gm.page, ACTOR, {
      img: originalImage,
      'system.actorType.showProfileImage': originalShowProfileImage ?? false
    })
    await closeAllSheets(gm.page)
    await gm.context.close()
  }
})

test('the Help link has been removed from the sheet tabs', async ({ browser }) => {
  const gm = await openAs(browser, 'gm')

  try {
    const sheet = await openActorSheet(gm.page, ACTOR)

    await expect(sheet.locator('nav.sheet-tabs a[href]')).toHaveCount(0)
    await expect(sheet.locator('nav.sheet-tabs a.item', { hasText: 'Help' })).toHaveCount(0)
  } finally {
    await closeAllSheets(gm.page)
    await gm.context.close()
  }
})

// Enable Hinder: a trait so flagged gets a small X icon nested inside its own add-to-pool span,
// between the dice glyph and the trait's name (see traits.html). Clicking it puts the trait in the
// pool as a flat d4; clicking the trait's name itself (the same span, elsewhere in its bounding
// box) puts it back at its real value. Both are exercised on the SAME trait/pool entry to prove
// applyTraitToPool's "exactly one instance, wrong value -> replace in place" rule actually governs
// the sheet, not just the pure logic test - see dicePoolTraitLogic.js.
test('a Hinder-enabled trait swaps into the pool as a d4, and its dice control swaps it back', async ({ browser }) => {
  const gm = await openAs(browser, 'gm')

  const sheet = await openActorSheet(gm.page, ACTOR)

  const traitSetIndex = await findPoolableTraitSetIndex(sheet)
  test.skip(traitSetIndex === null, `${ACTOR} has no trait set with poolable traits`)

  // The poolable trait's own dice path, read straight off its add-to-pool span rather than
  // guessed at, so this works for whichever trait/index the world happens to have configured.
  // Scoped to a TOP-LEVEL trait's dice path specifically (not a sub-trait's, which the same class
  // also decorates) by requiring the path end in "traits.<i>.dice" with nothing after it.
  const dicePath = await blockFor(gm.page, traitSetIndex).evaluate(block => {
    const candidates = [...block.querySelectorAll('.add-to-pool[data-path]')]
    const match = candidates.find(el => /^system\.actorType\.traitSets\.\d+\.traits\.\d+\.dice$/.test(el.dataset.path))

    return match?.dataset.path ?? null
  })
  test.skip(dicePath === null, `${ACTOR}'s poolable trait set has no top-level poolable trait`)

  const traitPath = dicePath.replace(/\.dice$/, '')
  const enableHinderPath = `${traitPath}.enableHinder`
  const realValue = await getActorPath(gm.page, ACTOR, `${dicePath}.value`)
  const hinderBefore = await getActorPath(gm.page, ACTOR, enableHinderPath)

  const entriesFor = async page => {
    const pool = await getPool(page)
    return Object.values(pool?.pool ?? {})
      .flatMap(source => Object.values(source ?? {}))
      .filter(entry => entry.traitPath === dicePath)
  }

  try {
    await clearPool(gm.page)
    await updateActor(gm.page, ACTOR, { [enableHinderPath]: true })

    const hinderIcon = gm.page.locator(`${SHEET} .hinder-to-pool[data-path="${dicePath}"]`)
    await expect(hinderIcon).toHaveCount(1)

    await hinderIcon.click()

    await expect.poll(() => entriesFor(gm.page)).toEqual([
      expect.objectContaining({ value: { 0: '4' }, hindered: true, traitPath: dicePath })
    ])

    // The plain dice control replaces that same single instance rather than adding a second one -
    // still exactly one entry, now at the trait's real value and no longer hindered.
    const diceControl = gm.page.locator(`${SHEET} .add-to-pool[data-path="${dicePath}"]`)
    await diceControl.click()

    await expect.poll(() => entriesFor(gm.page)).toEqual([
      expect.objectContaining({ value: realValue, hindered: false, traitPath: dicePath })
    ])
  } finally {
    await clearPool(gm.page)
    await updateActor(gm.page, ACTOR, { [enableHinderPath]: hinderBefore ?? false })
    await closeAllSheets(gm.page)
    await gm.context.close()
  }
})

// Can Challenge These Traits: a Trait Set option (single-die sets only) that gives each trait a
// "!!!" icon - but only on the SPOTLIT actor's sheet, for its owners. Clicking puts the trait in
// the pool three times; rolling that pool steps the trait's die down via dice.temporaryValue.
// Covers the full loop the unit tests can't: spotlight-driven re-render, the click, and the
// post-roll write back to the actor (rollDice.js).
test('a challengeable trait on the spotlit actor adds x3 and steps down on roll', async ({ browser }) => {
  const gm = await openAs(browser, 'gm')

  const sheet = await openActorSheet(gm.page, ACTOR)

  const traitSetIndex = await findPoolableTraitSetIndex(sheet)
  test.skip(traitSetIndex === null, `${ACTOR} has no trait set with poolable traits`)

  const dicePath = await blockFor(gm.page, traitSetIndex).evaluate(block => {
    const candidates = [...block.querySelectorAll('.add-to-pool[data-path]')]
    const match = candidates.find(el => /^system\.actorType\.traitSets\.\d+\.traits\.\d+\.dice$/.test(el.dataset.path))

    return match?.dataset.path ?? null
  })
  test.skip(dicePath === null, `${ACTOR}'s poolable trait set has no top-level poolable trait`)

  const traitSetPath = `system.actorType.traitSets.${traitSetIndex}`
  const traitSetBefore = await getActorPath(gm.page, ACTOR, traitSetPath)
  const actorId = await gm.page.evaluate(name => window.game.actors.getName(name).id, ACTOR)
  const settingsBefore = await snapshotSettings(gm.page, ['testModeSelectDiceValues', 'spotlightEnabled', 'spotlightActorId', 'lastGmRoll'])

  const entriesFor = async page => {
    const pool = await getPool(page)
    return Object.values(pool?.pool ?? {})
      .flatMap(source => Object.values(source ?? {}))
      .filter(entry => entry.traitPath === dicePath)
  }

  const challengeIcon = gm.page.locator(`${SHEET} .challenge-to-pool[data-path="${dicePath}"]`)

  try {
    await clearPool(gm.page)
    await enableTestMode(gm.page)
    await setSetting(gm.page, 'spotlightEnabled', true)
    await setSetting(gm.page, 'spotlightActorId', '')

    // A known single d8 with no temporary step, on a challengeable single-die Trait Set.
    await updateActor(gm.page, ACTOR, {
      [`${traitSetPath}.settings.canChallenge`]: true,
      [`${traitSetPath}.settings.hasMultipleDice`]: false,
      [`${dicePath}.==value`]: { 0: '8' },
      [`${dicePath}.==temporaryValue`]: {}
    })

    // Not spotlit: no icon.
    await expect(gm.page.locator(`${SHEET} .add-to-pool[data-path="${dicePath}"]`)).toHaveCount(1)
    await expect(challengeIcon).toHaveCount(0)

    // Spotlight moves onto the actor: the open sheet re-renders with the icon.
    await setSetting(gm.page, 'spotlightActorId', actorId)
    await expect(challengeIcon).toHaveCount(1)

    await challengeIcon.click()

    await expect.poll(() => entriesFor(gm.page)).toEqual([
      expect.objectContaining({ value: { 0: '8', 1: '8', 2: '8' }, challenged: true, hindered: false, actorId, traitPath: dicePath })
    ])

    // The sheet covers the tray at the test viewport - close it before rolling.
    await closeAllSheets(gm.page)
    await openTray(gm.page)
    await rollExactly(gm.page, [2, 2, 2])

    await expect.poll(() => getActorPath(gm.page, ACTOR, `${dicePath}.temporaryValue`)).toEqual({ 0: '6' })
    // The real value is untouched - only the temporary step moved.
    expect(await getActorPath(gm.page, ACTOR, `${dicePath}.value`)).toEqual({ 0: '8' })

    // The roll's chat card marks the challenged entry.
    const cardContent = await gm.page.evaluate(() =>
      window.game.messages.contents.filter(message => message.getFlag('cortexprime-ext', 'roll')).at(-1)?.content ?? '')
    expect(cardContent).toContain('challenged-marker')
  } finally {
    await clearPool(gm.page)
    await updateActor(gm.page, ACTOR, { [`system.actorType.traitSets.==${traitSetIndex}`]: traitSetBefore })
    await restoreSettings(gm.page, settingsBefore)
    await closeAllSheets(gm.page)
    await gm.context.close()
  }
})

// Regression guard: getData() used to capture super.getData() BEFORE running the
// dice-normalization fix (computeTraitDiceNormalization) and return that stale, over-full
// snapshot regardless of the fix landing moments later on the actual document. A render that
// needed trimming therefore always painted the WRONG (2+ dice) data first, self-correcting only
// once a second, reactive render caught up — visible as a torn/misaligned row for that window.
// See module/actor/actor-sheet.js getData(): super.getData() must run AFTER the fix, not before.
test('a trait needing its dice trimmed renders correctly on its very first paint, not one render late', async ({ browser }) => {
  const gm = await openAs(browser, 'gm')

  const traitSets = await getActorPath(gm.page, ACTOR, 'system.actorType.traitSets')
  const hit = Object.entries(traitSets ?? {}).find(([, ts]) =>
    ts.settings?.hasMultipleDice === false && Object.keys(ts.traits ?? {}).length > 0
  )
  test.skip(!hit, `${ACTOR} has no hasMultipleDice:false trait set to reproduce with`)

  const [tsIndex, ts] = hit
  const [traitIndex, trait] = Object.entries(ts.traits)[0]
  const dicePath = `system.actorType.traitSets.${tsIndex}.traits.${traitIndex}.dice`
  const before = trait.dice?.value

  try {
    // A trait that already needs trimming when its sheet next renders - exactly the state a
    // settings merge (Update Settings, Change Actor Type) can transiently leave behind.
    await updateActor(gm.page, ACTOR, { [`${dicePath}.value`]: { 0: '4', 1: '6' } })

    const firstCallDice = await gm.page.evaluate(async ({ name, tsIdx, tIdx }) => {
      const actor = window.game.actors.getName(name)
      const proto = Object.getPrototypeOf(actor.sheet)
      // _prepareContext under ApplicationV2; this was getData under appv1.
      const orig = proto._prepareContext

      let captured = null
      proto._prepareContext = async function (...args) {
        const result = await orig.apply(this, args)
        if (captured === null) {
          captured = result?.data?.system?.actorType?.traitSets?.[tsIdx]?.traits?.[tIdx]?.dice?.value
        }
        return result
      }

      try {
        actor.sheet.render(true)
        await new Promise(resolve => setTimeout(resolve, 800))
        return captured
      } finally {
        proto._prepareContext = orig
      }
    }, { name: ACTOR, tsIdx: tsIndex, tIdx: traitIndex })

    // The FIRST _prepareContext() call this render performs must already reflect the corrected
    // single die - not the stale 2-die value that used to be returned while the fix was in flight.
    expect(Object.keys(firstCallDice ?? {}).length).toBe(1)
  } finally {
    await updateActor(gm.page, ACTOR, { [`${dicePath}.value`]: before })
    await closeAllSheets(gm.page)
    await gm.context.close()
  }
})

// Allow Shutdown on an Additional Tab: a player-toggleable read-only switch per section, reusing
// the same toggle-item/shutdown-toggle mechanism Trait Set shutdown already uses (see
// trait-set-edit.html). A section with allowEdit: false (GM-provided, already fully non-editable)
// never offers the toggle at all - shutdown is for sections the player otherwise controls.
// Cleans up by CONTENT (filtering the two E2E-labelled notes back out and reindexing what's left),
// not by remembered index - a note collection is a plain index-keyed object, not an array, and
// nothing here guarantees the indices captured at setup are still the right ones to delete by the
// time this runs (another spec's own note, added and removed around the same actor, shifts what
// "the next free index" means). Mirrors the unset-then-set write _resetDataPoint uses elsewhere in
// this codebase, since a plain merge would leave a trimmed-away key sitting in place.
async function removeNotesByLabel(page, actorName, tabPath, labels) {
  const tab = await getActorPath(page, actorName, tabPath)
  const kept = Object.values(tab.notes ?? {}).filter(note => !labels.includes(note.label))
  const reindexed = Object.fromEntries(kept.map((note, i) => [i, note]))

  await updateActor(page, actorName, { [`${tabPath}.-=notes`]: null })
  await updateActor(page, actorName, { [`${tabPath}.notes`]: reindexed })
}

// Allow Shutdown on an Additional Tab: a player-toggleable read-only switch per section, reusing
// the same toggle-item/shutdown-toggle mechanism Trait Set shutdown already uses (see
// trait-set-edit.html). A section with allowEdit: false (GM-provided, already fully non-editable)
// never offers the toggle at all - shutdown is for sections the player otherwise controls.
test('a shutdown-enabled tab lets the player shut down and restore a section, and never offers it on a fully restricted one', async ({ browser }) => {
  const gm = await openAs(browser, 'gm')

  const tabs = await getActorPath(gm.page, ACTOR, 'system.actorType.additionalTabs')
  const tabEntries = Object.entries(tabs ?? {})
  test.skip(tabEntries.length === 0, `${ACTOR}'s actor type has no additional tabs configured`)

  const [tabIndex, tab] = tabEntries[0]
  const tabPath = `system.actorType.additionalTabs.${tabIndex}`
  const allowShutdownBefore = tab.allowShutdown

  try {
    const baseIndex = Object.keys(tab.notes ?? {}).length
    const normalPath = `${tabPath}.notes.${baseIndex}`
    const lockedPath = `${tabPath}.notes.${baseIndex + 1}`

    await updateActor(gm.page, ACTOR, {
      [`${tabPath}.allowShutdown`]: true,
      [`${normalPath}.label`]: 'E2E Shutdown Toggle',
      [`${normalPath}.value`]: '<p>Toggle me.</p>',
      [`${lockedPath}.label`]: 'E2E Locked Section',
      [`${lockedPath}.value`]: '<p>Locked.</p>',
      [`${lockedPath}.allowRename`]: false,
      [`${lockedPath}.allowDeletion`]: false,
      [`${lockedPath}.allowEdit`]: false
    })

    // Read back the actual indices the writes landed at, rather than assuming they match what
    // was computed before the write - the same defensive stance the cleanup below takes.
    const written = await getActorPath(gm.page, ACTOR, `${tabPath}.notes`)
    const normalIndex = Object.keys(written).find(i => written[i].label === 'E2E Shutdown Toggle')
    const shutdownPath = `${tabPath}.notes.${normalIndex}.shutdown`

    const sheet = await openActorSheet(gm.page, ACTOR)
    await sheet.locator(`nav.sheet-tabs a.item[data-tab="${tab.id}"]`).click()

    // A note's label lives in an <input value="...">, not as text content - {hasText: ...} only
    // matches rendered text nodes, so it can never find these. Filter on the input's value instead.
    const normalArticle = sheet.locator(`section.tab[data-tab="${tab.id}"] article`)
      .filter({ has: gm.page.locator('input[value="E2E Shutdown Toggle"]') })
    const lockedArticle = sheet.locator(`section.tab[data-tab="${tab.id}"] article`)
      .filter({ has: gm.page.locator('input[value="E2E Locked Section"]') })

    // Locked never gets the toggle, however Allow Shutdown is configured on the tab.
    await expect(lockedArticle.locator('.shutdown-toggle')).toHaveCount(0)

    const toggle = normalArticle.locator('.shutdown-toggle')
    await expect(toggle).toHaveCount(1)
    await expect(normalArticle).not.toHaveClass(/shutdown/)
    await expect(normalArticle.locator('input.input-cpt').first()).toBeEnabled()
    await expect(normalArticle.locator('.remove-note')).toHaveCount(1)
    await expect(normalArticle.locator('prose-mirror button.toggle')).toHaveCount(1)

    await toggle.click()

    await expect
      .poll(() => getActorPath(gm.page, ACTOR, shutdownPath))
      .toBe(true)

    await expect(normalArticle).toHaveClass(/shutdown/)
    await expect(normalArticle.locator('input.input-cpt').first()).toHaveAttribute('readonly', '')
    await expect(normalArticle.locator('.remove-note')).toHaveCount(0)
    await expect(normalArticle.locator('prose-mirror button.toggle')).toHaveCount(0)

    // The player can always toggle it back - shutdown is reversible, not a one-way lock.
    await toggle.click()

    await expect
      .poll(() => getActorPath(gm.page, ACTOR, shutdownPath))
      .toBe(false)

    await expect(normalArticle).not.toHaveClass(/shutdown/)
    await expect(normalArticle.locator('input.input-cpt').first()).toBeEnabled()
  } finally {
    await removeNotesByLabel(gm.page, ACTOR, tabPath, ['E2E Shutdown Toggle', 'E2E Locked Section'])
    await updateActor(gm.page, ACTOR, { [`${tabPath}.allowShutdown`]: allowShutdownBefore ?? false })
    await closeAllSheets(gm.page)
    await gm.context.close()
  }
})

// allowRename is independent of allowDeletion/allowEdit: a section can have its name pinned down
// while everything else about it - deleting it, writing in it - stays fully available.
test('a section with allowRename:false only still allows deletion and editing content', async ({ browser }) => {
  const gm = await openAs(browser, 'gm')

  const tabs = await getActorPath(gm.page, ACTOR, 'system.actorType.additionalTabs')
  const tabEntries = Object.entries(tabs ?? {})
  test.skip(tabEntries.length === 0, `${ACTOR}'s actor type has no additional tabs configured`)

  const [tabIndex, tab] = tabEntries[0]
  const tabPath = `system.actorType.additionalTabs.${tabIndex}`

  try {
    const baseIndex = Object.keys(tab.notes ?? {}).length
    const notePath = `${tabPath}.notes.${baseIndex}`

    await updateActor(gm.page, ACTOR, {
      [`${notePath}.label`]: 'E2E Rename Restricted',
      [`${notePath}.value`]: '<p>Edit me.</p>',
      [`${notePath}.allowRename`]: false,
      [`${notePath}.allowDeletion`]: true,
      [`${notePath}.allowEdit`]: true
    })

    const sheet = await openActorSheet(gm.page, ACTOR)
    await sheet.locator(`nav.sheet-tabs a.item[data-tab="${tab.id}"]`).click()

    const article = sheet.locator(`section.tab[data-tab="${tab.id}"] article`)
      .filter({ has: gm.page.locator('input[value="E2E Rename Restricted"]') })

    await expect(article.locator('input.input-cpt').first()).toHaveAttribute('readonly', '')
    await expect(article.locator('.remove-note')).toHaveCount(1)
    await expect(article.locator('prose-mirror button.toggle')).toHaveCount(1)
  } finally {
    await removeNotesByLabel(gm.page, ACTOR, tabPath, ['E2E Rename Restricted'])
    await closeAllSheets(gm.page)
    await gm.context.close()
  }
})

// Deleting a section is no longer a one-way door: it lands in that tab's Deleted Sections queue,
// and the Deleted Sections button (hidden while the queue is empty) opens a dialog that can
// restore it - by content, not just by label, since the whole point is nothing was lost.
test('deleting a section moves it to Deleted Sections, and Restore brings it back with its content', async ({ browser }) => {
  const gm = await openAs(browser, 'gm')

  const tabs = await getActorPath(gm.page, ACTOR, 'system.actorType.additionalTabs')
  const tabEntries = Object.entries(tabs ?? {})
  test.skip(tabEntries.length === 0, `${ACTOR}'s actor type has no additional tabs configured`)

  const [tabIndex, tab] = tabEntries[0]
  const tabPath = `system.actorType.additionalTabs.${tabIndex}`
  const deletedSectionsBefore = await getActorPath(gm.page, ACTOR, `${tabPath}.deletedSections`)

  try {
    const baseIndex = Object.keys(tab.notes ?? {}).length
    const notePath = `${tabPath}.notes.${baseIndex}`

    await updateActor(gm.page, ACTOR, {
      [`${notePath}.label`]: 'E2E Delete Restore',
      [`${notePath}.value`]: '<p>Do not lose me.</p>',
      [`${notePath}.allowRename`]: true,
      [`${notePath}.allowDeletion`]: true,
      [`${notePath}.allowEdit`]: true
    })

    const sheet = await openActorSheet(gm.page, ACTOR)
    await sheet.locator(`nav.sheet-tabs a.item[data-tab="${tab.id}"]`).click()

    const article = sheet.locator(`section.tab[data-tab="${tab.id}"] article`)
      .filter({ has: gm.page.locator('input[value="E2E Delete Restore"]') })

    await article.locator('.remove-note').click()
    await confirmYes(gm.page)

    await expect
      .poll(() => getActorPath(gm.page, ACTOR, `${tabPath}.deletedSections.0.label`))
      .toBe('E2E Delete Restore')
    await expect(article).toHaveCount(0)

    const openDeletedSections = sheet.locator(`.open-deleted-sections[data-tab-index="${tabIndex}"]`)
    await expect(openDeletedSections).toBeVisible()
    await openDeletedSections.click()

    const dialog = gm.page.locator('#deleted-sections-dialog')
    await dialog.waitFor({ state: 'visible' })
    const row = dialog.locator('li').filter({ hasText: 'E2E Delete Restore' })
    await expect(row).toHaveCount(1)

    await row.locator('.restore-section').click()

    await expect
      .poll(async () => Object.keys((await getActorPath(gm.page, ACTOR, `${tabPath}.deletedSections`)) ?? {}).length)
      .toBe(Object.keys(deletedSectionsBefore ?? {}).length)

    const restoredArticle = sheet.locator(`section.tab[data-tab="${tab.id}"] article`)
      .filter({ has: gm.page.locator('input[value="E2E Delete Restore"]') })
    await expect(restoredArticle).toHaveCount(1)
    await expect(restoredArticle.locator('.notes-field')).toContainText('Do not lose me.')
  } finally {
    await removeNotesByLabel(gm.page, ACTOR, tabPath, ['E2E Delete Restore'])
    await updateActor(gm.page, ACTOR, { [`${tabPath}.-=deletedSections`]: null })
    await updateActor(gm.page, ACTOR, { [`${tabPath}.deletedSections`]: deletedSectionsBefore ?? {} })
    await closeAllSheets(gm.page)
    await gm.context.close()
  }
})

// Nothing to restore, nothing to click - the button only appears once a tab actually has a
// deletion history.
test('the Deleted Sections button is absent on a tab that has never had a deletion', async ({ browser }) => {
  const gm = await openAs(browser, 'gm')

  const tabs = await getActorPath(gm.page, ACTOR, 'system.actorType.additionalTabs')
  const tabEntries = Object.entries(tabs ?? {})
    .filter(([, tab]) => !Object.keys(tab.deletedSections ?? {}).length)
  test.skip(tabEntries.length === 0, `${ACTOR} has no additional tab with an empty Deleted Sections queue`)

  const [tabIndex, tab] = tabEntries[0]

  try {
    const sheet = await openActorSheet(gm.page, ACTOR)
    await sheet.locator(`nav.sheet-tabs a.item[data-tab="${tab.id}"]`).click()

    await expect(sheet.locator(`.open-deleted-sections[data-tab-index="${tabIndex}"]`)).toHaveCount(0)
  } finally {
    await closeAllSheets(gm.page)
    await gm.context.close()
  }
})

// A tab section add (and delete/restore) used to be written as two updates: unset the whole notes
// object, then set the new one. A second "+" click landing between them read the empty mid-gap
// state, and its own write-back merged over entry 0 - an existing section silently replaced by a
// blank "Notes" one, with nothing in Deleted Sections to undo it. A refresh or disconnect in the
// same gap left the tab with neither its sections nor its undo queue. Each change is now one
// replacing update, so there is no gap to land in.
//
// The second click is fired from the updateActor hook of the first click's write, which is the
// earliest moment the first click's data has landed on this client - the exact timing that used
// to hit the gap.
test('a second Add click while the first is still saving never overwrites an existing section', async ({ browser }) => {
  const gm = await openAs(browser, 'gm')

  const tabs = await getActorPath(gm.page, ACTOR, 'system.actorType.additionalTabs')
  const tabEntries = Object.entries(tabs ?? {})
  test.skip(tabEntries.length === 0, `${ACTOR}'s actor type has no additional tabs configured`)

  const [tabIndex, tab] = tabEntries[0]
  const tabPath = `system.actorType.additionalTabs.${tabIndex}`
  const SEED = ['E2E Race A', 'E2E Race B', 'E2E Race C']

  const replaceTab = (notes, deletedSections) => updateActor(gm.page, ACTOR, {
    [`${tabPath}.==notes`]: notes,
    [`${tabPath}.==deletedSections`]: deletedSections
  })

  try {
    await replaceTab(
      Object.fromEntries(SEED.map((label, i) => [i, {
        label, value: `<p>${label} content</p>`, allowRename: true, allowDeletion: true, allowEdit: true
      }])),
      {}
    )

    const sheet = await openActorSheet(gm.page, ACTOR)
    await sheet.locator(`nav.sheet-tabs a.item[data-tab="${tab.id}"]`).click()

    const addButton = `.actor-sheet section.tab[data-tab="${tab.id}"] .add-note`
    await gm.page.evaluate(selector => {
      window.Hooks.once('updateActor', () => document.querySelector(selector)?.click())
    }, addButton)
    await gm.page.locator(addButton).click()

    // Both clicks have finished writing once two "Notes" sections exist, or the overwritten
    // seed has shown up as a stray one - either way the count stops at five or fewer.
    await expect
      .poll(async () => Object.keys(await getActorPath(gm.page, ACTOR, `${tabPath}.notes`) ?? {}).length)
      .toBeGreaterThanOrEqual(4)
    await gm.page.waitForTimeout(1000)

    const notes = Object.values(await getActorPath(gm.page, ACTOR, `${tabPath}.notes`) ?? {})

    for (const label of SEED) {
      const note = notes.find(n => n.label === label)

      expect(note, `"${label}" was overwritten by the second Add click`).toBeTruthy()
      expect(note.value).toBe(`<p>${label} content</p>`)
    }
  } finally {
    await replaceTab(tab.notes ?? {}, tab.deletedSections ?? {})
    await closeAllSheets(gm.page)
    await gm.context.close()
  }
})

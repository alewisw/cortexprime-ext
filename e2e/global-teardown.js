import { chromium } from '@playwright/test'
import { joinAs, ROLE_USERS } from './foundry.js'
import { replayPendingSnapshots } from './helpers/snapshot.js'

/**
 * Runs once after every test (playwright.config.js's `globalTeardown`). Puts back the world
 * settings global-setup.js forced to their defaults for the run, plus anything a spec failed to
 * restore - both are pending snapshots on disk until replayed.
 */
export default async function globalTeardown () {
  const browser = await chromium.launch()

  try {
    const gm = await joinAs(browser, { user: ROLE_USERS.gm })

    await replayPendingSnapshots(gm.page)
    await gm.context.close()
  } finally {
    await browser.close()
  }
}

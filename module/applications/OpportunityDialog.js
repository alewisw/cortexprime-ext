import { localizer } from '../scripts/foundryHelpers.js'
import { CortexApplicationV2 } from './CortexApplicationV2.js'
import { applyOpportunityOutcomes } from '../scripts/opportunities.js'
import { getComplications, isHitch } from '../scripts/hitchesLogic.js'
import {
  OPPORTUNITY_ACTIONS,
  canAfford,
  canStepUpAsset,
  computeOpportunityProjection,
  getAssets,
  getAvailableActions,
  getEffectiveAssetFaces,
  hasOpportunityOutcomes
} from '../scripts/opportunitiesLogic.js'

const ACTION_LABEL_KEYS = {
  [OPPORTUNITY_ACTIONS.NONE]: 'OpportunityActionNone',
  [OPPORTUNITY_ACTIONS.STEP_DOWN_COMPLICATION]: 'OpportunityActionStepDownComplication',
  [OPPORTUNITY_ACTIONS.STEP_UP_ASSET]: 'OpportunityActionStepUpAsset'
}

const formatDice = faces => faces.map(face => `d${face}`).join(' ')

// Shown on the player's own client when the GM rolled one or more natural 1s against them (see
// opportunities.js) — one row per 1. Nothing is written until Confirm; closing it buys nothing.
export class OpportunityDialog extends CortexApplicationV2 {
  constructor ({ actor, pending }) {
    // Scoped per actor, like HitchesDialog/ParadoxDialog. Instance options override
    // DEFAULT_OPTIONS, so no id is declared there.
    super({ id: `opportunity-dialog-${actor.id}` })

    this.actor = actor
    this.dice = pending.dice ?? []
    this.rows = Array.from({ length: pending.count }, () => ({
      action: OPPORTUNITY_ACTIONS.NONE,
      targetIndex: ''
    }))
  }

  static DEFAULT_OPTIONS = {
    // The class is also what promptMirror.js recognises to show the GM a read-only copy.
    classes: ['opportunity-dialog'],
    position: { width: 520, height: 'auto' },
    actions: {
      confirmOpportunity: OpportunityDialog.#onConfirm
    }
  }

  static PARTS = {
    content: { template: 'systems/cortexprime-ext/templates/dialog/opportunity.html' }
  }

  get title () {
    return `${localizer('Opportunity')} — ${this.actor.name}`
  }

  _getState () {
    const complications = getComplications(this.actor)
    const assets = getAssets(this.actor)
    const plotPoints = parseInt(this.actor.system.pp?.value ?? 0, 10) || 0
    const projection = computeOpportunityProjection({ rows: this.rows, complications, assets })

    return {
      complications,
      assets,
      plotPoints,
      projection,
      affordable: canAfford(projection.cost, plotPoints),
      // Shared by the dialog preview and the chat card so both read identically.
      summary: {
        complications: projection.changedComplications.map(entry => ({
          label: entry.label,
          from: formatDice(entry.from),
          to: formatDice(entry.to)
        })),
        removedComplications: projection.removedComplications,
        assets: projection.changedAssets.map(entry => ({
          label: entry.label,
          from: formatDice(entry.from),
          to: formatDice(entry.to)
        }))
      }
    }
  }

  async _prepareContext (options) {
    const { complications, assets, plotPoints, projection, affordable, summary } = this._getState()

    const complicationOptions = complications.map((complication, index) => ({
      index: String(index),
      label: `${complication.label} (${formatDice(complication.dice)})`
    }))
    // Only Assets that can still grow — one already at d12 would cost a Plot Point for nothing.
    const assetOptions = assets
      .map((asset, index) => ({ asset, index }))
      .filter(({ asset }) => canStepUpAsset(asset))
      .map(({ asset, index }) => ({
        index: String(index),
        label: `${asset.label} (${formatDice(getEffectiveAssetFaces(asset))})`
      }))

    const availableActions = getAvailableActions({
      hasComplications: complicationOptions.length > 0,
      hasAssets: assetOptions.length > 0
    })

    return {
      ...await super._prepareContext(options),
      actorName: this.actor.name,
      dice: this.dice.map(die => ({ ...die, isHitch: isHitch(die) })),
      plotPoints,
      cost: projection.cost,
      affordable,
      hasOutcomes: hasOpportunityOutcomes(projection),
      summary,
      rows: this.rows.map((row, index) => ({
        ...row,
        index,
        number: index + 1,
        showComplicationSelect: row.action === OPPORTUNITY_ACTIONS.STEP_DOWN_COMPLICATION,
        showAssetSelect: row.action === OPPORTUNITY_ACTIONS.STEP_UP_ASSET,
        actions: availableActions.map(action => ({
          value: action,
          label: localizer(ACTION_LABEL_KEYS[action]),
          selected: action === row.action
        })),
        complicationOptions: complicationOptions.map(option => ({ ...option, selected: option.index === row.targetIndex })),
        assetOptions: assetOptions.map(option => ({ ...option, selected: option.index === row.targetIndex }))
      }))
    }
  }

  // `change` events, which `actions` can't express, so they're hand-wired. Rebound on every render
  // because the part's DOM is replaced wholesale.
  _onRender (context, options) {
    super._onRender(context, options)

    for (const element of this.element.querySelectorAll('.opportunity-action')) {
      element.addEventListener('change', event => this.#onRowChange(event, { action: event.currentTarget.value, targetIndex: '' }))
    }

    for (const element of this.element.querySelectorAll('.opportunity-target')) {
      element.addEventListener('change', event => this.#onRowChange(event, { targetIndex: event.currentTarget.value }))
    }

    // Revealing a sub-field grows the form after Foundry measured this height:'auto' window.
    try {
      this.setPosition({ width: this.options.position.width, height: 'auto' })
    } catch (error) {
      console.warn('CP | Opportunity: could not resize the dialog', error)
    }
  }

  async #onRowChange (event, changes) {
    event.preventDefault()

    const index = parseInt(event.currentTarget.dataset.index, 10)

    if (Number.isNaN(index) || !this.rows[index]) return

    this.rows[index] = { ...this.rows[index], ...changes }

    await this.render()
  }

  static async #onConfirm (event, target) {
    event.preventDefault()

    // Guard against a double click landing two sets of writes while the first is still in flight.
    if (this._confirming) return

    this._confirming = true

    try {
      // Re-read at confirm time: the actor's Plot Points may have changed since the last render.
      const { projection, affordable, summary } = this._getState()

      if (!hasOpportunityOutcomes(projection)) {
        await this.close()
        return
      }

      if (!affordable) {
        this._confirming = false
        ui.notifications.warn(localizer('OpportunityNotEnoughPlotPoints'))
        await this.render()
        return
      }

      const summaryHtml = await foundry.applications.handlebars.renderTemplate(
        'systems/cortexprime-ext/templates/chat/opportunity.html',
        { actorName: this.actor.name, cost: projection.cost, summary }
      )

      await applyOpportunityOutcomes({ actor: this.actor, projection, summaryHtml })

      await this.close()
    } catch (error) {
      this._confirming = false
      console.error('CP | Opportunity: could not apply the selected outcomes', error)
      ui.notifications.error(localizer('OpportunityApplyFailed'))
    }
  }
}

/*
 * File: triggermodel.js
 * Project: homekit-ccu
 * -----
 * The MIT License (MIT)
 * ==========================================================================
 */

/*
 * The trigger of the variables on the settings page, without any DOM.
 *
 * The CCU does not report changes of system variables. Its helper program _hap_autotrigger_ presses
 * a virtual key whenever a mapped variable changes, and HomeKit-CCU then reads all of them again. The
 * key has to be one of a channel: channel 0 of a virtual remote is its maintenance channel and has
 * none, a program on it never reaches HomeKit-CCU (#64). The status comes from the main process
 * (lib/util/variableTrigger.js checkTrigger).
 */

// INTERFACE.ADDRESS:CHANNEL.PRESS_SHORT of a channel other than 0, as lib/util/variableTrigger.js
const TRIGGER_KEY = /^[A-Za-z0-9-]+\.[A-Za-z0-9-]+:([1-9][0-9]*)\.PRESS_SHORT$/

export function isTriggerKey (key) {
  return (typeof key === 'string') && TRIGGER_KEY.test(key)
}

/**
 * The keys to choose from: those of the virtual remotes, without channel 0.
 * @param {object[]} virtualKeys devices as the api method virtualKeys gives them (ifName, channels)
 * @returns {{title: string, value: string}[]}
 */
export function triggerKeyOptions (virtualKeys) {
  const options = []
  ;(virtualKeys || []).forEach(device => {
    ;(device.channels || []).forEach(channel => {
      const value = device.ifName + '.' + channel.address + '.PRESS_SHORT'
      if (isTriggerKey(value)) {
        options.push({ title: channel.name, value })
      }
    })
  })
  return options
}

/**
 * What the key dialog shows first: the saved key when it can be chosen, otherwise an empty entry,
 * so that "Select" never takes the first key of the list without the user choosing it.
 * @returns {{options: {title: string, value: string}[], selected: string}}
 */
export function triggerKeyChoice (options, saved, placeholder) {
  if (options.some(option => option.value === saved)) {
    return { options, selected: saved }
  }
  return { options: [{ title: placeholder, value: '' }].concat(options), selected: '' }
}

/**
 * The lines of the status box; text is an English text of de.json, args its %s values.
 * @param {object|undefined} status of the main process, undefined while it was not checked
 * @returns {{level: string, lines: {ok: boolean, text: string, args: string[]}[], canRepair: boolean}}
 *   level ok, warning or unknown
 */
export function triggerStatusModel (status) {
  if (!status) {
    return { level: 'unknown', lines: [{ ok: false, text: 'The helper program has not been checked yet.', args: [] }], canRepair: false }
  }
  const lines = []
  const has = (problem) => (status.problems || []).includes(problem)
  const line = (ok, text, ...args) => lines.push({ ok, text, args })
  if (has('noKey')) line(false, 'No trigger key is selected.')
  if (has('invalidKey')) line(false, 'The trigger key %s is not the key of a channel. Select another one.', status.key)
  if (has('ccuUnreachable')) {
    line(false, 'The helper program could not be read from the CCU.')
  } else if ((status.variables || []).length === 0) {
    line(true, 'No variable is mapped, so no helper program is needed.')
  } else {
    if (has('programMissing')) {
      line(false, 'The helper program is missing on the CCU.')
    } else if (has('programInactive')) {
      line(false, 'The helper program is not active on the CCU.')
    } else {
      line(true, 'The helper program is on the CCU and active.')
    }
    if (has('programUnknown')) line(false, 'The helper program was built by hap-homematic or an older version, so it is not known which variables it watches.')
    if (has('keyMismatch')) line(false, 'The helper program presses another key (%s).', (status.program && status.program.key) || '-')
    if (has('variablesMissing')) {
      line(false, 'Not in the helper program: %s. Their changes do not reach Apple Home.', status.missing.join(', '))
    } else if (!has('programMissing') && !has('programUnknown')) {
      line(true, 'All %s mapped variables are in the helper program.', String(status.variables.length))
    }
    if (has('variablesExtra')) line(false, 'The helper program also watches variables that are no longer mapped.')
  }
  if (has('notInCCU')) line(false, 'Not known to the CCU cache: %s. Refresh the cache.', status.notInCCU.join(', '))
  const repairable = status.keyValid === true && (status.variables || []).length > 0 && !has('ccuUnreachable')
  if (status.needsRebuild && !status.autoUpdate) {
    line(false, 'The box to create and update the helper program is off, so it is not built again by itself.')
  }
  const level = lines.every(entry => entry.ok) ? 'ok' : 'warning'
  return { level, lines, canRepair: repairable && (status.needsRebuild === true) }
}

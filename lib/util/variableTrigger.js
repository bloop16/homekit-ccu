'use strict'

// The CCU does not report changes of system variables. The helper program _hap_autotrigger_ on the
// CCU presses a virtual key whenever one of the mapped variables changes, and the add-on reads all
// of them again on that key (Server._registerVariableUpdateEvent). A variable that is mapped but not
// in the program, a program that is not active or presses another key: its changes never reach
// Apple Home (#64). This decides when the program has to be built again, and what the settings page
// shows about it.

const HELPER_PROGRAM = '_hap_autotrigger_'
// the start of the description of the program; it ends with what it was built for (fingerprint)
const INFO_PREFIX = 'This program will autotrigger the variable updater for homekit-ccu.'
// a program of hap-homematic, or of homekit-ccu before the fingerprint
const LEGACY_INFO = /^This program will autotrigger the variable updater/

// a key of a channel (not the maintenance channel 0) as INTERFACE.ADDRESS:CHANNEL.PRESS_SHORT
const TRIGGER_KEY = /^[A-Za-z0-9-]+\.[A-Za-z0-9-]+:([1-9][0-9]*)\.PRESS_SHORT$/

function isTriggerKey (key) {
  return (typeof key === 'string') && TRIGGER_KEY.test(key)
}

// not set (e.g. a configuration of hap-homematic) is on; only a saved false is off
function autoUpdateOn (configuration) {
  return ((configuration || {}).autoUpdateVarTriggerHelper !== false)
}

function fingerprint (key, ids) {
  const sorted = [...new Set(ids.map(Number))].sort((a, b) => a - b)
  return INFO_PREFIX + ' [key=' + key + ' vars=' + sorted.join(',') + ']'
}

/** @returns {{ours: boolean, key: string|undefined, ids: number[]|undefined}} what a description says */
function parseInfo (info) {
  const text = String(info || '')
  const match = / \[key=([^ \]]*) vars=([0-9,]*)\]$/.exec(text)
  if (text.startsWith(INFO_PREFIX) && match) {
    return { ours: true, key: match[1], ids: match[2] ? match[2].split(',').map(Number) : [] }
  }
  return { ours: LEGACY_INFO.test(text), key: undefined, ids: undefined }
}

/**
 * The state of the helper program against the configuration.
 * @param {object} p
 * @param {string} p.key the trigger key of the configuration (VariableUpdateEvent)
 * @param {boolean} p.autoUpdate the box "Create/Update the CCU helper program."
 * @param {string[]} p.mapped names of the mapped variables (configuration.variables)
 * @param {function(string): object|undefined} p.variableWithName the variable in the CCU cache
 * @param {{found: boolean, active: boolean, info: string}|undefined} p.program as read from the CCU,
 *   undefined when the CCU could not be asked
 * @returns {object} status, with needsRebuild and the list of problems
 */
function checkTrigger ({ key, autoUpdate, mapped = [], variableWithName, program }) {
  const names = [...new Set(mapped)]
  const known = names.filter(name => { const v = variableWithName(name); return v && v.id !== undefined })
  const notInCCU = names.filter(name => !known.includes(name))
  const ids = known.map(name => Number(variableWithName(name).id))
  const status = {
    key: key || '',
    keyValid: isTriggerKey(key),
    autoUpdate: autoUpdate === true,
    variables: known,
    notInCCU,
    program: program ? { found: program.found === true, active: program.active === true } : undefined,
    missing: [],
    problems: [],
    needsRebuild: false
  }
  if (!key) {
    status.problems.push('noKey')
  } else if (!status.keyValid) {
    status.problems.push('invalidKey')
  }
  if (notInCCU.length > 0) status.problems.push('notInCCU')
  if (!program) {
    status.problems.push('ccuUnreachable')
    return status
  }
  if (known.length === 0) {
    // nothing to watch: a program is not needed, and none is built
    return status
  }
  const parsed = parseInfo(program.info)
  status.program.legacy = program.found && !parsed.key
  status.program.key = parsed.key
  if (!program.found) {
    status.problems.push('programMissing')
  } else {
    if (!program.active) status.problems.push('programInactive')
    if (!parsed.key) {
      // built by hap-homematic or an older version: which variables it watches is not known
      status.problems.push('programUnknown')
    } else {
      if (parsed.key !== key) status.problems.push('keyMismatch')
      status.missing = known.filter(name => !parsed.ids.includes(Number(variableWithName(name).id)))
      if (status.missing.length > 0) status.problems.push('variablesMissing')
      if (parsed.ids.some(id => !ids.includes(id))) status.problems.push('variablesExtra')
    }
  }
  status.needsRebuild = status.keyValid && ['programMissing', 'programInactive', 'programUnknown', 'keyMismatch', 'variablesMissing', 'variablesExtra']
    .some(problem => status.problems.includes(problem))
  return status
}

module.exports = { HELPER_PROGRAM, INFO_PREFIX, isTriggerKey, autoUpdateOn, fingerprint, parseInfo, checkTrigger }

'use strict'

const fs = require('fs')
const path = require('path')

// The bridges get their ports from 9877 upwards (FIRST_HAP_PORT in Server.js), the return ports
// of a video doorbell start at 9950 (camera/udpPort.js). Ports of bridges that are gone are only
// looked for in this range, and only once, for what older versions left open (#59).
const BRIDGE_RANGE = Object.freeze({ first: 9877, last: 9949 })

// the ports HomeKit-CCU opened in the firewall of the CCU, one line of numbers, so that the
// installer can read it without node when the add-on is uninstalled
const OWNED_PORTS_FILE = 'firewall-ports'

const isPort = (port) => Number.isInteger(port) && port > 0 && port < 65536
const toPorts = (list) => [...new Set((Array.isArray(list) ? list : []).map(Number).filter(isPort))]

/** @returns {number[]|undefined} the ports in the file, undefined when there is no file */
function readOwnedPorts (dir) {
  const file = path.join(dir, OWNED_PORTS_FILE)
  if (!fs.existsSync(file)) {
    return undefined
  }
  return toPorts(fs.readFileSync(file, 'utf8').split(/\s+/))
}

function writeOwnedPorts (dir, ports) {
  const file = path.join(dir, OWNED_PORTS_FILE)
  const tmp = file + '.tmp'
  fs.writeFileSync(tmp, toPorts(ports).sort((a, b) => a - b).join(' ') + '\n')
  fs.renameSync(tmp, file)
}

/** @returns {number[]} the USERPORTS of the firewall configuration of the CCU, [] without it */
function readUserPorts (file) {
  try {
    const match = /^\s*USERPORTS\s*=\s*(.*)$/m.exec(fs.readFileSync(file, 'utf8'))
    return match ? toPorts(match[1].trim().replace(/^"|"$/g, '').split(/\s+/)) : []
  } catch (e) {
    return []
  }
}

/**
 * The local ports something listens on: TCP in state LISTEN, every bound UDP port.
 * @param {string} procNet usually /proc/net
 * @returns {Set<number>}
 */
function listeningPorts (procNet = '/proc/net') {
  const ports = new Set()
  ;['tcp', 'tcp6', 'udp', 'udp6'].forEach(name => {
    let lines
    try {
      lines = fs.readFileSync(path.join(procNet, name), 'utf8').split('\n').slice(1)
    } catch (e) {
      return
    }
    lines.forEach(line => {
      const fields = line.trim().split(/\s+/)
      if (fields.length < 4) return
      const port = parseInt(fields[1].split(':').pop(), 16)
      // 0A: TCP_LISTEN; a UDP socket has no listen state, bound is enough
      if (isPort(port) && (name.startsWith('udp') || fields[3] === '0A')) {
        ports.add(port)
      }
    })
  })
  return ports
}

/**
 * What to open and close in the firewall.
 * @param {object} p
 * @param {number[]} p.needed ports the bridges (and a video doorbell) need now
 * @param {number[]|undefined} p.owned ports opened before (undefined: no list yet, first start)
 * @param {number[]} p.keep ports never to close (firewallKeepPorts in config.json)
 * @param {number[]} p.userPorts USERPORTS of the firewall now
 * @param {Set<number>} p.listening ports something listens on
 * @param {boolean} p.bridgesKnown false while the bridges are not known (empty list): nothing is closed
 * @returns {{close: number[], leftovers: number[], ownedBefore: number[], ownedAfter: number[]}}
 */
function planFirewallPorts ({ needed, owned, keep = [], userPorts = [], listening = new Set(), bridgesKnown = true }) {
  const need = new Set(toPorts(needed))
  const keepSet = new Set(toPorts(keep))
  const ownedList = toPorts(owned)
  if (!bridgesKnown) {
    return { close: [], leftovers: [], ownedBefore: ownedList, ownedAfter: ownedList }
  }
  const close = ownedList.filter(port => !need.has(port) && !keepSet.has(port))
  // first start with this version: ports of the bridge range nobody listens on any more
  const leftovers = (owned === undefined)
    ? toPorts(userPorts).filter(port => port >= BRIDGE_RANGE.first && port <= BRIDGE_RANGE.last &&
      !need.has(port) && !keepSet.has(port) && !listening.has(port))
    : []
  return {
    close: [...close, ...leftovers.filter(port => !close.includes(port))],
    leftovers,
    // written before the firewall is changed: a port opened is always in the list
    ownedBefore: toPorts([...ownedList, ...need]),
    // written once the firewall script succeeded
    ownedAfter: [...need]
  }
}

module.exports = { BRIDGE_RANGE, OWNED_PORTS_FILE, readOwnedPorts, writeOwnedPorts, readUserPorts, listeningPorts, planFirewallPorts }

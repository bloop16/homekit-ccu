'use strict'

// #59: the port of a bridge that is gone stayed open in the firewall of the CCU. The bridges get
// their ports in order from 9877 on each start, so removing one in the middle moves the ones after
// it; only the port of the removed bridge was closed, and that one a remaining bridge took again.
// The configuration now keeps the ports it opened (firewall-ports) and closes those no bridge
// needs any more; on the first start with this version it also closes what older versions left
// open in the range of the bridges, unless something listens there.

const path = require('path')
const os = require('os')
const fs = require('fs')
const childProcess = require('child_process')
const expect = require('expect.js')
const { BRIDGE_RANGE, OWNED_PORTS_FILE, readOwnedPorts, writeOwnedPorts, readUserPorts, listeningPorts, planFirewallPorts } = require(path.join(__dirname, '..', 'lib', 'util', 'firewallPorts.js'))
const ConfigurationService = require(path.join(__dirname, '..', 'lib', 'configurationsrv', 'ConfigurationService.js'))
const ServerModule = require(path.join(__dirname, '..', 'lib', 'Server.js'))
const Server = ServerModule.Server || ServerModule
const { streamPorts } = require(path.join(__dirname, '..', 'lib', 'services', 'camera', 'udpPort.js'))

const scratch = () => fs.mkdtempSync(path.join(os.tmpdir(), 'hkccu-251-'))

// the ports the bridges get on a start (Server.powerUpBridges)
const bridgePortsOnStart = (ids) => {
  const server = Object.create(Server.prototype)
  server._bridges = []
  server.log = { debug () {}, info () {} }
  server.loadInstance = function (id) { return { id, port: this._takePort() } }
  server.powerUpBridges(Object.fromEntries(ids.map(id => [id, {}])), [], [], [], [])
  return server._bridges.map(bridge => bridge.port)
}

// a line of /proc/net/tcp or udp: local port, state
const procLine = (port, state) => `   0: 00000000:${port.toString(16).toUpperCase().padStart(4, '0')} 00000000:0000 ${state} 00000000:00000000 00:00000000 00000000     0        0 1 1 0000000000000000 100 0 0 10 0`
const procHeader = '  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode'

describe('HomeKit-CCU firewall ports of its own (#59)', () => {
  let dir
  beforeEach(() => { dir = scratch() })
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

  describe('ports of the bridges', () => {
    it('move on a start when a bridge in the middle is removed', () => {
      expect(bridgePortsOnStart(['A', 'B', 'C'])).to.eql([9877, 9878, 9879])
      expect(bridgePortsOnStart(['A', 'C'])).to.eql([9877, 9878])
      expect(BRIDGE_RANGE).to.eql({ first: 9877, last: 9949 })
      expect(BRIDGE_RANGE.last).to.be.lessThan(streamPorts()[0])
    })
  })

  describe('firewall-ports', () => {
    it('is undefined before it was written, and keeps only port numbers', () => {
      expect(readOwnedPorts(dir)).to.be(undefined)
      writeOwnedPorts(dir, [9878, 9877, 9877, 'x', 70000, 0])
      expect(fs.readFileSync(path.join(dir, OWNED_PORTS_FILE), 'utf8')).to.be('9877 9878\n')
      expect(readOwnedPorts(dir)).to.eql([9877, 9878])
      fs.writeFileSync(path.join(dir, OWNED_PORTS_FILE), '')
      expect(readOwnedPorts(dir)).to.eql([])
    })
  })

  describe('USERPORTS and listening ports of the CCU', () => {
    it('reads USERPORTS from firewall.conf, with or without quotes', () => {
      const file = path.join(dir, 'firewall.conf')
      fs.writeFileSync(file, 'MODE = MOST_OPEN\nUSERPORTS = 2010 8300 9877 9884\n')
      expect(readUserPorts(file)).to.eql([2010, 8300, 9877, 9884])
      fs.writeFileSync(file, 'USERPORTS="9877 9878"\n')
      expect(readUserPorts(file)).to.eql([9877, 9878])
      expect(readUserPorts(path.join(dir, 'missing'))).to.eql([])
    })

    it('takes TCP ports in LISTEN and every bound UDP port', () => {
      fs.writeFileSync(path.join(dir, 'tcp'), [procHeader, procLine(9875, '0A'), procLine(9884, '01')].join('\n') + '\n')
      fs.writeFileSync(path.join(dir, 'tcp6'), [procHeader, procLine(9877, '0A')].join('\n') + '\n')
      fs.writeFileSync(path.join(dir, 'udp'), [procHeader, procLine(9900, '07')].join('\n') + '\n')
      // udp6 missing: skipped
      expect([...listeningPorts(dir)].sort()).to.eql([9875, 9877, 9900])
    })
  })

  describe('plan', () => {
    it('closes a port of its own no bridge needs, after the bridges moved', () => {
      const plan = planFirewallPorts({ needed: [9877, 9878], owned: [9877, 9878, 9879] })
      expect(plan.close).to.eql([9879])
      expect(plan.leftovers).to.eql([])
      expect(plan.ownedBefore).to.eql([9877, 9878, 9879])
      expect(plan.ownedAfter).to.eql([9877, 9878])
    })

    it('never closes a port it did not open, once there is a list', () => {
      const plan = planFirewallPorts({ needed: [9877], owned: [9877], userPorts: [9877, 9884, 9900], listening: new Set() })
      expect(plan.close).to.eql([])
    })

    it('closes nothing while the bridges are not known', () => {
      const plan = planFirewallPorts({ needed: [], owned: [9877, 9878], userPorts: [9877, 9884], bridgesKnown: false })
      expect(plan.close).to.eql([])
      expect(plan.ownedAfter).to.eql([9877, 9878])
    })

    it('keeps the ports of firewallKeepPorts', () => {
      expect(planFirewallPorts({ needed: [9877], owned: [9877, 9879], keep: [9879] }).close).to.eql([])
      expect(planFirewallPorts({ needed: [9877], owned: undefined, keep: ['9884'], userPorts: [9877, 9884] }).close).to.eql([])
    })

    it('closes leftovers of older versions only on the first start, in the range, when nothing listens', () => {
      const userPorts = [2010, 8300, 1883, 8701, 9877, 9879, 9881, 9884, 9900, 9878, 9949, 9950, 9951]
      const plan = planFirewallPorts({ needed: [9877, 9878, 9950, 9951], owned: undefined, userPorts, listening: new Set([9900, 1883]) })
      // 9900 belongs to something that listens, 9950/9951 are stream ports, the rest is outside
      expect(plan.leftovers).to.eql([9879, 9881, 9884, 9949])
      expect(plan.close).to.eql([9879, 9881, 9884, 9949])
      expect(plan.ownedAfter).to.eql([9877, 9878, 9950, 9951])
    })
  })

  describe('configuration service', () => {
    const makeService = (settings = {}) => {
      const service = Object.create(ConfigurationService.prototype)
      const lines = []
      service.log = { debug () {}, info (...args) { lines.push(args.join(' ')) }, warn (...args) { lines.push(args.join(' ')) }, error () {} }
      service.loadSettings = () => ({ mappings: {}, ...settings })
      service.firewallStateDirectory = dir
      service.firewallConfFile = path.join(dir, 'firewall.conf')
      service.procNetDir = path.join(dir, 'proc')
      fs.mkdirSync(service.procNetDir, { recursive: true })
      fs.writeFileSync(path.join(service.procNetDir, 'tcp'), [procHeader, procLine(9900, '0A')].join('\n') + '\n')
      service.scripts = []
      service.result = true
      service.runFirewallTcl = (script, done) => { service.scripts.push(script); done(service.result) }
      return { service, lines }
    }
    const lists = (script) => [...script.matchAll(/foreach port \{([^}]*)\}/g)].map(match => match[1].split(' ').filter(Boolean).map(Number))

    it('closes leftovers on the first start and then only its own ports (scenario of #59)', () => {
      fs.writeFileSync(path.join(dir, 'firewall.conf'), 'USERPORTS = 2010 8300 1883 1884 8701 9877 9884 9878 9900\n')
      const { service, lines } = makeService()
      // first start with this version: bridges on 9877 and 9878
      service.bridges = [{ port: 9877 }, { port: 9878 }]
      service.ensureFirewallPorts()
      let [open, close] = lists(service.scripts[0])
      expect(open).to.eql([9877, 9878])
      expect(close).to.eql([9875, 9874, 49874, ...streamPorts(), 9884])
      expect(lines.join('\n')).to.contain('left open by an older version: 9884')
      expect(readOwnedPorts(dir)).to.eql([9877, 9878])

      // later starts do not look at USERPORTS any more
      fs.writeFileSync(path.join(dir, 'firewall.conf'), 'USERPORTS = 9877 9878 9885\n')
      service.ensureFirewallPorts()
      close = lists(service.scripts[1])[1]
      expect(close).not.to.contain(9885)

      // a third bridge, then the second one removed: after the restart the third is on 9878
      service.bridges = [{ port: 9877 }, { port: 9878 }, { port: 9879 }]
      service.ensureFirewallPorts()
      expect(readOwnedPorts(dir)).to.eql([9877, 9878, 9879])
      service.bridges = bridgePortsOnStart(['default', 'third']).map(port => ({ port }))
      service.ensureFirewallPorts()
      ;[open, close] = lists(service.scripts[3])
      expect(open).to.eql([9877, 9878])
      expect(close).to.contain(9879)
      expect(readOwnedPorts(dir)).to.eql([9877, 9878])
    })

    it('keeps a port in the list when the firewall script failed', () => {
      writeOwnedPorts(dir, [9877, 9878])
      const { service } = makeService()
      service.result = false
      service.bridges = [{ port: 9877 }]
      service.ensureFirewallPorts()
      expect(lists(service.scripts[0])[1]).to.contain(9878)
      expect(readOwnedPorts(dir)).to.eql([9877, 9878])
    })

    it('neither closes nor writes anything without bridges', () => {
      writeOwnedPorts(dir, [9877, 9878])
      fs.writeFileSync(path.join(dir, 'firewall.conf'), 'USERPORTS = 9877 9878 9884\n')
      const { service } = makeService()
      service.bridges = []
      service.ensureFirewallPorts()
      expect(lists(service.scripts[0])[1]).to.eql([9875, 9874, 49874, ...streamPorts()])
      expect(readOwnedPorts(dir)).to.eql([9877, 9878])
    })

    it('respects firewallKeepPorts, also for the fixed ports', () => {
      writeOwnedPorts(dir, [9877, 9879])
      const { service } = makeService({ firewallKeepPorts: [9879, 9875] })
      service.bridges = [{ port: 9877 }]
      service.ensureFirewallPorts()
      const close = lists(service.scripts[0])[1]
      expect(close).not.to.contain(9879)
      expect(close).not.to.contain(9875)
      expect(readOwnedPorts(dir)).to.eql([9877])
    })

    it('no longer closes the port of a removed bridge right away, the next list of bridges does', () => {
      const { service } = makeService()
      service.bridges = [{ id: 'other', port: 9878 }]
      service.loadSettings = () => ({ instances: { other: {} }, mappings: {} })
      service.saveSettings = () => {}
      service.bridgeWithId = () => service.bridges[0]
      const sent = []
      service.process = { send: (message) => sent.push(message.topic) }
      service.removeInstance('other')
      expect(service.scripts).to.eql([])
      expect(sent).to.eql(['reloadApplicances'])
    })

    it('runs one firewall script at a time, the next with the bridges known when the first ended', () => {
      const { service } = makeService()
      const pending = []
      service.runFirewallTcl = (script, done) => { service.scripts.push(script); pending.push(done) }
      // a new bridge: once for the save, then the server sends the new list of bridges
      service.bridges = [{ port: 9877 }]
      service.ensureFirewallPorts()
      service.bridges = [{ port: 9877 }, { port: 9878 }]
      service.ensureFirewallPorts()
      service.ensureFirewallPorts()
      expect(service.scripts.length).to.be(1)
      pending.shift()(true)
      expect(service.scripts.length).to.be(2)
      expect(lists(service.scripts[1])[0]).to.eql([9877, 9878])
      pending.shift()(true)
      expect(service.scripts.length).to.be(2)
      // the list written last is that of the last script: 9878 stays known as its own
      expect(readOwnedPorts(dir)).to.eql([9877, 9878])
    })

    it('is not blocked for good by an error while the script is put together', () => {
      const { service } = makeService()
      service.bridges = [{ port: 9877 }]
      service.loadSettings = () => { throw new Error('broken config.json') }
      expect(() => service.ensureFirewallPorts()).to.throwError(/broken/)
      service.loadSettings = () => ({ mappings: {} })
      service.ensureFirewallPorts()
      expect(service.scripts.length).to.be(1)
    })

    // runs the script in a real tclsh against a stand-in of libfirewall.tcl, where there is one
    const hasTclsh = childProcess.spawnSync('tclsh', [], { input: 'exit 0' }).status === 0
    ;(hasTclsh ? it : it.skip)('the firewall of the CCU ends up with the ports of the bridges only (tclsh)', () => {
      fs.writeFileSync(path.join(dir, 'firewall.conf'), 'USERPORTS = 2010 8300 1883 1884 8701 9877 9884 9878 9879 9900\n')
      const { service } = makeService()
      service.bridges = [{ port: 9877 }, { port: 9878 }]
      service.ensureFirewallPorts()
      const lib = path.join(dir, 'fake-libfirewall.tcl')
      fs.writeFileSync(lib, [
        'set Firewall_USER_PORTS $::env(PORTS)',
        'proc Firewall_loadConfiguration {} {}',
        'proc Firewall_saveConfiguration {} { puts saved }',
        'proc Firewall_configureFirewall {} { puts "applied $::Firewall_USER_PORTS" }'
      ].join('\n'))
      const run = (script, ports) => childProcess.execFileSync('tclsh', [], {
        input: script.replace('source /lib/libfirewall.tcl', `source {${lib}}`),
        env: { ...process.env, PORTS: ports }
      }).toString().trim()
      // 9879 and 9884 nothing listens on, 9900 is busy (fake /proc/net/tcp), the others are outside
      expect(run(service.scripts[0], '2010 8300 1883 1884 8701 9877 9884 9878 9879 9900')).to.be('saved\napplied 2010 8300 1883 1884 8701 9877 9878 9900')
      // the next start: nothing to change
      service.ensureFirewallPorts()
      expect(run(service.scripts[1], '2010 8300 1883 1884 8701 9877 9878 9900')).to.be('')
    })
  })
})

'use strict'

// #64: a system variable that is mapped but not in the helper program _hap_autotrigger_ of the CCU
// never reached Apple Home ("frozen"), likewise with a program that is not active or presses another
// key. The program was only built by "Update Trigger", and only with the box "Create/Update the CCU
// helper program." ticked, which a configuration of hap-homematic often had off. HomeKit-CCU now
// checks the program after each (re)load, builds it again when it does not fit and the box is on (a
// box never saved counts as on), and shows the state on the settings page, with "Repair".

const path = require('path')
const { pathToFileURL } = require('url')
const expect = require('expect.js')
const Rega = require(path.join(__dirname, '..', 'lib', 'HomeMaticRegaRequest.js'))
const HomeMaticCCU = require(path.join(__dirname, '..', 'lib', 'HomeMaticCCU.js'))
const Server = require(path.join(__dirname, '..', 'lib', 'Server.js'))
const ConfigurationService = require(path.join(__dirname, '..', 'lib', 'configurationsrv', 'ConfigurationService.js'))
const { HELPER_PROGRAM, INFO_PREFIX, isTriggerKey, autoUpdateOn, fingerprint, parseInfo, checkTrigger } = require(path.join(__dirname, '..', 'lib', 'util', 'variableTrigger.js'))
const loadModel = () => import(pathToFileURL(path.join(__dirname, '..', 'lib', 'configurationsrv', 'html', 'js', 'triggermodel.js')).href)

const KEY = 'HmIP-RF.HmIP-RCV-1:10.PRESS_SHORT'
const VARS = { HK_Test: { id: 8170, name: 'HK_Test', valuetype: 2, subtype: 2 }, HK_Test2: { id: 8171, name: 'HK_Test2', valuetype: 2, subtype: 2 } }
const variableWithName = (name) => VARS[name]
const program = (ids, { active = true, key = KEY } = {}) => ({ found: true, active, info: fingerprint(key, ids) })
const silent = { debug () {}, info () {}, warn () {}, error () {} }

describe('HomeKit-CCU helper program of the variable trigger (#64)', () => {
  describe('key and fingerprint', () => {
    it('takes only the key of a channel, not channel 0 of the virtual remote', () => {
      expect(isTriggerKey(KEY)).to.be(true)
      expect(isTriggerKey('BidCos-RF.BidCoS-RF:1.PRESS_SHORT')).to.be(true)
      expect(isTriggerKey('HmIP-RF.HmIP-RCV-1:0.PRESS_SHORT')).to.be(false)
      expect(isTriggerKey('HmIP-RF.HmIP-RCV-1:10.PRESS_LONG')).to.be(false)
      expect(isTriggerKey('x");dom.DeleteObject(y);("')).to.be(false)
      expect(isTriggerKey(undefined)).to.be(false)
    })

    it('counts a box that was never saved as on, only a saved false as off', () => {
      expect(autoUpdateOn({})).to.be(true)
      expect(autoUpdateOn(undefined)).to.be(true)
      expect(autoUpdateOn({ autoUpdateVarTriggerHelper: true })).to.be(true)
      expect(autoUpdateOn({ autoUpdateVarTriggerHelper: false })).to.be(false)
    })

    it('writes the key and the variables into the description, and reads them back', () => {
      const info = fingerprint(KEY, [8171, 8170, 8171])
      expect(info).to.be(INFO_PREFIX + ' [key=' + KEY + ' vars=8170,8171]')
      expect(parseInfo(info)).to.eql({ ours: true, key: KEY, ids: [8170, 8171] })
      expect(parseInfo(fingerprint(KEY, []))).to.eql({ ours: true, key: KEY, ids: [] })
    })

    it('knows a program of hap-homematic or of an older version, without what it watches', () => {
      expect(parseInfo('This program will autotrigger the variable updater for hap-homematic')).to.eql({ ours: true, key: undefined, ids: undefined })
      expect(parseInfo(INFO_PREFIX)).to.eql({ ours: true, key: undefined, ids: undefined })
      expect(parseInfo('my own program').ours).to.be(false)
    })
  })

  describe('check', () => {
    const check = (fields) => checkTrigger(Object.assign({ key: KEY, autoUpdate: true, mapped: ['HK_Test', 'HK_Test2'], variableWithName }, fields))

    it('is fine when the program is active, presses the key and has all variables', () => {
      const status = check({ program: program([8170, 8171]) })
      expect(status.problems).to.eql([])
      expect(status.needsRebuild).to.be(false)
      expect(status.variables).to.eql(['HK_Test', 'HK_Test2'])
    })

    it('names a mapped variable that is not in the program (the "frozen" variable)', () => {
      const status = check({ program: program([8170]) })
      expect(status.problems).to.eql(['variablesMissing'])
      expect(status.missing).to.eql(['HK_Test2'])
      expect(status.needsRebuild).to.be(true)
    })

    it('rebuilds a missing, inactive or old program and one with another key or more variables', () => {
      expect(check({ program: { found: false, active: false, info: '' } }).problems).to.eql(['programMissing'])
      expect(check({ program: program([8170, 8171], { active: false }) }).problems).to.eql(['programInactive'])
      expect(check({ program: { found: true, active: true, info: 'This program will autotrigger the variable updater for hap-homematic' } }).problems).to.eql(['programUnknown'])
      expect(check({ program: program([8170, 8171], { key: 'BidCos-RF.BidCoS-RF:1.PRESS_SHORT' }) }).problems).to.eql(['keyMismatch'])
      expect(check({ program: program([8170, 8171, 9999]) }).problems).to.eql(['variablesExtra'])
      ;[
        { found: false, active: false, info: '' },
        program([8170, 8171], { active: false }),
        program([8170, 8171], { key: 'BidCos-RF.BidCoS-RF:1.PRESS_SHORT' })
      ].forEach(p => expect(check({ program: p }).needsRebuild).to.be(true))
    })

    it('builds nothing without a valid key, without variables or when the CCU does not answer', () => {
      const noKey = check({ key: undefined, program: { found: false, active: false, info: '' } })
      expect(noKey.problems).to.contain('noKey')
      expect(noKey.needsRebuild).to.be(false)
      const channel0 = check({ key: 'HmIP-RF.HmIP-RCV-1:0.PRESS_SHORT', program: { found: false, active: false, info: '' } })
      expect(channel0.problems).to.contain('invalidKey')
      expect(channel0.needsRebuild).to.be(false)
      expect(check({ mapped: [], program: { found: false, active: false, info: '' } }).needsRebuild).to.be(false)
      const unreachable = check({ program: undefined })
      expect(unreachable.problems).to.eql(['ccuUnreachable'])
      expect(unreachable.needsRebuild).to.be(false)
    })

    it('leaves out a variable the CCU cache does not know, and says so', () => {
      const status = check({ mapped: ['HK_Test', 'HK_New'], program: program([8170]) })
      expect(status.variables).to.eql(['HK_Test'])
      expect(status.notInCCU).to.eql(['HK_New'])
      expect(status.problems).to.eql(['notInCCU'])
      expect(status.needsRebuild).to.be(false)
    })
  })

  describe('CCU', () => {
    let origScript
    let scripts
    let answers
    beforeEach(() => {
      origScript = Rega.prototype.script
      scripts = []
      answers = []
      Rega.prototype.script = async function (script) {
        scripts.push(script)
        const answer = answers.shift()
        if (answer instanceof Error) throw answer
        return answer
      }
    })
    afterEach(() => { Rega.prototype.script = origScript })

    const ccu = () => {
      const c = Object.create(HomeMaticCCU.prototype)
      c.log = silent
      c.ccuIP = '127.0.0.1'
      c.variableCallbacks = { HK_Old: [() => {}] }
      c.variableWithName = variableWithName
      return c
    }

    it('reads the program: found and active, its description', async () => {
      answers.push('found|true|' + fingerprint(KEY, [8170]))
      expect(await ccu().readTriggerProgram()).to.eql({ found: true, active: true, info: fingerprint(KEY, [8170]) })
      expect(scripts[0]).to.contain('dom.GetObject(ID_PROGRAMS).Get("' + HELPER_PROGRAM + '")')
      answers.push('found|false|x|y')
      expect(await ccu().readTriggerProgram()).to.eql({ found: true, active: false, info: 'x|y' })
      answers.push('missing')
      expect(await ccu().readTriggerProgram()).to.eql({ found: false, active: false, info: '' })
    })

    it('fails on an answer it does not know, so nothing is built from it', async () => {
      answers.push('')
      let error
      await ccu().readTriggerProgram().catch(e => { error = e })
      expect(error.message).to.contain('unexpected answer')
    })

    it('builds the program for the variables it is given, not for the registered listeners', async () => {
      answers.push('{"DpId":1040,"ChId":1037}', '')
      const ids = await ccu().updateCCUVarTrigger(KEY, ['HK_Test', 'HK_Test2', 'HK_Unknown'])
      expect(ids).to.eql([8170, 8171])
      const build = scripts[1]
      expect(build).to.contain('s_cond.LeftVal(8170);')
      expect(build).to.contain('s_cond.LeftVal(8171);')
      expect(build).not.to.contain('HK_Old')
      expect(build).to.contain('program.PrgInfo("' + fingerprint(KEY, [8170, 8171]) + '");')
      expect(build).to.contain('program.Active(true);')
      // the description with the fingerprint is the last one set
      expect(build.lastIndexOf('PrgInfo(')).to.be(build.indexOf('PrgInfo("' + fingerprint(KEY, [8170, 8171])))
    })

    it('builds nothing for channel 0 or a text that is no key', async () => {
      expect(await ccu().updateCCUVarTrigger('HmIP-RF.HmIP-RCV-1:0.PRESS_SHORT', ['HK_Test'])).to.be(undefined)
      expect(await ccu().updateCCUVarTrigger('x\');dom.DeleteObject(y);(\'', ['HK_Test'])).to.be(undefined)
      expect(scripts).to.eql([])
    })
  })

  describe('server', () => {
    // the program on the "CCU" changes when it is built
    const makeServer = (configuration, onCCU) => {
      const server = Object.create(Server.prototype)
      server.log = silent
      server._configuration = configuration
      const sent = []
      server._sendToConfigUI = (message) => sent.push(message)
      const built = []
      let current = onCCU
      server._ccu = {
        variableWithName,
        readTriggerProgram: async () => {
          if (current instanceof Error) throw current
          return current
        },
        updateCCUVarTrigger: async (key, names) => {
          built.push({ key, names })
          current = program(names.map(name => VARS[name].id), { key })
          return names.map(name => VARS[name].id)
        }
      }
      return { server, sent, built }
    }
    const config = (fields) => Object.assign({ VariableUpdateEvent: KEY, variables: ['HK_Test', 'HK_Test2'] }, fields)

    it('builds the program again when a mapped variable is missing (box never saved: on)', async () => {
      const { server, sent, built } = makeServer(config({}), program([8170]))
      const status = await server.checkVariableTrigger()
      expect(built).to.eql([{ key: KEY, names: ['HK_Test', 'HK_Test2'] }])
      expect(status.rebuilt).to.be(true)
      expect(status.problems).to.eql([])
      expect(sent.map(message => message.topic)).to.eql(['variableTriggerStatus'])
      expect(sent[0].status.problems).to.eql([])
    })

    it('does not touch the CCU when the program fits', async () => {
      const { server, built } = makeServer(config({ autoUpdateVarTriggerHelper: true }), program([8170, 8171]))
      const status = await server.checkVariableTrigger()
      expect(built).to.eql([])
      expect(status.rebuilt).to.be(undefined)
    })

    it('only reports with the box off, and builds it on "Repair"', async () => {
      const { server, sent, built } = makeServer(config({ autoUpdateVarTriggerHelper: false }), program([8170]))
      const status = await server.checkVariableTrigger()
      expect(built).to.eql([])
      expect(status.missing).to.eql(['HK_Test2'])
      expect(status.autoUpdate).to.be(false)
      expect(sent[0].status.needsRebuild).to.be(true)
      const repaired = await server.checkVariableTrigger({ force: true })
      expect(built.length).to.be(1)
      expect(repaired.problems).to.eql([])
    })

    it('builds nothing when the CCU does not answer', async () => {
      const { server, built } = makeServer(config({}), new Error('TimeOut'))
      const status = await server.checkVariableTrigger({ force: true })
      expect(built).to.eql([])
      expect(status.problems).to.eql(['ccuUnreachable'])
    })

    it('runs one check at a time: a reload and "Repair" do not build it twice', async () => {
      const { server, built } = makeServer(config({}), { found: false, active: false, info: '' })
      await Promise.all([server.checkVariableTrigger(), server.checkVariableTrigger()])
      expect(built.length).to.be(1)
    })

    it('sends the box as on to the settings page when it was never saved', () => {
      const server = Object.create(Server.prototype)
      server._configuration = config({})
      server._accessories = []
      server.configUI = {}
      server._ccu = { getRooms: () => [], getFunctions: () => [] }
      server.log = Object.assign({ getLogFile: () => '' }, silent)
      let message
      server._sendToConfigUI = (m) => { message = m }
      server._publishedAccessories = {}
      server.publishAccessoriesToConfigurationService()
      expect(message.autoUpdateVarTriggerHelper).to.be(true)
      server._configuration = config({ autoUpdateVarTriggerHelper: false })
      server.publishAccessoriesToConfigurationService()
      expect(message.autoUpdateVarTriggerHelper).to.be(false)
    })
  })

  describe('configuration service', () => {
    const makeService = () => {
      const service = Object.create(ConfigurationService.prototype)
      service.log = silent
      service.useAuth = false
      service.pluginVariables = []
      service.getVariableServiceList = () => []
      service.sendObjects = () => {}
      const saved = []
      service.loadSettings = () => ({ VariableUpdateEvent: KEY })
      service.saveSettings = (data) => saved.push(data)
      const sent = []
      service.process = { send: (message) => sent.push(message) }
      return { service, saved, sent }
    }
    const answer = () => ({ writeHead () {}, end (body) { this.body = JSON.parse(body) } })

    it('does not save channel 0 or another text as the trigger key', async () => {
      const { service, saved, sent } = makeService()
      const response = answer()
      await service.processApiCall({ method: 'saveVariableTrigger', datapoint: 'HmIP-RF.HmIP-RCV-1:0.PRESS_SHORT', autoUpdateVarTriggerHelper: 'true' }, response)
      expect(response.body).to.eql({ result: 'invalid key' })
      expect(saved).to.eql([])
      expect(sent).to.eql([])
    })

    it('asks the main process to build or to check the program', async () => {
      const { service, sent } = makeService()
      const repair = answer()
      await service.processApiCall({ method: 'repairVariableTrigger' }, repair)
      const check = answer()
      await service.processApiCall({ method: 'checkVariableTrigger' }, check)
      expect(repair.body).to.eql({ result: 'initiated' })
      expect(check.body).to.eql({ result: 'initiated' })
      expect(sent).to.eql([{ topic: 'createTrigger' }, { topic: 'checkTrigger' }])
    })

    it('passes the status of the main process on to the page', async () => {
      const { service } = makeService()
      let pushed = 0
      service.sendObjects = () => { pushed++ }
      const status = { key: KEY, problems: ['variablesMissing'], missing: ['HK_Test2'] }
      service.handleIncommingIPCMessage({ topic: 'variableTriggerStatus', status })
      expect(pushed).to.be(1)
      const list = answer()
      await service.processApiCall({ method: 'variablelist' }, list)
      expect(list.body.triggerStatus).to.eql(status)
    })
  })

  describe('settings page', () => {
    it('offers the keys of the virtual remotes without channel 0', async () => {
      const { triggerKeyOptions } = await loadModel()
      const keys = [{ ifName: 'HmIP-RF', channels: [{ name: 'HmIP-RCV-50 HmIP-RCV-1:0', address: 'HmIP-RCV-1:0' }, { name: 'HmIP-RCV-50 HmIP-RCV-1:10', address: 'HmIP-RCV-1:10' }] }]
      expect(triggerKeyOptions(keys)).to.eql([{ title: 'HmIP-RCV-50 HmIP-RCV-1:10', value: KEY }])
      expect(triggerKeyOptions(undefined)).to.eql([])
    })

    it('preselects only the saved key, otherwise an empty entry', async () => {
      const { triggerKeyChoice } = await loadModel()
      const options = [{ title: 'k1', value: 'HmIP-RF.HmIP-RCV-1:1.PRESS_SHORT' }, { title: 'k10', value: KEY }]
      expect(triggerKeyChoice(options, KEY, 'Select a key')).to.eql({ options, selected: KEY })
      const none = triggerKeyChoice(options, 'HmIP-RF.HmIP-RCV-1:0.PRESS_SHORT', 'Select a key')
      expect(none.selected).to.be('')
      expect(none.options[0]).to.eql({ title: 'Select a key', value: '' })
      expect(none.options.length).to.be(3)
    })

    it('shows what is wrong and offers "Repair" only when building helps', async () => {
      const { triggerStatusModel } = await loadModel()
      const fine = triggerStatusModel(checkTrigger({ key: KEY, autoUpdate: true, mapped: ['HK_Test'], variableWithName, program: program([8170]) }))
      expect(fine.level).to.be('ok')
      expect(fine.canRepair).to.be(false)
      expect(fine.lines.map(line => line.text)).to.eql(['The helper program is on the CCU and active.', 'All %s mapped variables are in the helper program.'])

      const frozen = triggerStatusModel(checkTrigger({ key: KEY, autoUpdate: false, mapped: ['HK_Test', 'HK_Test2'], variableWithName, program: program([8170]) }))
      expect(frozen.level).to.be('warning')
      expect(frozen.canRepair).to.be(true)
      const missing = frozen.lines.find(line => line.text.startsWith('Not in the helper program'))
      expect(missing.args).to.eql(['HK_Test2'])
      expect(frozen.lines.some(line => line.text.startsWith('The box to create and update'))).to.be(true)

      const unreachable = triggerStatusModel(checkTrigger({ key: KEY, autoUpdate: true, mapped: ['HK_Test'], variableWithName, program: undefined }))
      expect(unreachable.canRepair).to.be(false)
      expect(triggerStatusModel(undefined).level).to.be('unknown')
    })

    it('has a German text for every line of the status box', async () => {
      const fs = require('fs')
      const de = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'lib', 'configurationsrv', 'html', 'assets', 'de.json'), 'utf8'))
      const source = fs.readFileSync(path.join(__dirname, '..', 'lib', 'configurationsrv', 'html', 'js', 'triggermodel.js'), 'utf8')
      const texts = [...source.matchAll(/line\((?:true|false), '([^']+)'/g)].map(match => match[1])
      texts.push('The helper program has not been checked yet.')
      expect(texts.length).to.be.greaterThan(10)
      texts.forEach(text => expect(de[text]).to.be.a('string'))
    })
  })
})

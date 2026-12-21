'use strict'

// Saving the configuration or refreshing the CCU cache reloads all accessories. The list of the
// datapoints they listen to was emptied for that, the list of the variables was not: each reload
// added one more listener per variable, and the replaced accessories still got the variable events
// (#64: "var Update Event V_HzModus will be handled by 5 registered callback" after 4 reloads).

const path = require('path')
const expect = require('expect.js')
const { Service, Characteristic } = require('@homebridge/hap-nodejs')
const { startServer, shutdown, settle } = require(path.join(__dirname, 'helpers', 'sensorsHap.js'))

const NAME = 'V_HzModus'
const INSTANCES = { 'b6589fc6-ab0d-4c82-8f12-099d1c2d40ab': { name: 'test', user: '11:22:33:44:55:66', pincode: '123-456-789' } }

describe('HomeKit-CCU variable listeners on reload', () => {
  let server

  before(async () => {
    ;({ server } = await startServer('HmIP-STH.json'))
    server._ccu.variables = [{ id: 4712, name: NAME, valuetype: 2, subtype: 2 }]
    server._ccu.getVariableValue = async () => 'true'
    // no CCU to ask for its interfaces
    server._ccu._fetchInterfaces = async () => {}
    server._configuration.mappings[NAME + ':0'] = { Service: 'HomeMaticVariableBinarySensorAccessory', settings: { Type: 'Contact' } }
  })

  after(() => shutdown(server))

  // what Server.connectCCU does for a reload, for the variable alone
  async function reload () {
    server._keepBridgesForReload()
    await server._ccu.prepareConnections()
    server.powerUpBridges(INSTANCES, [], [{ name: NAME, address: NAME + ':0' }], [], [])
    server._retireUnusedBridges()
  }

  const contactState = () => server._variableAccessories[server._variableAccessories.length - 1]
    .getHomeKitAccessory().services.find(service => service.UUID === Service.ContactSensor.UUID)
    .getCharacteristic(Characteristic.ContactSensorState)

  it('keeps one listener per variable however often the accessories are reloaded', async () => {
    // a reload empties _variableAccessories, so the replaced ones are kept here
    const seen = []
    for (let i = 0; i < 4; i++) {
      await reload()
      seen.push(...server._variableAccessories)
    }
    expect(server._ccu.variableCallbacks[NAME].length).to.be(1)

    let handled = 0
    const replaced = seen.slice(0, -1)
    expect(replaced.length).to.be(3)
    replaced.forEach(accessory => { accessory.updateCharacteristic = () => { handled++ } })

    server._ccu.fireVariableEvent(NAME, 'false')
    await settle()
    expect(contactState().value).to.be(Characteristic.ContactSensorState.CONTACT_NOT_DETECTED)
    server._ccu.fireVariableEvent(NAME, 'true')
    await settle()
    expect(contactState().value).to.be(Characteristic.ContactSensorState.CONTACT_DETECTED)
    expect(handled).to.be(0) // no replaced accessory gets the events any more
  })
})

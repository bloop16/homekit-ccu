'use strict'

// A bool variable as sensor (HomeMaticVariableBinarySensorAccessory). The type Contact shows true
// as closed (contact detected), as hap-homematic did; for a variable like "heating on" that reads
// the wrong way round (#64). The setting "Reverse the values" turns a type around; without it a
// sensor stays as it was.

const path = require('path')
const expect = require('expect.js')
const { Service, Characteristic } = require('@homebridge/hap-nodejs')
const { startServer, shutdown, settle } = require(path.join(__dirname, 'helpers', 'sensorsHap.js'))
const { getCharacteristicValue } = require(path.join(__dirname, 'helpers', 'characteristicValue.js'))
const Appliance = require(path.join(__dirname, '..', 'lib', 'services', 'HomeMaticVariableBinarySensorAccessory.js'))

const NAME = 'V_HzModus'
const { CONTACT_DETECTED, CONTACT_NOT_DETECTED } = Characteristic.ContactSensorState

describe('HomeKit-CCU bool variable as sensor', () => {
  let server
  let current
  const built = []

  before(async () => {
    ;({ server } = await startServer('HmIP-STH.json'))
    // a bool variable (valuetype 2, subtype 2) whose value the test sets
    server._ccu.variables = [{ id: 4712, name: NAME, valuetype: 2, subtype: 2 }]
    server._ccu.getVariableValue = async (name) => current
  })

  after(() => {
    built.forEach(accessory => accessory.shutdown())
    shutdown(server)
  })

  // the accessory the way the server builds one for a mapped variable
  const variableAs = (settings) => {
    const accessory = new Appliance({ name: NAME, address: NAME + ':0' }, 'Variable', server, { name: NAME, settings })
    accessory.variable = server._ccu.variableWithName(NAME)
    accessory.nameInCCU = NAME
    accessory.init()
    built.push(accessory)
    return accessory
  }

  const characteristicOf = (accessory, serviceType, characteristicType) =>
    accessory.getHomeKitAccessory().services.find(service => service.UUID === serviceType.UUID).getCharacteristic(characteristicType)

  const read = (characteristic) => new Promise((resolve, reject) => getCharacteristicValue(characteristic, (error, value) => error ? reject(error) : resolve(value)))

  // the values the characteristic gets for the variable false, true, and read while true
  async function statesOf (characteristic) {
    server._ccu.fireVariableEvent(NAME, 'false')
    await settle()
    const off = characteristic.value
    server._ccu.fireVariableEvent(NAME, 'true')
    await settle()
    const on = characteristic.value
    current = 'true'
    return [off, on, await read(characteristic)]
  }

  it('shows a contact closed while the variable is on, as before', async () => {
    const contact = characteristicOf(variableAs({ Type: 'Contact' }), Service.ContactSensor, Characteristic.ContactSensorState)
    expect(await statesOf(contact)).to.eql([CONTACT_NOT_DETECTED, CONTACT_DETECTED, CONTACT_DETECTED])
  })

  it('shows a reversed contact open while the variable is on', async () => {
    const contact = characteristicOf(variableAs({ Type: 'Contact', reverse: true }), Service.ContactSensor, Characteristic.ContactSensorState)
    expect(await statesOf(contact)).to.eql([CONTACT_DETECTED, CONTACT_NOT_DETECTED, CONTACT_NOT_DETECTED])
  })

  it('takes the setting as text too, and keeps false as not reversed', async () => {
    const asText = characteristicOf(variableAs({ Type: 'Contact', reverse: 'true' }), Service.ContactSensor, Characteristic.ContactSensorState)
    expect(await statesOf(asText)).to.eql([CONTACT_DETECTED, CONTACT_NOT_DETECTED, CONTACT_NOT_DETECTED])
    const off = characteristicOf(variableAs({ Type: 'Contact', reverse: false }), Service.ContactSensor, Characteristic.ContactSensorState)
    expect(await statesOf(off)).to.eql([CONTACT_NOT_DETECTED, CONTACT_DETECTED, CONTACT_DETECTED])
  })

  it('turns the other types around too', async () => {
    const motion = characteristicOf(variableAs({ Type: 'Motion' }), Service.MotionSensor, Characteristic.MotionDetected)
    expect(await statesOf(motion)).to.eql([false, true, true])
    const reversed = characteristicOf(variableAs({ Type: 'Motion', reverse: true }), Service.MotionSensor, Characteristic.MotionDetected)
    expect(await statesOf(reversed)).to.eql([true, false, false])
  })
})

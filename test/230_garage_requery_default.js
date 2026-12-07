const path = require('path')
const expect = require('expect.js')
const Garage = require(path.join(__dirname, '..', 'lib', 'services', 'HomeMaticSPGarageDoorAccessory.js'))

// loadSettings only reads the settings of the device; a stand-in with them is enough
function loadSettings (settings) {
  const accessory = {
    log: { error () {}, debug () {} },
    debugLog () {},
    getDeviceSettings: (key, fallback) => (key === undefined) ? settings : (settings[key] !== undefined ? settings[key] : fallback),
    isDatapointAddressValid: () => true
  }
  Garage.prototype.loadSettings.call(accessory)
  return accessory
}

describe('Garage door: sensor requery time', () => {
  const base = { address_sensor_close: 'HmIP-RF.0000DA498D137D:1.STATE', address_actor_open: 'BidCos-RF.OEQ1014747:1.STATE' }

  it('is 5 seconds without a saved value, the default the settings page shows', () => {
    expect(loadSettings(base).sensor_requery_time).to.be(5)
  })

  it('is the default the settings page shows', () => {
    expect(Garage.configurationItems().sensor_requery_time.default).to.be(loadSettings(base).sensor_requery_time)
  })

  it('is the saved value when there is one', () => {
    expect(loadSettings(Object.assign({ sensor_requery_time: 12 }, base)).sensor_requery_time).to.be(12)
  })
})

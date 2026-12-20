/*
 * File: ConfigurationService.js
 * Project: homekit-ccu
 * File Created: Tuesday, 10th March 2020 7:15:57 pm
 * Author: Thomas Kluge (th.kluge@me.com)
 * -----
 * The MIT License (MIT)
 *
 * Copyright (c) Thomas Kluge <th.kluge@me.com> (https://github.com/thkl)
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in
 * all copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
 * THE SOFTWARE.
 * ==========================================================================
 */
const os = require('os')
const path = require('path')
const fs = require('fs')
const crypto = require('crypto')
const http = require('http')
const https = require('https')
const url = require('url')
const qs = require('querystring')
const uuid = require('@homebridge/hap-nodejs').uuid
const Rega = require(path.join(__dirname, '..', 'HomeMaticRegaRequest.js'))
const hapIds = require(path.join(__dirname, '..', 'util', 'hapIds.js'))
const { upgradeConfigVersion } = require(path.join(__dirname, '..', 'util', 'configMigration.js'))
const { normalizeInstance, removeInstanceFrom } = require(path.join(__dirname, '..', 'util', 'mappingInstances.js'))
const { stageRestoredPersist } = require(path.join(__dirname, '..', 'util', 'hapPersist.js'))
const { unsafeArchiveEntries, backupFileName } = require(path.join(__dirname, '..', 'util', 'backupArchive.js'))
const { sameIdentityAs } = require(path.join(__dirname, '..', 'util', 'accessoryIdentity.js'))
const { SWITCH_SERVICE, coveringAddress } = require(path.join(__dirname, '..', 'util', 'combinedChannels.js'))
const { buildDeviceCatalog, serviceOptions } = require(path.join(__dirname, '..', 'util', 'newDeviceCatalog.js'))
const { orderedServicesForChannel } = require(path.join(__dirname, '..', 'util', 'defaultServices.js'))
const { withNativeSettingDefaults, completeNewMappingSettings } = require(path.join(__dirname, '..', 'util', 'newMappingDefaults.js'))
const { serviceClassFile } = require(path.join(__dirname, '..', 'util', 'serviceClass.js'))
const { withoutSecrets, redactText } = require(path.join(__dirname, '..', 'util', 'logSecrets.js'))
const { readGroups } = require(path.join(__dirname, '..', 'util', 'ccuGroups.js'))
const { decodeImage } = require(path.join(__dirname, '..', 'util', 'doorbellImage.js'))
const { FfmpegInstaller } = require(path.join(__dirname, '..', 'util', 'ffmpegInstaller.js'))
const { streamPorts } = require(path.join(__dirname, '..', 'services', 'camera', 'udpPort.js'))
const { isTriggerKey } = require(path.join(__dirname, '..', 'util', 'variableTrigger.js'))
const { OWNED_PORTS_FILE, readOwnedPorts, writeOwnedPorts, readUserPorts, listeningPorts, planFirewallPorts } = require(path.join(__dirname, '..', 'util', 'firewallPorts.js'))
const { EventChannel } = require(path.join(__dirname, '..', 'util', 'eventChannel.js'))
const { readLogTail, LEVELS: LOG_LEVELS } = require(path.join(__dirname, '..', 'util', 'logTail.js'))
const childProcess = require('child_process')

const DEFAULT_RCD_SCRIPT = '/etc/config/rc.d/homekit-ccu'
const RESTART_DELAY_MS = 500
const MAX_RESTORE_SIZE = 20 * 1024 * 1024
// a doorbell picture (util/doorbellImage.js takes at most 10 MB)
const MAX_PICTURE_SIZE = 10 * 1024 * 1024
const LOCALHOST = '127.0.0.1'
// a validated CCU session is trusted for this long before the CCU is asked again
const SESSION_CACHE_MS = 30 * 1000
// the helper program of the variable trigger (built by HomeMaticCCU.updateCCUVarTrigger)
const TRIGGER_HELPER_PROGRAM = '_hap_autotrigger_'
// the reason a mapping is refused when another channel of its type has its name on one of its bridges
const NAME_TAKEN = 'Another channel of this type already has this name on this bridge.'

// lowercase hostname of an Origin (with scheme) or Host (without) header, undefined if unparsable
function hostnameOf (value, hasScheme) {
  try {
    return new URL(hasScheme ? value : 'http://' + value).hostname.toLowerCase()
  } catch (e) {
    return undefined
  }
}

// A request without Origin (non-browser client, same-origin GET) is fine; a browser request
// from another page is accepted only when the Origin's hostname is the requested Host's
// hostname (scheme and port may differ, e.g. a page of the remote mode on another port).
function isSameOrigin (headers) {
  if (headers.origin === undefined) {
    return true
  }
  const originHost = hostnameOf(headers.origin, true)
  return Boolean(originHost) && originHost === hostnameOf(headers.host || '', false)
}

class ConfigurationService {
  constructor (logger) {
    this.log = logger
    // messages for the configuration UI, fetched by long polling (api method events)
    this.events = new EventChannel()
    // When running on the CCU (localhost), bind to 127.0.0.1 on port 39874
    // (lighttpd passes /addons/homekit-ccu/api/ of the WebUI to us, etc/homekit_ccu.conf).
    // When running remotely (-H flag), bind to 0.0.0.0 on port 9874 directly.
    this.ccuHost = process.env.UIX_CCUHOST || LOCALHOST
    this.isRemote = this.ccuHost !== LOCALHOST
    this.configServerPort = this.isRemote ? 9874 : 39874
    this.configServerBind = this.isRemote ? '0.0.0.0' : '127.0.0.1'

    this.contentTypesByExtension = {
      '.html': 'text/html; charset=utf-8',
      '.css': 'text/css; charset=utf-8',
      '.js': 'text/javascript; charset=utf-8',
      '.jpg': 'image/jpeg',
      '.png': 'image/png',
      '.json': 'application/json; charset=utf-8',
      '.mp3': 'audio/mpeg',
      '.gif': 'image/gif',
      '.gz': 'application/gzip',
      '.ico': 'image/x-icon',
      '.woff2': 'font/woff2',
      '.woff': 'font/woff',
      '.ttf': 'font/ttf',
      '.svg': 'image/svg+xml',
      '.md': 'text/plain; charset=utf-8',
      '.mp4': 'video/mp4'
    }
    this.programs = []
    this.variables = []
    this.pluginAccessories = []
    this.bridges = []
    this.allVariables = []
    this.compatibleDevices = []

    let config = this.loadSettings()
    if (config === undefined) {
      config = {}
    }
    // Every api call needs a valid CCU admin session unless useCCCAuthentication is
    // explicitly false (not recommended: then everyone on the LAN can use the api).
    this.useAuth = (config.useCCCAuthentication !== false) && (config.useCCCAuthentication !== 'false')
    this.validSessions = new Map()
    // TLS is only relevant in remote mode — on the CCU, lighttpd handles TLS
    // and proxies to us via plain HTTP
    this.useTLS = this.isRemote ? (config.useTLS || false) : false
    this.interfaceWatchdog = config.interfaceWatchdog || 300
    this.enableMonitoring = config.enableMonitoring || false
    this.disableHistory = config.disableHistory || false
    this.forceRefresh = false
  }

  shutdown () {
    this.events.close()
    this.server.close()
    this.log.close()
  }

  sendFile (unsafeSuffix, response) {
    const safeSuffix = path.normalize(unsafeSuffix).replace(/^(\.\.(\/|\\|$))+/, '')
    let safeFilePath = path.join(__dirname, 'html', safeSuffix)

    if (safeFilePath.endsWith('/')) {
      safeFilePath = path.join(safeFilePath, 'index.html')
    }

    const stat = fs.statSync(safeFilePath, { throwIfNoEntry: false })
    if (stat && stat.isFile()) {
      const contentType = this.contentTypesByExtension[path.extname(safeFilePath)]
      this.streamFile(safeFilePath, {
        'Content-Type': contentType || 'text/html',
        'Content-Length': stat.size,
        'Last-Modified': new Date()
      }, response)
    } else {
      this.log.warn('File not found %s', safeFilePath)
      response.writeHead(404, { 'Content-Type': 'text/plain' })
      response.end('ERROR File does not exist')
    }
  }

  // sends the file with status 200 once it is open; a read error becomes a 500 (or ends
  // the response if the headers are already out) instead of an unhandled 'error' event
  streamFile (filePath, headers, response) {
    const readStream = fs.createReadStream(filePath)
    readStream.on('open', () => {
      response.writeHead(200, headers)
      readStream.pipe(response)
    })
    readStream.on('error', (err) => {
      this.log.error('[Config] unable to read %s: %s', filePath, err.message)
      if (!response.headersSent) {
        response.writeHead(500, { 'Content-Type': 'text/plain' })
        response.end('ERROR unable to read file')
      } else {
        response.destroy(err)
      }
    })
  }

  sendJSON (object, response) {
    response.writeHead(200, {
      'Content-Type': 'application/json'
    })
    response.end(JSON.stringify(object))
  }

  handleHttpRequest (request, response) {
    const self = this
    // CORS headers for a page of the same host on another port (the CCU serves page and api on
    // one origin and needs none). Only the same host is allowed (see isSameOrigin;
    // guardForeignOrigins has already rejected every other origin).
    const origin = request.headers.origin
    if (origin && isSameOrigin(request.headers)) {
      response.setHeader('Access-Control-Allow-Origin', origin)
      response.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
      response.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-HomeKit-CCU-Session')
      response.setHeader('Vary', 'Origin')
    }

    if (request.method === 'OPTIONS') {
      response.writeHead(204)
      response.end()
      return
    }

    if (request.url === '/restore/' && request.method.toLowerCase() === 'post') {
      self.processRestore(request, response)
    } else if (request.url === '/upload/' && request.method.toLowerCase() === 'post') {
      self.processPictureUpload(request, response)
    } else
      if (request.method === 'POST') {
        let body = ''
        request.on('data', (data) => {
          body += data
          if (body.length > 1e6) {
            request.connection.destroy()
          }
        })

        request.on('end', () => {
          // eslint-disable-next-line n/no-deprecated-api -- legacy parser kept on purpose (behavior-preserving)
          const parsed = url.parse(request.url, true)
          const post = qs.parse(body)
          const filename = parsed.pathname
          if (filename === '/api/') {
            self.processApiCall(post, response).catch(e => self.handleApiError(e, response))
          } else {
            self.sendFile(filename, response)
          }
        })
      } else {
        // eslint-disable-next-line n/no-deprecated-api -- legacy parser kept on purpose (behavior-preserving)
        const parsed = url.parse(request.url, true)
        const filename = parsed.pathname
        if (filename === '/api/') {
          self.processApiCall(parsed.query, response).catch(e => self.handleApiError(e, response))
        } else {
          self.sendFile(filename, response)
        }
      }
  }

  /**
   * Without the session check (useCCCAuthentication off) a web page could rebind its own domain to
   * this host and use the api (DNS rebinding); then only requests to an own address or name count.
   */
  isKnownHost (headers) {
    if (this.useAuth) {
      return true
    }
    const host = hostnameOf(headers.host || '', false)
    if (!host) {
      return false
    }
    const own = String(os.hostname()).toLowerCase()
    const addresses = Object.values(os.networkInterfaces()).flat().map(entry => String(entry.address).toLowerCase())
    const known = ['localhost', '127.0.0.1', '[::1]', own, String(this.ccuHost).toLowerCase()].concat(addresses, addresses.map(address => '[' + address + ']'))
    return known.includes(host) || host.startsWith(own + '.')
  }

  // Runs before handleHttpRequest: a request (or websocket upgrade) from a page of
  // another host is refused outright, so no other site can drive the api from a browser.
  guardForeignOrigins (server) {
    const refuse = {
      request: (request, response) => {
        response.writeHead(403, { 'Content-Type': 'application/json' })
        response.end(JSON.stringify({ error: 'Forbidden' }))
      },
      upgrade: (request, socket) => {
        socket.on('error', () => {})
        socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n')
      }
    }
    Object.keys(refuse).forEach((event) => {
      const listeners = server.listeners(event).slice()
      server.removeAllListeners(event)
      server.on(event, (request, ...rest) => {
        if ((!isSameOrigin(request.headers)) || (!this.isKnownHost(request.headers))) {
          this.log.warn('[Config] refused %s %s from origin %s', request.method, redactText(JSON.stringify(request.url)), JSON.stringify(request.headers.origin))
          refuse[event](request, ...rest)
          return
        }
        listeners.forEach(listener => listener.call(server, request, ...rest))
      })
    })
  }

  async run () {
    const self = this
    const serverHandler = (request, response) => this.handleHttpRequest(request, response)

    this.log.info('[Config] launching configuration service')
    const keyFile = '/etc/config/server.pem'
    const certFile = '/etc/config/server.pem'
    if ((this.useTLS === true) && (fs.existsSync(keyFile)) && (fs.existsSync(certFile))) {
      // Just use Homematics TLS Certificate :o)
      const privateKey = fs.readFileSync(keyFile, 'utf8')
      const certificate = fs.readFileSync(certFile, 'utf8')
      const credentials = { key: privateKey, cert: certificate }
      try {
        this.server = https.createServer(credentials, serverHandler)
      } catch (e) {
        // fallback
        this.server = http.createServer(serverHandler)
      }
    } else {
      this.server = http.createServer(serverHandler)
    }

    this.guardForeignOrigins(this.server)

    this.server.listen(this.configServerPort, this.configServerBind, () => {
      self.log.info('[Config] running %s configuration server on port %s', (this.useTLS ? 'secure' : ''), self.configServerPort)
    })

    self.log.info('Config Start heartBeat')
    this.heartBeat()
    self.log.info('Config Server is running')
  }

  /** a message for every configuration UI (api method events) */
  sendMessageToSockets (message) {
    this.events.broadcast(message)
  }

  /**
   * The long poll of a configuration UI: a new client (unknown or no id, e.g. after a restart)
   * starts with the system info ('ackn'), then gets the queued messages.
   */
  async pollEvents (clientId, response) {
    let client = clientId
    if (!this.events.has(client)) {
      // the system info first: a failure must not leave a client behind
      const payload = await this.getSystemInfo()
      client = this.events.register()
      this.events.push(client, { message: 'ackn', payload })
    }
    const drop = this.events.poll(client, (messages) => this.sendJSON({ client, messages }, response))
    response.on('close', drop)
  }

  fetchVersion () {
    const packageFile = path.join(__dirname, '..', '..', 'package.json')
    this.log.debug('[Config] Check Version from %s', packageFile)
    if (fs.existsSync(packageFile)) {
      try {
        this.packageData = JSON.parse(fs.readFileSync(packageFile))
        this.log.debug('[Config] version is %s', this.packageData.version)
        return this.packageData.version
      } catch (e) {
        return 'no version found'
      }
    }
    return 'no version found'
  }

  getSupportData (address) {
    // first get the device file
    const deviceFile = path.join(process.env.UIX_CONFIG_PATH, 'devices.json')
    if (fs.existsSync(deviceFile)) {
      try {
        const objDev = JSON.parse(fs.readFileSync(deviceFile))
        const result = {}
        if ((objDev) && (objDev.devices)) {
          objDev.devices.forEach(device => {
            let id = 1000
            // make it random
            const digits = Math.floor(Math.random() * 9000000000) + 1000000000
            const dummyAdr = digits.toString() + 'ABCD'
            if (device.address === address) {
              result.devices = []
              const tmpD = {
                id,
                intf: 0,
                intfName: '',
                name: device.type,
                address: dummyAdr,
                type: device.type,
                channels: []
              }
              id = id + 1
              device.channels.forEach(channel => {
                const chn = channel.address.split(':').slice(1, 2)[0]
                const tmpC = {
                  id,
                  name: dummyAdr + ':' + chn,
                  intf: 0,
                  address: dummyAdr + ':' + chn,
                  type: channel.type,
                  access: channel.access
                }
                tmpD.channels.push(tmpC)
                id = id + 1
              })
              result.devices.push(tmpD)
            }
          })
          return result
        }
      } catch (e) {
        return 'error while creating the file ' + e.stack
      }
    }
    return 'devices.json not found'
  }

  async getSystemInfo () {
    const result = {}
    result.cpu = os.cpus()
    result.mem = os.freemem()
    result.uptime = os.uptime()
    result.hapuptime = process.uptime()
    if (!this._version) {
      this._version = this.fetchVersion()
    }
    result.version = this._version
    result.debug = this.log.isDebugEnabled()
    result.useAuth = this.useAuth
    result.useTLS = this.useTLS
    result.isRemote = this.isRemote
    result.enableMonitoring = this.enableMonitoring
    result.disableHistory = this.disableHistory
    result.forceRefresh = this.forceRefresh
    result.interfaceWatchdog = this.interfaceWatchdog
    this.forceRefresh = false
    return result
  }

  /**
   * Empties the log and removes its part moved to <file>.1 (Clear log in the log view). The file
   * is emptied, not removed: every writer appends, so the add-on and the rc.d script write on
   * from its start. The first line of the new log says who emptied it.
   */
  async clearLog () {
    if (!this.logfile) {
      return { result: 'no log' }
    }
    try {
      await fs.promises.truncate(this.logfile, 0)
      await fs.promises.rm(this.logfile + '.1', { force: true })
    } catch (e) {
      this.log.error('[Config] clearing the log failed: %s', e.message)
      return { result: 'failed', reason: e.code || e.message }
    }
    this.log.info('[Config] the log was cleared on the settings page')
    return { result: 'cleared' }
  }

  handleApiError (e, response) {
    this.log.error('[Config] api call failed: %s', e.stack || e)
    if (!response.headersSent) {
      response.writeHead(500, 'Internal Server Error')
    }
    response.end()
  }

  restartSystem () {
    return this.runRcdCommand('restart')
  }

  // deletes the configuration and the HomeKit pairing; the rc.d script stops the add-on for that
  resetSystem () {
    return this.runRcdCommand('reset')
  }

  runRcdCommand (command) {
    // HOMEKIT_CCU_RCD is read here, not when the module is loaded: a test that points it at a
    // scratch script works whichever test file loaded the module first
    const rcdScript = process.env.HOMEKIT_CCU_RCD || DEFAULT_RCD_SCRIPT
    if (!fs.existsSync(rcdScript)) {
      this.log.error('[Config] %s not available (no rc.d script at %s)', command, rcdScript)
      return false
    }
    this.log.info('[Config] running %s %s in %sms', rcdScript, command, RESTART_DELAY_MS)
    setTimeout(() => {
      try {
        // The rc.d script stops this process and its parent, so it runs detached
        // with ignored stdio (its log output would otherwise hit a closed pipe).
        const child = childProcess.spawn(rcdScript, [command], { detached: true, stdio: 'ignore' })
        child.on('error', (err) => this.log.error('[Config] %s via %s failed: %s', command, rcdScript, err.message))
        child.unref()
      } catch (err) {
        this.log.error('[Config] %s via %s failed: %s', command, rcdScript, err.message)
      }
    }, RESTART_DELAY_MS)
    return true
  }

  deviceWithUUID (uuid) {
    let result
    this.pluginAccessories.forEach(device => {
      if (device.UUID === uuid) {
        result = device
      }
    })
    return result
  }

  specialDeviceWithUUID (uuid) {
    let result
    this.pluginSpecial.forEach(device => {
      if (device.UUID === uuid) {
        result = device
      }
    })
    return result
  }

  bridgeWithId (uuid) {
    let result
    this.bridges.forEach(bridge => {
      if (bridge.id === uuid) {
        result = bridge
      }
    })
    return result
  }

  variableWithName (varName) {
    let result
    this.allVariables.forEach(variable => {
      if ((variable.isCompatible === true) && (variable.name === varName)) {
        result = variable
      }
    })
    return result
  }

  programWithName (progName) {
    let result
    this.compatiblePrograms.forEach(program => {
      if (program.name === progName) {
        result = program
      }
    })
    return result
  }

  serviceSettingsFor (channelAddress) {
    const result = {}
    result.service = []
    const self = this
    if (this.compatibleDevices) {
      const found = this.deviceAndChannelFor(channelAddress)
      if (found) {
        // native default first (util/defaultServices.js), new mappings get native setting defaults
        const storedMapping = this.storedMappingFor(channelAddress)
        const offered = orderedServicesForChannel(self.services, found.device.type, found.channel.type)
        // a channel that offers only some services (a doorbell) still shows the one it is mapped to
        const stored = storedMapping && (self.services[found.channel.type] || []).find(item => item.serviceClazz === storedMapping.Service)
        if (stored && !offered.some(item => item.serviceClazz === stored.serviceClazz)) {
          offered.push(stored)
        }
        offered.forEach(item => {
          result.service.push(withNativeSettingDefaults(item, found.device.type, storedMapping))
        })
      }
      if (this.pluginSpecial) {
        // also map the special devices
        this.pluginSpecial.forEach(spdevice => {
          const chadr = spdevice.serial + ':' + spdevice.channel
          if (chadr === channelAddress) {
            // find service
            self.services.SPECIAL.forEach(item => {
              result.service.push(item)
            })
          }
        })
      }
    }
    return result
  }

  /** the compatible device and channel with this channel address, undefined if unknown */
  deviceAndChannelFor (channelAddress) {
    const device = (this.compatibleDevices || []).find(dev =>
      (dev.channels || []).some(channel => channel.address === channelAddress))
    return device ? { device, channel: device.channels.find(channel => channel.address === channelAddress) } : undefined
  }

  /** the CCU channel type of an address, undefined when it is no known channel */
  channelTypeOf (channelAddress) {
    const found = this.deviceAndChannelFor(channelAddress)
    return found ? found.channel.type : undefined
  }

  /** the mapping stored in config.json for this address, undefined if there is none */
  storedMappingFor (address, config = this.loadSettings()) {
    const mappings = (config && config.mappings) || {}
    return mappings[address]
  }

  getVariableServiceList () {
    const result = []
    if ((this.services) && (this.services.VARIABLE)) {
      this.services.VARIABLE.forEach(item => {
        result.push(item)
      })
    }
    return result
  }

  loadSettings () {
    const configFile = path.join(process.env.UIX_CONFIG_PATH, 'config.json')
    if (fs.existsSync(configFile)) {
      return JSON.parse(fs.readFileSync(configFile))
    }
    return undefined
  }

  saveSettings (configData) {
    const configFile = path.join(process.env.UIX_CONFIG_PATH, 'config.json')
    fs.writeFileSync(configFile, JSON.stringify(configData, ' ', 1))
  }

  loadGraph (graph) {
    const hostname = os.hostname()
    const result = []
    const key = graph.item
    const id = graph.id
    if (id) {
      const hdidParts = id.split(':')
      if (hdidParts.length > 1) {
        const config = this.loadSettings()
        let cachePath = config.cache

        if (cachePath !== undefined) {
          cachePath = path.join(cachePath, 'evehistory')
        } else {
          cachePath = process.env.UIX_CONFIG_PATH
        }

        const filename = hostname + '_' + hdidParts[0] + '_' + hdidParts[1] + '_persist.json'
        const filePath = path.join(cachePath, filename)
        if (fs.existsSync(filePath)) {
          try {
            const dta = JSON.parse(fs.readFileSync(filePath))
            if ((dta) && (dta.history)) {
              // filter only the last 24 hours

              const ts = Math.round(new Date().getTime() / 1000)
              const tsYesterday = ts - (24 * 3600)

              const filtered = dta.history.filter(item => item.time > tsYesterday)
              filtered.forEach((item) => {
                if (item[key]) {
                  result.push({ timestamp: item.time, value: item[key] })
                }
              })
            }
          } catch (e) {
            this.log.error('[Config] parsing error for graph data %s', e)
          }
        } else {
          this.log.debug('[Config] unable to load graph data from %s', filePath)
        }
      }
    }
    return result
  }

  checkGraphes () {
    this.graphes = []
    const self = this
    const config = this.loadSettings()
    if ((config) && (config.mappings)) {
      Object.keys(config.mappings).forEach((mapping) => {
        const hkDeviceMapping = config.mappings[mapping]
        if ((hkDeviceMapping.settings) && (hkDeviceMapping.settings.showGraph) && (hkDeviceMapping.settings.showGraph !== 'DONT_SHOW')) {
          self.graphes.push({ id: mapping, item: hkDeviceMapping.settings.showGraph, name: hkDeviceMapping.name })
        }
      })
    }

    // check if we have saved files
    this.graphes.forEach((graph) => {
      const id = graph.id
      let cachePath = config.cache

      if (cachePath !== undefined) {
        cachePath = path.join(cachePath, 'evehistory')
      } else {
        cachePath = process.env.UIX_CONFIG_PATH
      }

      const hostname = os.hostname()
      const hdidParts = id.split(':')
      if (hdidParts.length > 1) {
        const filename = hostname + '_' + hdidParts[0] + '_' + hdidParts[1] + '_persist.json'
        const filePath = path.join(cachePath, filename)
        self.log.debug('Check Historyfile %s', filePath)
        if (!fs.existsSync(filePath)) {
          self.log.warn('File not exists removing graph')
          self.graphes = self.graphes.filter(item => item.id !== id)
        }
      }
    })
  }

  async saveDevice (data) {
    const name = data.name
    let channel = data.address
    let isSpecial

    if (channel === 'new:special') {
      isSpecial = uuid.generate('special_' + name)
      channel = isSpecial + ':0'
    }

    const settings = (data.settings) ? JSON.parse(data.settings) : {}

    let instance = uuid.generate('0')

    if (settings.instanceIDs !== undefined) {
      this.log.debug('[Config] settings up instances')
      instance = []
      Object.keys(settings.instanceIDs).forEach((oKey) => {
        instance.push(settings.instanceIDs[oKey])
      })
      // one bridge: store its id, an array only for a device on several bridges
      instance = normalizeInstance(instance)
    } else {
      // if not in settings ... so use the first we'vfound
      if (data['instanceIDs[0]']) {
        instance = data['instanceIDs[0]']
      }
    }

    const service = data.serviceClass

    if ((name) && (channel) && (service)) {
      let configData = this.loadSettings()
      // generate the containers if not here yet
      if (configData === undefined) {
        configData = {}
      }
      if (configData.mappings === undefined) {
        configData.mappings = {}
      }

      if (configData.channels === undefined) {
        configData.channels = []
      }

      // a special device is identified by its name: a second one with this name would replace the first
      if ((isSpecial !== undefined) && (configData.mappings[channel] !== undefined)) {
        return { result: 'error saving', reason: 'A special device with this name exists already.' }
      }

      // There is a Special Array so put this also in
      if (isSpecial !== undefined) {
        if (configData.special === undefined) {
          configData.special = []
        }
        configData.special.push(isSpecial)
      }

      // remove settings which are not part of the class settings
      const clazzFile = serviceClassFile(service)
      if (clazzFile !== undefined) {
        const oClazz = require(clazzFile)
        const oClazzSettings = await oClazz.configurationItems()
        Object.keys(settings).forEach((key) => {
          if (Object.keys(oClazzSettings).indexOf(key) === -1) {
            delete settings[key]
            this.log.debug('[Config] removed %s which is not part of %s settings.', key, service)
          }
        })
        // settings that cannot work are refused with the reason, e.g. a video source that is no URL
        const invalid = (typeof oClazz.validateSettings === 'function') ? oClazz.validateSettings(settings) : undefined
        if (invalid) {
          return { result: 'error saving', reason: invalid }
        }
      } else {
        // only a class of lib/services, never a path (util/serviceClass.js)
        this.log.warn('[Config] refused unknown service class %s', JSON.stringify(service))
        return { result: 'error saving', reason: 'unknown service' }
      }

      // two channels of one type with the same name would get the same accessory id on a bridge
      const taken = (isSpecial === undefined)
        ? sameIdentityAs(configData.mappings, channel, { name, Service: service, instance }, this.channelTypeOf.bind(this))
        : undefined
      if (taken !== undefined) {
        this.log.warn('[Config] %s not saved, %s has the same type and name on this bridge', channel, taken)
        return { result: 'error saving', reason: NAME_TAKEN, address: taken }
      }

      // a new mapping stores the native settings (e.g. Outlet for a plug), a stored one keeps its own
      const found = this.deviceAndChannelFor(channel)
      const mappingSettings = found
        ? completeNewMappingSettings(service, found.device.type, settings, configData.mappings[channel])
        : settings

      // Add the mapping
      configData.mappings[channel] = {
        name,
        Service: service,
        instance,
        settings: mappingSettings
      }

      if (configData.channels.indexOf(channel) === -1) {
        // Add the Channel if not here .. otherwise just override the config
        configData.channels.push(channel)
      }
      // Save the stuff
      this.saveSettings(configData)
      return { result: 'saved' }
    } else {
      return { result: 'error saving' }
    }
  }

  /**
   * Checks new mappings { address, name, serviceClass, instanceIDs: [bridge ids], settings, combine }
   * against the stored mappings: every entry must name a channel of a compatible device without a
   * mapping and a service class that supports this channel; settings may only choose the values of
   * the service's choice settings. combine lists further free outputs of the same device that a
   * switch mapping takes into its accessory (util/combinedChannels.js). Returns { checked } or { error: { result, reason, address } } for the
   * first wrong entry. knownInstance(id) tells whether a bridge id exists (default: any id).
   */
  checkNewMappings (entries, mappings, knownInstance = () => true) {
    const checked = []
    // the entries checked so far, like stored mappings: a key is no button of a remote and a mapping of its own
    const planned = {}
    for (const entry of entries) {
      const address = (entry && typeof entry.address === 'string') ? entry.address : undefined
      const found = address ? this.deviceAndChannelFor(address) : undefined
      const services = found ? orderedServicesForChannel(this.services, found.device.type, found.channel.type) : []
      const name = (entry && typeof entry.name === 'string') ? entry.name.trim() : ''
      const instances = (entry && Array.isArray(entry.instanceIDs)) ? entry.instanceIDs.filter(id => (typeof id === 'string') && (id.length > 0)) : []
      let reason
      if (!found) {
        reason = 'unknown channel'
      } else if ((mappings[address] !== undefined) || (coveringAddress({ ...mappings, ...planned }, found.channel) !== undefined) || (planned[address] !== undefined)) {
        reason = 'channel already in HomeKit'
      } else if (!services.some(service => service.serviceClazz === entry.serviceClass)) {
        reason = 'service does not fit the channel'
      } else if (name.length === 0) {
        reason = 'missing name'
      } else if (instances.length === 0) {
        reason = 'missing instance'
      } else if (!instances.every(knownInstance)) {
        reason = 'unknown instance'
      } else if (sameIdentityAs({ ...mappings, ...planned }, address, { name, Service: entry.serviceClass, instance: instances }, this.channelTypeOf.bind(this)) !== undefined) {
        reason = NAME_TAKEN
      }
      const service = services.find(item => item.serviceClazz === entry.serviceClass)
      const settings = {}
      if ((reason === undefined) && (entry.settings !== undefined)) {
        const options = serviceOptions(service, found.device.type)
        const given = ((entry.settings !== null) && (typeof entry.settings === 'object')) ? entry.settings : undefined
        const unknown = given ? Object.keys(given).filter(key => !options.some(option => (option.key === key) && option.values.includes(given[key]))) : ['settings']
        if (unknown.length > 0) {
          reason = 'invalid setting ' + unknown[0]
        } else {
          Object.assign(settings, given)
        }
      }
      if ((reason === undefined) && (entry.combine !== undefined)) {
        reason = this.checkCombinedChannels(entry, found, mappings, planned)
        if (reason === undefined) {
          settings.channels = entry.combine.slice()
        }
      }
      if (reason !== undefined) {
        this.log.warn('[Config] new devices not saved, %s: %s', reason, address)
        return { error: { result: 'error saving', reason, address } }
      }
      checked.push({ address, name, service: entry.serviceClass, deviceType: found.device.type, settings, instance: normalizeInstance(instances) })
      planned[address] = { name, Service: entry.serviceClass, instance: instances, settings }
    }
    return { checked }
  }

  /** why the outputs a switch mapping wants to combine are not allowed, undefined when they are */
  checkCombinedChannels (entry, found, mappings, planned) {
    const combine = entry.combine
    if ((entry.serviceClass !== SWITCH_SERVICE) || (!Array.isArray(combine)) || (combine.length === 0)) {
      return 'invalid combination'
    }
    const serial = found.device.address
    for (const address of combine) {
      const other = (typeof address === 'string') ? this.deviceAndChannelFor(address) : undefined
      const fits = other && (other.device.address === serial) && (address !== entry.address) &&
        orderedServicesForChannel(this.services, other.device.type, other.channel.type).some(service => service.serviceClazz === SWITCH_SERVICE)
      if (!fits) {
        return 'invalid combination'
      }
      if ((mappings[address] !== undefined) || (planned[address] !== undefined) ||
        (coveringAddress({ ...mappings, ...planned }, other.channel) !== undefined) || (combine.indexOf(address) !== combine.lastIndexOf(address))) {
        return 'channel already in HomeKit'
      }
    }
    return undefined
  }

  /** adds checked new mappings (checkNewMappings) to configData */
  addNewMappings (configData, checked) {
    configData.mappings = configData.mappings || {}
    configData.channels = configData.channels || []
    checked.forEach(item => {
      configData.mappings[item.address] = {
        name: item.name,
        Service: item.service,
        instance: item.instance,
        settings: completeNewMappingSettings(item.service, item.deviceType, item.settings, undefined)
      }
      if (configData.channels.indexOf(item.address) === -1) {
        configData.channels.push(item.address)
      }
    })
  }

  /**
   * Adds the mappings the new device dialog chose, payload is a JSON array of new mappings (see
   * checkNewMappings). The whole list is refused when one entry is wrong, so a dialog never leaves
   * half of its devices behind.
   */
  saveNewDevices (payload) {
    let entries
    try {
      entries = JSON.parse(payload)
    } catch (e) {
      return { result: 'error saving', reason: 'invalid payload' }
    }
    if ((!Array.isArray(entries)) || (entries.length === 0)) {
      return { result: 'error saving', reason: 'invalid payload' }
    }
    const configData = this.loadSettings() || {}
    const { checked, error } = this.checkNewMappings(entries, configData.mappings || {})
    if (error) {
      return error
    }
    this.addNewMappings(configData, checked)
    this.saveSettings(configData)
    return { result: 'saved', count: checked.length }
  }

  /**
   * Carries out the plan of the setup assistant in one step, payload is JSON
   * { bridges: [{ key, id, name, roomId, roomIds }], devices: [{ ...new mapping, bridge: key }] }.
   * A bridge with an id is an existing one, the others are created without published devices
   * (publishDevices unset): Apple Home pairs the empty bridge first and asks for its room, the
   * devices follow with api method publish. Everything is checked before anything is saved.
   * Returns { result: 'saved', bridges: { key: bridge id }, count } or { result: 'error saving', reason }.
   */
  applyAssistant (payload) {
    let plan
    try {
      plan = JSON.parse(payload)
    } catch (e) {
      return { result: 'error saving', reason: 'invalid payload' }
    }
    const bridges = (plan && Array.isArray(plan.bridges)) ? plan.bridges : undefined
    const devices = (plan && Array.isArray(plan.devices)) ? plan.devices : undefined
    if ((!bridges) || (!devices)) {
      return { result: 'error saving', reason: 'invalid payload' }
    }
    const configData = this.loadSettings() || {}
    const instances = configData.instances || {}
    const names = new Set(Object.values(instances).map(instance => String(instance.name).toLowerCase()))
    const idOf = {}
    const created = {}
    const roomIdsOf = (value) => Array.isArray(value) ? value.map(id => parseInt(id)).filter(id => Number.isInteger(id)) : []
    for (const bridge of bridges) {
      const key = (bridge && typeof bridge.key === 'string') ? bridge.key : ''
      const name = (bridge && typeof bridge.name === 'string') ? bridge.name.trim() : ''
      if ((key === '') || (idOf[key] !== undefined)) {
        return { result: 'error saving', reason: 'invalid bridge key', bridge: key }
      }
      if (bridge.id !== undefined) {
        if (!Object.prototype.hasOwnProperty.call(instances, bridge.id)) {
          return { result: 'error saving', reason: 'unknown instance', bridge: key }
        }
        idOf[key] = bridge.id
      } else {
        if ((name === '') || names.has(name.toLowerCase())) {
          return { result: 'error saving', reason: 'bridge name missing or not unique', bridge: key }
        }
        names.add(name.toLowerCase())
        const id = uuid.generate('assistant ' + name + ' ' + Math.random())
        const roomId = parseInt(bridge.roomId)
        created[id] = { name, user: this.randomMac(), pincode: this.generatePin(), setupID: this.generateSetupID() }
        if (Number.isInteger(roomId)) {
          created[id].roomId = roomId
        }
        const roomIds = roomIdsOf(bridge.roomIds)
        if (roomIds.length > 0) {
          created[id].roomIds = roomIds
        }
        idOf[key] = id
      }
    }
    const entries = devices.map(device => ({ ...device, instanceIDs: [idOf[device && device.bridge]].filter(Boolean) }))
    const { checked, error } = this.checkNewMappings(entries, configData.mappings || {})
    if (error) {
      return error
    }
    configData.instances = { ...instances, ...created }
    this.addNewMappings(configData, checked)
    this.saveSettings(configData)
    if (Object.keys(created).length > 0) {
      this.ensureFirewallPorts()
    }
    this.process.send({ topic: 'reloadApplicances' })
    return { result: 'saved', bridges: idOf, created: Object.keys(created), count: checked.length }
  }

  savePublishingFlag (bridges) {
    const self = this
    const configData = this.loadSettings() || { instances: { 0: { name: 'default' } } }
    bridges.forEach(bridgeId => {
      self.log.debug('[Config] savePublishingFlag %s', bridgeId)
      // only own keys: an id like __proto__ must not reach Object.prototype
      if (Object.prototype.hasOwnProperty.call(configData.instances, bridgeId)) {
        configData.instances[bridgeId].publishDevices = true
      }
    })
    // config.json holds the setup codes, so it is not written to the log
    this.saveSettings(configData)
  }

  randomMac () {
    let mac = '12:34:56'

    for (let i = 0; i < 6; i++) {
      if (i % 2 === 0) mac += ':'
      mac += Math.floor(Math.random() * 16).toString(16)
    }

    return mac.toUpperCase()
  }

  generatePin () {
    return hapIds.generatePin()
  }

  generateSetupID () {
    return hapIds.generateSetupID()
  }

  createInstance (query) {
    const self = this
    return new Promise((resolve, reject) => {
      const name = query.name
      const publish = query.publish
      const roomId = (query.roomId) ? parseInt(query.roomId) : undefined
      let configData = this.loadSettings()
      if (configData === undefined) {
        configData = {}
      }
      if (configData.instances === undefined) {
        configData.instances = {}
      }
      let isUnique = true
      Object.keys(configData.instances).forEach(bridgeId => {
        const bridge = configData.instances[bridgeId]
        if (bridge.name === name) {
          isUnique = false
        }
      })
      if (isUnique === true) {
        const newUUID = uuid.generate(String(Math.random()))
        const mac = self.randomMac()
        configData.instances[newUUID] = { name, user: mac, pincode: self.generatePin(), roomId, setupID: self.generateSetupID() }
        self.saveSettings(configData)
        self.ensureFirewallPorts()
      } else {
        reject(new Error('name not unique'))
      }
      if ((publish === true) || (publish === 'true')) {
        self.process.send({
          topic: 'reloadApplicances'
        })
      }
      setTimeout(() => {
        resolve(self.bridges)
      }, 2000)
    })
  }

  removeInstance (uuid) {
    const bridge = this.bridgeWithId(uuid)
    if ((bridge !== undefined) && (bridge.id !== 'b6589fc6-ab0d-4c82-8f12-099d1c2d40ab')) {
      // first set all devices to the default bridge
      const config = this.loadSettings()
      if (config.mappings !== undefined) {
        Object.keys(config.mappings).forEach(deviceId => {
          const device = config.mappings[deviceId]
          // instance is a bridge id or an array of them (device on several bridges)
          device.instance = removeInstanceFrom(device.instance, uuid, 'b6589fc6-ab0d-4c82-8f12-099d1c2d40ab')
        })
      }
      delete config.instances[uuid]
      this.saveSettings(config)
      // its port is closed once the server sent the new list of bridges (ensureFirewallPorts):
      // the bridges after it may take other ports then
      this.process.send({
        topic: 'reloadApplicances'
      })
    }
  }

  removeDeletedDevice (channelID) {
    const configData = this.loadSettings()
    this.log.debug('[Config] will remove deleted device with address %s', channelID)
    if ((configData) && (configData.channels)) {
      const index = configData.channels.indexOf(channelID)
      if (index > -1) {
        this.log.debug('[Config] channel data found .. remove')
        configData.channels.splice(index, 1)
      }
    }
    if ((configData) && (configData.mappings)) {
      this.log.debug('[Config] remove mapping configuration')
      delete configData.mappings[channelID]
    }
    this.saveSettings(configData)
    // send the main system a message to remove the persistent data
    this.process.send({
      topic: 'remove',
      uuid: null
    })
    return { result: 'deleted' }
  }

  removeDevice (uuid) {
    let device = this.deviceWithUUID(uuid)
    if (!device) {
      this.log.debug('[Config] check special device for removal')
      device = this.specialDeviceWithUUID(uuid) // check if its a special device
    }
    if (device) {
      // remove the channel and the settings
      const configData = this.loadSettings()
      const address = device.serial + ':' + device.channel
      this.log.debug('[Config] will remove device with address %s', address)
      if ((configData) && (configData.channels)) {
        const index = configData.channels.indexOf(address)
        if (index > -1) {
          this.log.debug('[Config] channel data found .. remove')
          configData.channels.splice(index, 1)
        }
      }
      if ((configData) && (configData.mappings)) {
        this.log.debug('[Config] remove mapping configuration')
        delete configData.mappings[address]
      }

      // remove it from special if its there
      if ((configData) && (configData.special)) {
        const index = configData.special.indexOf(device.serial)
        if (index > -1) {
          this.log.debug('[Config] special entry found ... remove')
          configData.special.splice(index, 1)
        }
      }

      this.saveSettings(configData)
      // send the main system a message to remove the persistent data
      this.process.send({
        topic: 'remove',
        uuid
      })
      return { result: 'deleted' }
    } else {
      return { result: 'not found' }
    }
  }

  editInstance (query) {
    this.log.debug('[Config] edit Instance')
    const uuid = query.uuid
    const name = query.displayName
    const roomId = query.roomId
    this.log.debug('[Config] updating %s with %s', uuid, name)
    const bridge = this.bridgeWithId(uuid)
    this.log.debug('[Config] bridge %s', (bridge !== undefined))
    if ((bridge) && (name)) {
      // change the name in the config and reload everything
      const config = this.loadSettings()
      if ((config) && (config.instances)) {
        const instance = config.instances[uuid]
        instance.name = name
        if (roomId) {
          instance.roomId = parseInt(roomId)
        }
        this.saveSettings(config)
        this.process.send({
          topic: 'reloadApplicances',
          uuid
        })
        return { result: 'saved' }
      }
    }
    return { result: 'error name not filled or bridge not found' }
  }

  deactivateInstance (query) {
    this.log.debug('[Config] deactivating Instance')
    const uuid = query.uuid
    const bridge = this.bridgeWithId(uuid)
    this.log.debug('[Config] bridge %s', (bridge !== undefined))
    if (bridge) {
      // change the name in the config and reload everything
      const config = this.loadSettings()
      if ((config) && (config.instances)) {
        const instance = config.instances[uuid]
        delete instance.publishDevices
        this.saveSettings(config)
        this.process.send({
          topic: 'reloadApplicances',
          uuid
        })
        return { result: 'saved' }
      }
    }
    return { result: 'bridge not found' }
  }

  // the answer of the api call; the page refreshes the bridges once it has it
  resetInstance (query) {
    this.log.debug('[Config] resetting Instance')
    const uuid = query.uuid
    const bridge = this.bridgeWithId(uuid)
    this.log.debug('[Config] bridge %s', (bridge !== undefined))
    if (bridge) {
      // the main process runs the bridge and owns its pairing data: it stops the bridge first,
      // removes the pairing and publishes the bridge anew
      this.process.send({
        topic: 'resetPairing',
        uuid
      })
      return { result: 'reset' }
    }
    return { result: 'bridge not found' }
  }

  /**
   * Stores a program of the CCU. A program has one class only, so the dialog sends none;
   * the class is set here instead of trusting the browser (saveObject refuses unknown classes).
   */
  saveProgram (query) {
    if (!this.programWithName(query.serial)) {
      return { result: 'error saving', reason: 'unknown program' }
    }
    return this.saveObject({ ...query, serviceClass: 'HomeMaticProgramAccessory' }, 'programs')
  }

  saveObject (query, objectType) {
    this.log.debug('[Config] save %s', objectType)
    const serial = query.serial
    const newName = query.name || serial
    const instance = query.instanceID
    let settings = {}
    if (query.settings) {
      try {
        settings = JSON.parse(query.settings)
      } catch (e) {

      }
    }
    const serviceClass = query.serviceClass
    const bridge = this.bridgeWithId(instance)
    if ((serial) && (newName) && (bridge)) {
      const config = this.loadSettings()
      // add or save variable
      if (!config[objectType]) {
        config[objectType] = []
      }
      if (config[objectType].indexOf(serial) === -1) {
        config[objectType].push(serial)
      }
      if (config.mappings === undefined) {
        config.mappings = {}
      }

      // remove settings which are not part of the class settings
      const clazzFile = serviceClassFile(serviceClass)
      if (clazzFile !== undefined) {
        const oClazz = require(clazzFile)
        const oClazzSettings = oClazz.configurationItems()
        Object.keys(settings).forEach((key) => {
          if (Object.keys(oClazzSettings).indexOf(key) === -1) {
            delete settings[key]
            this.log.debug('[Config] removed %s which is not part of %s settings.', key, serviceClass)
          }
        })
      } else {
        this.log.warn('[Config] refused unknown service class %s', JSON.stringify(serviceClass))
        return { result: 'error saving', reason: 'unknown service' }
      }
      // add mapping data
      config.mappings[serial + ':0'] = {
        name: newName,
        instance,
        Service: serviceClass,
        settings
      }
      this.saveSettings(config)
      this.process.send({
        topic: 'reloadApplicances',
        uuid
      })
      return { result: 'saved' }
    } else {
      return { result: 'error name or serial or instance not found' }
    }
  }

  removeObject (serial, uuid, objectType) {
    if (serial) {
      this.log.debug('[Config] try to remove %s %s', objectType, serial)
      // remove the channel and the settings
      const configData = this.loadSettings()

      if ((configData) && (configData[objectType])) {
        const index = configData[objectType].indexOf(serial)
        if (index > -1) {
          configData[objectType].splice(index, 1)
        }
      }
      if ((configData) && (configData.mappings)) {
        delete configData.mappings[serial + ':0']
      }

      this.saveSettings(configData)
      // send the main system a message to remove the persistent data
      this.process.send({
        topic: 'remove',
        uuid
      })
      return { result: 'deleted' }
    } else {
      return { result: 'not found' }
    }
  }

  // saves the key and the box; the reload that follows checks the helper program and builds it
  // when the box is on (Server.checkVariableTrigger), with the configuration just saved
  saveVariableTrigger (datapoint, autoUpdateVarTriggerHelper) {
    if (datapoint && !isTriggerKey(datapoint)) {
      // e.g. channel 0 of the virtual remote, which has no key
      return { result: 'invalid key' }
    }
    if (datapoint) {
      const configData = this.loadSettings()
      configData.VariableUpdateEvent = datapoint
      configData.autoUpdateVarTriggerHelper = ((autoUpdateVarTriggerHelper === true) || (autoUpdateVarTriggerHelper === 'true'))
      this.saveSettings(configData)
      // the page asks for the variable list right after the save, before the main process sends the
      // setting again after its reload: without this it got the old box
      this.pluginVariableTrigger = datapoint
      this.autoUpdateVarTriggerHelper = configData.autoUpdateVarTriggerHelper
      this.process.send({
        topic: 'reloadApplicances',
        uuid
      })
      return { result: 'saved' }
    } else {
      return { result: 'missing argument' }
    }
  }

  // The helper program stays on the CCU when "Create/Update the CCU helper program." is switched
  // off. This removes it (only a program of that name) and switches the box off, so the next save
  // of the trigger does not build it again.
  async removeVariableTriggerHelper () {
    const script = 'object p = dom.GetObject("' + TRIGGER_HELPER_PROGRAM + '");' +
      'if (p) {' +
      ' if (p.IsTypeOf(OT_PROGRAM)) { dom.DeleteObject(p); dom.RTUpdate(0); Write("removed"); } else { Write("not a program"); }' +
      '} else { Write("not found"); }'
    let answer
    try {
      const rega = new Rega(this.log, this.ccuHost || LOCALHOST, 'removeVariableTriggerHelper')
      answer = String(await rega.script(script)).trim()
    } catch (e) {
      this.log.warn('[Config] unable to remove the helper program %s: %s', TRIGGER_HELPER_PROGRAM, e.message || e)
      return { result: 'failed' }
    }
    if ((answer !== 'removed') && (answer !== 'not found')) {
      this.log.warn('[Config] did not remove %s: %s', TRIGGER_HELPER_PROGRAM, answer)
      return { result: answer === 'not a program' ? answer : 'failed' }
    }
    this.log.info('[Config] helper program %s %s', TRIGGER_HELPER_PROGRAM, answer === 'removed' ? 'removed from the CCU' : 'was not on the CCU')
    this.autoUpdateVarTriggerHelper = false
    const configData = this.loadSettings()
    if (configData.autoUpdateVarTriggerHelper !== false) {
      configData.autoUpdateVarTriggerHelper = false
      this.saveSettings(configData)
      // the main process reads the setting again, and sends it switched off from now on
      this.process.send({ topic: 'reloadApplicances' })
    }
    return { result: answer }
  }

  saveGlobalSettings (query) {
    if (query.settings) {
      const oSettings = JSON.parse(query.settings)
      const isOn = (value) => (value === true) || (value === 'true')
      // The main process has upgraded config.json before it started us; a config without
      // configVersion here (e.g. an old backup restored since) gets the same upgrade, so its
      // unconscious useCCCAuthentication=false is not stamped as a version 2 choice.
      const { config, upgraded } = upgradeConfigVersion(this.loadSettings() || {})
      if (upgraded) {
        this.log.warn('[Config] configuration upgraded to version %s: the session check is on (useCCCAuthentication=true)', config.configVersion)
      }
      const changes = {
        useTLS: isOn(oSettings.useTLS),
        enableMonitoring: isOn(oSettings.enableMonitoring),
        disableHistory: isOn(oSettings.disableHistory)
      }
      // keep the stored value when the UI did not send one (missing means "on", see constructor)
      if (oSettings.useAuth !== undefined) {
        changes.useCCCAuthentication = isOn(oSettings.useAuth)
      }
      // make sure we have the value set
      if (oSettings.interfaceWatchdog) {
        const watchdog = oSettings.interfaceWatchdog
        changes.interfaceWatchdog = ((watchdog > 0) && (watchdog < 300)) ? 300 : watchdog // min is 300 seconds
      }
      this.saveSettings({ ...config, ...changes })
    }
  }

  ccuPost (port, path, body) {
    return new Promise((resolve, reject) => {
      const options = {
        hostname: this.ccuHost || LOCALHOST,
        port,
        path,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': body.length
        }
      }

      const req = http.request(options, (res) => {
        let data = ''
        res.on('data', (d) => {
          data = data + d
        })

        res.on('end', () => {
          resolve(data)
        })
      })

      req.on('error', (error) => {
        reject(error)
      })

      req.write(body)
      req.end()
    })
  }

  existsDevice (channelAdr) {
    return this.compatibleDevices.filter(device => {
      return (channelAdr.indexOf(device.address) > -1)
    }).length > 0
  }

  checkDevicesStillExists () {
    // load the channels from config
    this.log.debug('Check Lost and found')
    const config = this.loadSettings()
    const lostChannels = []
    const result = []
    const self = this

    if ((config !== undefined) && (config.channels !== undefined)) {
      // match the list
      config.channels.forEach((channelAdr) => {
        self.log.debug('probing channel %s', channelAdr)
        if (!self.existsDevice(channelAdr)) {
          if (!channelAdr.endsWith(':0')) { // uuid:0 are special channels so we will skip them
            self.log.debug('%s was removed from the ccu', channelAdr)
            lostChannels.push(channelAdr)
          }
        } else {
          self.log.debug('%s still exists', channelAdr)
        }
      })
    }

    lostChannels.forEach(channelAdr => {
      const dta = config.mappings[channelAdr]
      dta.address = channelAdr
      result.push(dta)
    })
    return result
  }

  async ccuGetDatapoints (channelID) {
    // the id goes into a ReGa script: digits only
    if (!/^\d{1,10}$/.test(String(channelID))) {
      return { datapoints: [] }
    }
    let script = "Write('{\"datapoints\":[');string sid;boolean dpf = true;var x = dom.GetObject("
    script += channelID
    script += ");if (x) {foreach(sid, x.DPs().EnumUsedIDs()) {if (dpf) {dpf=false;} else {Write(',');}Write('\"');Write(dom.GetObject(sid).Name());Write('\"');}}Write(']}');"
    const result = await this.ccuPost(8181, '/tclrega.exe', script)
    try {
      const pos = result.lastIndexOf('<xml><exec>')
      const response = (result.substring(0, pos))
      return JSON.parse(response)
    } catch (e) {
      return {}
    }
  }

  async ccuCGICall (sid, method, parameters) {
    const lParameters = { _session_id_: sid }
    if (parameters) {
      Object.keys(parameters).forEach((key) => {
        lParameters[key] = parameters[key]
      })
    }
    const body = { version: '1.1', method, params: lParameters }
    const result = await this.ccuPost(80, '/api/homematic.cgi', JSON.stringify(body))
    try {
      return JSON.parse(result)
    } catch (e) {
      return {}
    }
  }

  async renewCCUSession (sid) {
    await this.ccuCGICall(sid, 'Session.renew')
  }

  isValidCCUSession (sid) {
    const self = this
    return new Promise((resolve, reject) => {
      // first remove the @ char
      const regex = /@([0-9a-zA-Z]{10})@/g
      const prts = regex.exec(sid)
      if ((prts) && (prts.length > 1)) {
        const script = 'Write(system.GetSessionVarStr(\'' + prts[1] + '\'));'
        const rega = new Rega(self.log, self.ccuHost || LOCALHOST, 'isValidCCUSession')
        rega.script(script).then(regaResult => {
          const rgx = /^([0-9]*);([0-9])*;([^;]*);([^;]*);([^;]*);$/
          const usrPrts = rgx.exec(regaResult)
          if ((usrPrts) && (usrPrts.length > 2)) {
            // renew the session in ccu; a failure must not end the config server
            self.renewCCUSession(prts[1]).catch(e => self.log.warn('[Config] unable to renew the CCU session: %s', e.message || e))
            resolve(parseInt(usrPrts[2]) >= 8)
          } else {
            resolve(false)
          }
        }).catch(() => resolve(false))
      } else {
        resolve(false)
      }
    })
  }

  async getCCUFirewallConfiguration () {
    // get the /etc/config/firewall.conf
    const config = {}
    const fireWallConfig = path.join('/', 'etc', 'config', 'firewall.conf')
    if (fs.existsSync(fireWallConfig)) {
      const dta = fs.readFileSync(fireWallConfig)
      if (dta) {
        const rgxMode = /MODE.=.([a-zA-Z_]{1,})/
        const rgxModeParts = rgxMode.exec(dta)
        if ((rgxModeParts) && (rgxModeParts.length > 1)) {
          config.mode = rgxModeParts[1]
        }
        const rgxPorts = /USERPORTS.=.([0-9 ]{1,})/
        const rgxPortsParts = rgxPorts.exec(dta)
        if ((rgxPortsParts) && (rgxPortsParts.length > 1)) {
          config.userports = rgxPortsParts[1].split(' ')
        }
      } else {
        this.log.error('[Config] firewallConfig not readable')
      }
    } else {
      this.log.error('[Config] unable to find firewall config %s', fireWallConfig)
    }
    return config
  }

  // done(true) once the script ran without error, done(false) otherwise; called once in any case
  runFirewallTcl (script, done = () => {}) {
    let finished = false
    const finish = (ok) => {
      if (!finished) {
        finished = true
        done(ok)
      }
    }
    if (!fs.existsSync('/lib/libfirewall.tcl')) {
      this.log.debug('[Config] libfirewall.tcl not found, skipping firewall update')
      finish(false)
      return
    }
    const { spawn } = require('child_process')
    const tclsh = spawn('tclsh', [], { stdio: ['pipe', 'pipe', 'pipe'] })
    let stderr = ''
    tclsh.stderr.on('data', (data) => { stderr += data })
    tclsh.stdin.on('error', () => {})
    tclsh.on('error', (e) => {
      this.log.warn('[Config] firewall TCL script failed: %s', e.message)
      finish(false)
    })
    tclsh.on('close', (code) => {
      if (code !== 0) {
        this.log.warn('[Config] firewall TCL script failed (exit %s): %s', code, stderr)
      }
      finish(code === 0)
    })
    tclsh.stdin.write(script)
    tclsh.stdin.end()
  }

  // the directory of firewall-ports, the ports this add-on opened (util/firewallPorts.js);
  // firewallStateDirectory null: none (tests)
  firewallStateDir () {
    return (this.firewallStateDirectory !== undefined) ? this.firewallStateDirectory : process.env.UIX_CONFIG_PATH
  }

  // the scripts save and apply the firewall only when the list of ports changed: applying it makes
  // the CCU log "iptables: Chain already exists" as user.err (its libfirewall.tcl creates the
  // local-only chain again), which is noise when nothing changes.
  // The ports this add-on opened are kept in firewall-ports, so the port of a bridge that is gone
  // is closed again, also when the other bridges took new ports, and only ports of its own (#59).
  ensureFirewallPorts () {
    // one script at a time: the list of ports of the next one depends on what the last one did.
    // A call while one runs is done once it ended, with the bridges known then
    if (this._firewallBusy) {
      this._firewallAgain = true
      return
    }
    this._firewallBusy = true
    this._firewallAgain = false
    try {
      this._applyFirewallPorts()
    } catch (e) {
      this._firewallBusy = false
      throw e
    }
  }

  _applyFirewallPorts () {
    // the bridges; the configuration goes through the WebUI (lighttpd) and the event server (9875)
    // only takes calls from the CCU itself
    const ports = []
    this.bridges.forEach(bridge => {
      // only plain port numbers go into the Tcl script
      if (/^\d{1,5}$/.test(String(bridge.port))) ports.push(parseInt(bridge.port))
    })
    const bridgesKnown = ports.length > 0
    // the return ports of live streams (camera/udpPort.js), while there is a video doorbell;
    // closed again when there is none any more
    // older versions opened the event server port, which only the CCU itself calls, and the
    // configuration ports, now replaced by /addons/homekit-ccu/api/ of the WebUI
    const closed = [9875, 9874, 49874]
    if (this.hasVideoDoorbell()) {
      ports.push(...streamPorts())
    } else {
      closed.push(...streamPorts())
    }
    const settings = this.loadSettings() || {}
    const keep = Array.isArray(settings.firewallKeepPorts) ? settings.firewallKeepPorts : []
    const dir = this.firewallStateDir()
    const owned = dir ? readOwnedPorts(dir) : []
    const plan = planFirewallPorts({
      needed: ports,
      owned,
      keep,
      // only read for the one look for leftovers, on the first start with this version
      userPorts: (owned === undefined) ? readUserPorts(this.firewallConfFile || '/etc/config/firewall.conf') : [],
      listening: (owned === undefined) ? listeningPorts(this.procNetDir) : new Set(),
      bridgesKnown
    })
    const keepSet = new Set(keep.map(Number))
    const close = [...closed.filter(port => !keepSet.has(port)), ...plan.close.filter(port => !closed.includes(port))]
    const portList = ports.join(' ')
    this.log.info('[Config] ensuring firewall ports: %s', portList)
    if (plan.close.length > 0) {
      this.log.info('[Config] closing firewall ports no bridge uses any more: %s%s', plan.close.join(' '),
        plan.leftovers.length ? ' (left open by an older version: ' + plan.leftovers.join(' ') + ')' : '')
    }
    if (dir && bridgesKnown) {
      try {
        writeOwnedPorts(dir, plan.ownedBefore)
      } catch (e) {
        this.log.warn('[Config] unable to write %s: %s', OWNED_PORTS_FILE, e.message)
      }
    }
    this.runFirewallTcl(`source /lib/libfirewall.tcl
Firewall_loadConfiguration
global Firewall_USER_PORTS
set before $Firewall_USER_PORTS
foreach port {${portList}} {
  if {[lsearch $Firewall_USER_PORTS $port] == -1} {
    lappend Firewall_USER_PORTS $port
  }
}
foreach port {${close.join(' ')}} {
  set idx [lsearch $Firewall_USER_PORTS $port]
  if {$idx != -1} {
    set Firewall_USER_PORTS [lreplace $Firewall_USER_PORTS $idx $idx]
  }
}
if {$Firewall_USER_PORTS ne $before} {
  Firewall_saveConfiguration
  Firewall_configureFirewall
}
`, (ok) => {
      if (ok && dir && bridgesKnown) {
        try {
          writeOwnedPorts(dir, plan.ownedAfter)
        } catch (e) {
          this.log.warn('[Config] unable to write %s: %s', OWNED_PORTS_FILE, e.message)
        }
      }
      this._firewallBusy = false
      if (this._firewallAgain) {
        this.ensureFirewallPorts()
      }
    })
  }

  // the backup holds the HomeKit keys and setup codes, so only root may read it; it is written
  // into a new private directory (no fixed path in /tmp another user could prepare)
  generateBackup () {
    return new Promise((resolve, reject) => {
      this.log.info('[Config] creating backup')
      const backupFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'homekit-ccu-backup-')), 'homekit-ccu-backup.tar.gz')
      const args = ['-C', process.env.UIX_CONFIG_PATH, '-czf', backupFile, '--exclude=*persist.json', '--exclude=hap-autobackup_*.*', '.']
      childProcess.execFile('tar', args, (error) => {
        if (error) {
          this.log.error('[Config] creating the backup failed: %s', error.message)
          reject(error)
          return
        }
        try {
          fs.chmodSync(backupFile, 0o600)
        } catch (e) {
          reject(e)
          return
        }
        resolve(backupFile)
      })
    })
  }

  checkAndExtractUploadedConfig (tmpFile) {
    // a new private directory for the extracted files, removed again whatever happens
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'homekit-ccu-restore-'))
    try {
      return this.restoreFromDirectory(tmpFile, tmpDir)
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  }

  restoreFromDirectory (tmpFile, tmpDir) {
    const unsafe = unsafeArchiveEntries(tmpFile)
    if (unsafe.length > 0) {
      this.log.error('[Config] the upload has unsafe entries and is not restored: %s', unsafe.join(', '))
      return false
    }
    // extract the files there
    try {
      childProcess.execFileSync('tar', ['-xzf', tmpFile, '-C', tmpDir])
    } catch (e) {
      this.log.error('[Config] error while extracting the upload')
      return false
    }

    // check config.json
    try {
      const tmpConfig = JSON.parse(fs.readFileSync(path.join(tmpDir, 'config.json')))
      if (tmpConfig) {
        // move the config to my folder
        const myConfigFile = path.join(process.env.UIX_CONFIG_PATH, 'config.json')
        if (fs.existsSync(myConfigFile)) {
          fs.unlinkSync(myConfigFile)
        }
        fs.copyFileSync(path.join(tmpDir, 'config.json'), path.join(process.env.UIX_CONFIG_PATH, 'config.json'))
        // copy the persistent values of the accessories (files named after this host)
        const host = os.hostname().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
        const persistent = new RegExp('^' + host + '_.*(\\.pstore|_persist\\.json)$')
        fs.readdirSync(tmpDir)
          .filter(file => persistent.test(file) && fs.lstatSync(path.join(tmpDir, file)).isFile())
          .forEach(file => fs.copyFileSync(path.join(tmpDir, file), path.join(process.env.UIX_CONFIG_PATH, file)))
        // HomeKit pairing data is staged and replaces the running bridge's keys on restart
        const staged = stageRestoredPersist({ extractedDir: tmpDir, configDir: process.env.UIX_CONFIG_PATH })
        this.log.info('[Config] restore: %s HomeKit pairing files staged for the next start', staged.length)
        // remove the uploaded file
        fs.unlinkSync(tmpFile)
        return true
      } else {
        return false
      }
    } catch (e) {
      this.log.error('[Config] restore failed: %s', e.message)
      return false
    }
  }

  // the system info to the open pages, e.g. the debug mode once the main process switched it
  async pushSystemInfo () {
    this.events.prune()
    if (this.events.size > 0) {
      const sysData = await this.getSystemInfo()
      this.sendMessageToSockets({ message: 'heartbeat', payload: sysData })
    }
  }

  async heartBeat () {
    const self = this
    await this.pushSystemInfo()
    setTimeout(() => {
      self.heartBeat()
    }, 180 * 1000)
  }

  extractSid (sid) {
    const regex = /@([0-9a-zA-Z]{10})@/g
    const prts = regex.exec(sid)
    if ((prts) && (prts.length > 1)) {
      return prts[1]
    } else {
      return undefined
    }
  }

  deleteFolderRecursive (pathRemove) {
    const self = this
    if (fs.existsSync(pathRemove)) {
      fs.readdirSync(pathRemove).forEach((file, index) => {
        const curPath = path.join(pathRemove, file)
        if (fs.lstatSync(curPath).isDirectory()) { // recurse
          self.deleteFolderRecursive(curPath)
        } else { // delete file
          fs.unlinkSync(curPath)
        }
      })
      fs.rmdirSync(pathRemove)
    }
  }

  /**
   * A restore upload: the session (header X-HomeKit-CCU-Session) is checked before anything is
   * written to the temp directory, and only one restore runs at a time.
   */
  async processRestore (request, response) {
    if (this.restoreRunning === true) {
      request.resume()
      response.writeHead(409, 'Conflict')
      response.end()
      return
    }
    this.restoreRunning = true
    response.on('close', () => { this.restoreRunning = false })
    if (!(await this.checkSid(request.headers['x-homekit-ccu-session'], response))) {
      request.resume()
      return
    }
    const { formidable, errors: formidableErrors } = require('formidable')
    const uploadDir = process.env.HOMEKIT_CCU_UPLOAD_DIR || os.tmpdir()
    const form = formidable({ uploadDir, maxFiles: 1, maxFileSize: MAX_RESTORE_SIZE, maxFields: 5 })
    const self = this
    // every file formidable starts writing; on a rejected request `files` may not list them
    const created = []
    let finished = false
    form.on('fileBegin', (_name, file) => {
      created.push(file)
      if (finished) {
        // formidable can still begin a file after it reported the error; formidable opens
        // the file right after this event, so remove it once that happened
        setImmediate(() => self.removeUploadedFile(file))
      }
    })
    const first = (value) => Array.isArray(value) ? value[0] : value
    const tooLargeCodes = [formidableErrors.biggerThanMaxFileSize, formidableErrors.biggerThanTotalMaxFileSize]
    form.parse(request, async (err, fields, files) => {
      const upload = files ? first(files.file) : undefined
      try {
        if (err) {
          self.log.error('[Config] restore upload failed: %s', err.message)
          const tooLarge = (err.httpCode === 413) || tooLargeCodes.includes(err.code)
          response.writeHead(tooLarge ? 413 : 400, tooLarge ? 'Payload Too Large' : 'Bad Request')
          response.end()
          return
        }
        // a backup that is not restored is refused: the page shows why, instead of closing the
        // dialog as if the restore had worked
        if (first(fields.method) === 'restore') {
          if (!(upload && upload.filepath)) {
            self.log.error('[Config] restore: no file in upload')
            response.writeHead(400, 'Bad Request')
            response.end('no backup file')
            return
          }
          if (!self.checkAndExtractUploadedConfig(upload.filepath)) {
            response.writeHead(400, 'Bad Request')
            response.end('not a valid backup')
            return
          }
          self.restartSystem()
        }
        if (!response.headersSent) {
          response.writeHead(200, 'OK')
          response.end('OK')
        }
      } catch (e) {
        self.log.error('[Config] restore failed: %s', e.stack || e)
        if (!response.headersSent) {
          response.writeHead(500, 'Internal Server Error')
        }
        response.end()
      } finally {
        // checkAndExtractUploadedConfig may already have removed the upload; force makes that harmless
        finished = true
        const leftovers = new Set(created)
        if (upload && upload.filepath) {
          leftovers.add(upload)
        }
        leftovers.forEach(file => self.removeUploadedFile(file))
      }
    })
  }

  /**
   * A picture for a doorbell: the session is checked before anything is written, only a PNG or
   * JPEG (util/doorbellImage.js decodes it) is kept. It is stored in the configuration directory,
   * which the backup holds, named by its content; the answer is { path } for the setting.
   */
  async processPictureUpload (request, response) {
    const answer = (status, object) => {
      response.writeHead(status, { 'Content-Type': 'application/json' })
      response.end(JSON.stringify(object))
    }
    if (!(await this.checkSid(request.headers['x-homekit-ccu-session'], response))) {
      request.resume()
      return
    }
    const { formidable, errors: formidableErrors } = require('formidable')
    const uploadDir = process.env.HOMEKIT_CCU_UPLOAD_DIR || os.tmpdir()
    const form = formidable({ uploadDir, maxFiles: 1, maxFileSize: MAX_PICTURE_SIZE, maxFields: 2 })
    const created = []
    form.on('fileBegin', (_name, file) => created.push(file))
    const tooLargeCodes = [formidableErrors.biggerThanMaxFileSize, formidableErrors.biggerThanTotalMaxFileSize]
    form.parse(request, (err, fields, files) => {
      try {
        if (err) {
          const tooLarge = (err.httpCode === 413) || tooLargeCodes.includes(err.code)
          this.log.error('[Config] picture upload failed: %s', err.message)
          answer(tooLarge ? 413 : 400, { error: tooLarge ? 'the picture is larger than 10 MB' : 'upload failed' })
          return
        }
        const upload = files && (Array.isArray(files.file) ? files.file[0] : files.file)
        if (!upload || !upload.filepath) {
          answer(400, { error: 'no picture in the upload' })
          return
        }
        const content = fs.readFileSync(upload.filepath)
        try {
          decodeImage(content)
        } catch (e) {
          this.log.error('[Config] picture upload refused: %s', e.message)
          answer(400, { error: e.message })
          return
        }
        const extension = (content[0] === 0x89) ? '.png' : '.jpg'
        const dir = path.join(process.env.UIX_CONFIG_PATH, 'pictures')
        fs.mkdirSync(dir, { recursive: true })
        const file = path.join(dir, crypto.createHash('sha256').update(content).digest('hex') + extension)
        fs.writeFileSync(file, content, { mode: 0o644 })
        this.log.info('[Config] stored the picture %s', file)
        answer(200, { path: file })
      } catch (e) {
        this.log.error('[Config] picture upload failed: %s', e.stack || e)
        if (!response.headersSent) {
          answer(500, { error: 'storing the picture failed' })
        }
      } finally {
        created.forEach(file => this.removeUploadedFile(file))
      }
    })
  }

  hasVideoDoorbell () {
    const mappings = ((this.loadSettings() || {}).mappings) || {}
    return Object.values(mappings).some(mapping => mapping && mapping.Service === 'HomeMaticSPVideoDoorBellAccessory')
  }

  getFfmpegInstaller () {
    if (!this.ffmpegInstaller) {
      this.ffmpegInstaller = new FfmpegInstaller({ log: this.log })
    }
    return this.ffmpegInstaller
  }

  removeUploadedFile (file) {
    const remove = () => fs.rm(file.filepath, { force: true }, () => {})
    // A rejected request can end while formidable's write stream (internal `_writeStream`)
    // is still opening or open; removing before it closes would let the file reappear.
    const stream = file._writeStream
    if (stream && !stream.closed) {
      stream.once('close', remove)
      stream.destroy()
    } else {
      remove()
    }
  }

  // true when authentication is off or sid is a valid CCU session of an admin (level 8);
  // a valid session is remembered for SESSION_CACHE_MS so a burst of UI calls asks the CCU once
  async isAuthorized (sid) {
    if (this.useAuth === false) {
      return true
    }
    if (!this.validSessions) {
      this.validSessions = new Map()
    }
    const now = Date.now()
    if ((this.validSessions.get(sid) || 0) > now) {
      return true
    }
    const valid = (await this.isValidCCUSession(sid)) === true
    if (valid) {
      this.validSessions.forEach((expires, key) => {
        if (expires <= now) {
          this.validSessions.delete(key)
        }
      })
      this.validSessions.set(sid, now + SESSION_CACHE_MS)
    }
    return valid
  }

  async checkSid (sid, response) {
    if (await this.isAuthorized(sid)) {
      return true
    }
    this.log.warn('[Config] refused a request without a valid CCU session')
    response.writeHead(401, { 'Content-Type': 'application/json' })
    response.end(JSON.stringify({ error: 'Unauthorized' }))
    return false
  }

  async processApiCall (query, response) {
    // if we are using ccu's authentication system
    const isValidUserSession = await this.checkSid(query.sid, response)
    if (isValidUserSession === false) {
      return
    }
    if (query.method) {
      const sid = this.extractSid(query.sid)
      switch (query.method) {
        case 'ccuGetDatapoints': {
          const dps = await this.ccuGetDatapoints(query.cid)
          this.sendJSON(dps, response)
          break
        }

        /** the messages for this UI since its last poll (long polling, see pollEvents) */
        case 'events':
          await this.pollEvents(query.client, response)
          break

        case 'refresh':
          this.sendObjects(sid)
          this.sendJSON({ result: 'ok' }, response)
          break

        // ffmpeg for the video doorbell (util/ffmpegInstaller.js)
        case 'ffmpegStatus':
          this.sendJSON(await this.getFfmpegInstaller().status(), response)
          break

        case 'installFfmpeg': {
          const installer = this.getFfmpegInstaller()
          // the download takes a while: answered at once, the UI polls ffmpegStatus
          installer.install().then(() => {
            // the bridges start the video doorbells again, now with ffmpeg
            this.process.send({ topic: 'reloadApplicances' })
          }, () => {
            // the installer logged it, ffmpegStatus reports it
          })
          await new Promise(resolve => setImmediate(resolve))
          this.sendJSON(await installer.status(), response)
          break
        }

        case 'refreshCache':
          this.process.send({
            topic: 'refreshCache'
          })

          this.sendJSON({ result: 'initiated' }, response)
          break

        /** returns all known variables */
        case 'variablelist': {
          const srvList = this.getVariableServiceList()
          this.sendJSON({ variables: this.pluginVariables, trigger: this.pluginVariableTrigger, autoUpdateVarTriggerHelper: this.autoUpdateVarTriggerHelper === true, triggerStatus: this.variableTriggerStatus, services: srvList }, response)
          break
        }

        /** returns all known programs */
        case 'programlist':
          this.sendJSON({ programs: this.pluginPrograms }, response)
          break

        /** returns all hap instances */
        case 'bridges':
          if (sid) {
            this.getCCUFirewallConfiguration(sid)
          }
          this.sendJSON(this.bridges, response)
          break

        /** publish the hap instances to homekit */
        case 'publish': {
          // Save PublishDevices Infos
          const bridgesToPublish = query.bridges
          if (bridgesToPublish) {
            this.log.debug('[Config] setPublish flag for %s', bridgesToPublish)
            const list = JSON.parse(bridgesToPublish)
            this.savePublishingFlag(Array.isArray(list) ? list : [])
          }

          this.process.send({
            topic: 'reloadApplicances'
          })

          this.sendJSON({ result: 'initiated' }, response)
          break
        }

        /** send the list of compatible ccu devices back to the js application */
        case 'newDevice': {
          // the compatible devices with their channels, rooms and mapping state (util/newDeviceCatalog.js)
          let mappings
          try {
            mappings = (this.loadSettings() || {}).mappings
          } catch (e) {
            this.log.error('[Config] unable to read the mappings for the new device list: %s', e.message)
          }
          const groups = readGroups((this.compatibleDevices || []).map(device => device.address))
          const catalog = buildDeviceCatalog(this.compatibleDevices, mappings, { serviceTable: this.services, rooms: this.pluginRooms, functions: this.pluginFunctions, groups })
          // the CCU web server serves the device pictures; in remote mode it is another host
          this.sendJSON({ devices: catalog, iconBase: this.isRemote ? 'http://' + this.ccuHost : '' }, response)
          break
        }
        case 'newVariable': {
          const varlist = this.allVariables.filter(variable => variable.isCompatible === true)
          this.sendJSON({ variables: varlist }, response)
          break
        }

        case 'allVariables':
          this.sendJSON({ variables: this.allVariables }, response)
          break

        case 'newProgram':
          this.sendJSON({ programs: this.compatiblePrograms }, response)
          break

        case 'virtualKeys':
          this.sendJSON({ virtualKeys: this.virtualKeys }, response)
          break

        /** returns the list of known services */
        case 'service':
          if (query.channelAddress === 'new:special') {
            const result = {}
            result.service = []
            this.services.SPECIAL.forEach(item => {
              result.service.push(item)
            })
            this.sendJSON(result, response)
          } else {
            this.sendJSON(this.serviceSettingsFor(query.channelAddress), response)
          }
          break

        /** save a new device */
        case 'saveNewDevice':
          this.sendJSON(await this.saveDevice(query), response)
          break

        /** create the bridges and devices the setup assistant planned */
        case 'applyAssistant':
          this.sendJSON(this.applyAssistant(query.plan), response)
          break

        /** save the channels the new device dialog selected, all at once */
        case 'saveNewDevices':
          this.sendJSON(this.saveNewDevices(query.devices), response)
          break

        case 'saveDevice':
          this.sendJSON(await this.saveDevice(query), response)
          break
        /** remove a device */
        case 'removeDevice':
          this.sendJSON(this.removeDevice(query.uuid), response)
          break

        case 'removeDeletedDevice':
          this.sendJSON(this.removeDeletedDevice(query.address), response)
          break

        case 'removeVariable':
          this.sendJSON(this.removeObject(query.serial, query.uuid, 'variables'), response)
          break

        case 'removeProgram':
          this.sendJSON(this.removeObject(query.serial, query.uuid, 'programs'), response)
          break

        /** creates a new hap instance */
        case 'createinstance': {
          const newBridgeList = await this.createInstance(query)
          this.sendJSON(newBridgeList, response)
          break
        }

        /** edit the name of an instance */
        case 'editinstance':
          this.sendJSON(this.editInstance(query), response)
          break

        case 'deactivateInstance':
          this.sendJSON(this.deactivateInstance(query), response)
          break

        case 'removehapinstance':
          this.sendJSON(this.removeInstance(query.id), response)
          break

        case 'saveVariable':
          if (this.variableWithName(query.serial)) {
            this.sendJSON(this.saveObject(query, 'variables'), response)
          } else {
            this.sendJSON({ error: 'unknown variable' }, response)
          }
          this.sendObjects()
          break

        case 'saveProgram':
          this.sendJSON(this.saveProgram(query), response)
          this.sendObjects()
          break

        case 'saveVariableTrigger':
          // the reload after the save builds the helper program when the box is on: building it here
          // would use the key the main process had before the save
          this.sendJSON(this.saveVariableTrigger(query.datapoint, query.autoUpdateVarTriggerHelper), response)
          this.sendObjects()
          break

        // "Repair": build the helper program now, also with the box off
        case 'repairVariableTrigger':
          this.process.send({ topic: 'createTrigger' })
          this.sendJSON({ result: 'initiated' }, response)
          break

        case 'checkVariableTrigger':
          this.process.send({ topic: 'checkTrigger' })
          this.sendJSON({ result: 'initiated' }, response)
          break

        case 'removeVariableTriggerHelper':
          this.sendJSON(await this.removeVariableTriggerHelper(), response)
          this.sendObjects()
          break

        case 'restart':
          // check if we should turn debug mode on
          if (query.debug === 'true') {
            // create a indicator in /tmp named .hapdebug
            const fdebug = path.join(fs.realpathSync(os.tmpdir()), '.hapdebug')
            fs.closeSync(fs.openSync(fdebug, 'w'))
          }
          this.log.info('performing restart')
          if (this.restartSystem()) {
            this.sendJSON({ response: 'ok' }, response)
          } else {
            this.sendJSON({ error: 'restart not available' }, response)
          }
          break

        case 'resetAll':
          this.log.warn('[Config] full reset requested on the settings page')
          if (this.resetSystem()) {
            this.sendJSON({ response: 'ok' }, response)
          } else {
            this.sendJSON({ error: 'reset not available' }, response)
          }
          break

        case 'debug':
          this.process.send(
            {
              topic: 'debug',
              debug: (query.enable === 'true')
            }
          )
          // the page gets the new mode once the main process switched it (IPC topic 'debug')
          this.sendJSON({ response: 'ok' }, response)
          break

        case 'saveSettings':
          this.saveGlobalSettings(query)
          if (this.restartSystem()) {
            this.sendJSON({ response: 'ok' }, response)
          } else {
            this.sendJSON({ error: 'restart not available' }, response)
          }
          break

        case 'getLog': {
          const stat = fs.statSync(this.logfile)
          this.streamFile(this.logfile, {
            'Content-Type': 'application/octet-stream',
            'Content-Disposition': 'attachment; filename=homekit-ccu-log.txt',
            'Content-Length': stat.size
          }, response)
          break
        }

        // the log view of the page: the end of the log, then the lines since the last call
        case 'logTail': {
          const number = (value) => (/^\d+$/.test(value || '') ? parseInt(value) : undefined)
          // the levels switched on in the view ("error,warn"), all without
          const levels = (typeof query.levels === 'string') ? query.levels.split(',').filter(level => LOG_LEVELS.includes(level)) : undefined
          this.sendJSON(await readLogTail(this.logfile, { offset: number(query.offset), file: number(query.file), last: query.last, levels }), response)
          break
        }

        case 'clearLog':
          this.sendJSON(await this.clearLog(), response)
          break

        case 'backup': {
          this.log.info('[Config] backup Command')
          const backupFile = await this.generateBackup()
          if (fs.existsSync(backupFile)) {
            const statBf = fs.statSync(backupFile)
            // the private directory of the backup goes once the download ended
            response.on('close', () => fs.rm(path.dirname(backupFile), { recursive: true, force: true }, () => {}))
            this.streamFile(backupFile, {
              'Content-Type': 'application/octet-stream',
              'Content-Disposition': `attachment; filename=${backupFileName(new Date())}`,
              'Content-Length': statBf.size
            }, response)
          } else {
            this.sendJSON({ error: 'backup file not found', path: backupFile }, response)
          }
          break
        }

        case 'changelog': {
          const cFile = path.join(__dirname, '..', '..', 'CHANGELOG.md')
          if (fs.existsSync(cFile)) {
            const stat = fs.statSync(cFile)
            this.streamFile(cFile, {
              'Content-Type': 'text/markdown',
              'Content-Length': stat.size
            }, response)
          } else {
            this.sendJSON({ error: 'changelog not found', path: cFile }, response)
          }
          break
        }

        case 'support': {
          const sData = this.getSupportData(query.address)
          let fileName = '_device.json'
          if ((sData) && (sData.devices)) {
            fileName = sData.devices[0].type + '.json'
          }
          response.writeHead(200, {
            'Content-Type': 'application/octet-stream',
            'Content-Disposition': 'attachment; filename=' + fileName
          })

          response.end(JSON.stringify(sData, ' ', 2))
          break
        }

        case 'listGraph':
          this.checkGraphes()
          response.end(JSON.stringify(this.graphes, ' ', 2))

          break

        case 'resetInstance':
          this.sendJSON(this.resetInstance(query), response)
          break

        case 'graphDetail': {
          this.checkGraphes()
          const graphId = query.id
          this.log.debug('[Config] searching graph id %s', graphId)
          const selectedGraph = this.graphes.filter(graph => graph.id === graphId)
          if (selectedGraph) {
            const data = await this.loadGraph(selectedGraph[0])
            response.end(JSON.stringify(data))
          } else {
            response.end(JSON.stringify([

            ]))
          }

          break
        }
        case 'checklost': {
          const result = this.checkDevicesStillExists()
          response.end(JSON.stringify(result))
          break
        }
        /** fallback */
        default:
          this.sendJSON({ error: 'unknown method' }, response)
          break
      }
    } else {
      this.sendJSON({ error: 'missing arguments' }, response)
    }
  }

  async sendObjects () {
    this.log.debug('sendObjects fetching firewall data')
    // check the current firewall settings match the used ports
    const data = await this.getCCUFirewallConfiguration()
    const fwConfig = data
    if (fwConfig) {
      this.log.debug('fw Config found %s', fwConfig)
      this.bridges.forEach((bridge) => {
        if ((fwConfig.mode) && (fwConfig.mode === 'MOST_OPEN')) {
          bridge.ccuFirewall = true
        } else
          if ((fwConfig.mode) && (fwConfig.mode === 'RESTRICTIVE') && (fwConfig.userports) && (fwConfig.userports.indexOf(String(bridge.port)) > -1)) {
            bridge.ccuFirewall = true
          } else {
            bridge.ccuFirewall = false
          }
      })
    }
    const socketPayload = {
      accessories: this.pluginAccessories,
      variables: this.pluginVariables,
      variableTrigger: this.pluginVariableTrigger,
      autoUpdateVarTriggerHelper: this.autoUpdateVarTriggerHelper,
      variableTriggerStatus: this.variableTriggerStatus,
      variableServices: this.getVariableServiceList(),
      programs: this.pluginPrograms,
      rooms: this.pluginRooms,
      special: this.pluginSpecial,
      bridges: this.bridges,
      ccuDevices: this.compatibleDevices
    }

    this.log.debug('send Socket Message %s', JSON.stringify(withoutSecrets(socketPayload)))
    this.sendMessageToSockets({
      message: 'serverdata',
      payload: socketPayload
    })
  }

  handleIncommingIPCMessage (message) {
    if (message.topic) {
      switch (message.topic) {
        case 'serverdata':
          this.log.debug('Incomming IPC Serverdata: %s', JSON.stringify(withoutSecrets(message)))
          if (message.accessories) {
            this.pluginAccessories = message.accessories
          }
          if (message.variables) {
            this.pluginVariables = message.variables
          }
          if (message.variableTrigger) {
            this.pluginVariableTrigger = message.variableTrigger
          }
          if (message.autoUpdateVarTriggerHelper !== undefined) {
            this.autoUpdateVarTriggerHelper = message.autoUpdateVarTriggerHelper === true
          }
          if (message.variableTriggerStatus !== undefined) {
            this.variableTriggerStatus = message.variableTriggerStatus
          }
          if (message.programs) {
            this.pluginPrograms = message.programs
          }
          if (message.rooms) {
            this.pluginRooms = message.rooms
          }
          if (message.functions) {
            this.pluginFunctions = message.functions
          }

          if (message.special) {
            this.pluginSpecial = message.special
          }

          if (message.logfile) {
            this.logfile = message.logfile
          }
          this.sendObjects()
          break

        case 'virtualKeys':
          this.virtualKeys = message.virtualKeys
          break

        // the main process checked the helper program of the variables (Server.checkVariableTrigger)
        case 'variableTriggerStatus':
          this.variableTriggerStatus = message.status
          this.sendObjects()
          break

        case 'bridges':
          this.bridges = message.bridges
          this.ensureFirewallPorts()
          break
        case 'services':
          // logger.debug('Services :%s', JSON.stringify(message.services))
          this.services = message.services
          break

        case 'compatibleObjects':
          this.compatibleDevices = message.devices
          this.allVariables = message.variables
          this.compatiblePrograms = message.programs
          this.sendObjects()
          break

        case 'debug':
          this.log.setDebugEnabled(message.debug)
          this.pushSystemInfo().catch(e => this.log.error('[Config] sending the debug mode failed: %s', e.message))
          break
      }
    }
  }
}

module.exports = ConfigurationService

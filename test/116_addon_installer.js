'use strict'

// Runs the rc.d installer's shell functions with /bin/sh against a scratch root: every CCU path
// is redirected into the scratch directory and every CCU command (npm, node, lighttpd, ...)
// is a stub on PATH, so nothing outside the scratch directory is touched.

const path = require('path')
const os = require('os')
const fs = require('fs')
const childProcess = require('child_process')
const expect = require('expect.js')

const INSTALLER = path.join(__dirname, '..', 'addon_installer', 'homekit-ccu')
const UPDATE_SCRIPT = path.join(__dirname, '..', 'addon_installer', 'update_script')

const STUBS = {
  // node --version answers STUB_NODE_VERSION, everything else (hm_addon.js) is recorded
  node: `#!/bin/sh
if [ "$1" = "--version" ]; then echo "\${STUB_NODE_VERSION:-v22.1.0}"; exit 0; fi
echo "node $*" >> "$STUB_CALLS"`,
  // npm i records whether a stale package-lock.json was still there, then acts per STUB_NPM
  npm: `#!/bin/sh
if [ "$1" = "--version" ]; then echo "npm-version-cwd $(pwd)" >> "$STUB_CALLS"; echo "10.0.0"; exit 0; fi
if [ -e package-lock.json ]; then echo "npm stale-lock" >> "$STUB_CALLS"; else echo "npm clean" >> "$STUB_CALLS"; fi
case "\${STUB_NPM:-ok}" in
  fail) echo "npm ERR! code ENOTCACHED"; exit 1 ;;
  noindex) echo '{}' > package-lock.json; exit 0 ;;
esac
M=node_modules/homekit-ccu
mkdir -p "$M/etc" "$M/lib/configurationsrv/html"
touch "$M/index.js" "$M/etc/hm_addon.js" "$M/etc/homekit_ccu.conf" "$M/etc/homekit_ccu_addon.cfg" "$M/lib/configurationsrv/html/index.html"
# npm packs every file with the time 1985-10-26
touch -d '1985-10-26 08:15' "$M/lib/configurationsrv/html/index.html"
echo '{}' > package-lock.json`,
  'start-stop-daemon': '#!/bin/sh\necho "start-stop-daemon $*" >> "$STUB_CALLS"',
  monit: '#!/bin/sh\necho "monit $*" >> "$STUB_CALLS"',
  // no-ops: must never reach the real commands (pgrep/kill would hit real processes)
  pgrep: '#!/bin/sh\nexit 1',
  killall: '#!/bin/sh\necho "killall $*" >> "$STUB_CALLS"',
  lighttpd: '#!/bin/sh\necho "lighttpd $*" >> "$STUB_CALLS"',
  logger: '#!/bin/sh\nexit 0',
  // records the Tcl scripts the installer hands over (the firewall), one after the other
  tclsh: '#!/bin/sh\n{ cat; echo "#--- end of script"; } >> "$STUB_CALLS.tcl"\necho "tclsh OWNED_PORTS=$OWNED_PORTS" >> "$STUB_CALLS"',
  sleep: '#!/bin/sh\nexit 0',
  // curl answers one word of STUB_CURL per call (the last one again): ok, cut (half the archive), or
  // an http code, 000 without a network
  curl: `#!/bin/sh
echo "curl $*" >> "$STUB_CALLS"
N=$(grep -c '^curl ' "$STUB_CALLS")
while [ "$1" != "-o" ]; do shift; done
OUT=$2
set -- \${STUB_CURL:-000}
[ "$N" -gt $# ] && N=$#
shift $((N - 1))
case "$1" in
  ok) cat "$STUB_PACKAGE" > "$OUT"; printf 200 ;;
  cut) head -c 5000 "$STUB_PACKAGE" > "$OUT"; printf 200 ;;
  *) echo "curl: ($1)" >&2; printf "$1"; exit 22 ;;
esac`
}

const setup = () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hkccu-116-'))
  const bin = path.join(root, 'bin')
  fs.mkdirSync(bin)
  Object.entries(STUBS).forEach(([name, body]) => fs.writeFileSync(path.join(bin, name), body + '\n', { mode: 0o755 }))
  const vars = {
    ADDON_DIR: `${root}/addons/\${ADDON_NAME}`,
    CONFIG_DIR: `${root}/config`,
    NPMCACHE_DIR: `${root}/npm-cache`,
    PIDFILE: `${root}/homekit-ccu.pid`,
    LOGFILE: `${root}/homekit-ccu.log`,
    LOCKFILE: `${root}/homekit-ccu-install.lock`,
    LIGHTTPD_CONF_DIR: `${root}/lighttpd`,
    LIGHTTPD_INIT: `${root}/S50lighttpd`,
    LIGHTTPD_ANGEL_PIDFILE: `${root}/lighttpd-angel.pid`,
    MONIT_DIR: `${root}/monit`,
    MONIT_BIN: `${bin}/monit`,
    HM_ADDONS_CFG: `${root}/hm_addons.cfg`,
    FIREWALL_LIB: `${root}/libfirewall.tcl`,
    FFMPEG_DIR: `${root}/addons/homekit-ccu-ffmpeg`
  }
  let script = fs.readFileSync(INSTALLER, 'utf8')
  Object.entries(vars).forEach(([name, value]) => {
    const line = new RegExp(`^${name}=.*$`, 'm')
    expect(line.test(script)).to.be(true) // the installer must keep defining ${name} on its own line
    script = script.replace(line, `${name}=${value}`)
  })
  // the download directory of a restored backup goes to the scratch directory as well
  expect(script).to.contain('mktemp -d /tmp/homekit-ccu-download.')
  script = script.replace('mktemp -d /tmp/', `mktemp -d ${root}/`)
  const installer = path.join(root, 'homekit-ccu')
  fs.writeFileSync(installer, script, { mode: 0o755 })
  const addonDir = path.join(root, 'addons', 'homekit-ccu')
  const paths = {
    root,
    addonDir,
    ffmpegDir: path.join(root, 'addons', 'homekit-ccu-ffmpeg'),
    moduleDir: path.join(addonDir, 'node_modules', 'homekit-ccu'),
    logfile: vars.LOGFILE,
    calls: path.join(root, 'calls'),
    firewallLib: path.join(root, 'libfirewall.tcl'),
    lighttpdInit: path.join(root, 'S50lighttpd'),
    angelPidfile: path.join(root, 'lighttpd-angel.pid'),
    www: path.join(root, 'config', 'addons', 'www', 'homekit-ccu'),
    legacy: {
      monitCfg: path.join(root, 'monit', 'monit_hap-homematic.cfg'),
      lighttpdConf: path.join(root, 'lighttpd', 'hap-homematic.conf'),
      configDir: path.join(root, 'config', 'addons', 'hap-homematic'),
      hmAddons: path.join(root, 'hm_addons.cfg')
    }
  }
  const run = (cmd, env = {}) => childProcess.spawnSync('/bin/sh', [installer, cmd], {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, STUB_CALLS: paths.calls, ...env }
  })
  const read = (file) => fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : ''
  // the Tcl scripts handed to tclsh, in order
  const tclScripts = () => read(paths.calls + '.tcl').split('#--- end of script\n').filter(Boolean)
  return { ...paths, run, log: () => read(paths.logfile), callLog: () => read(paths.calls), tclScripts }
}

describe('HomeKit-CCU addon installer', () => {
  let t
  beforeEach(() => { t = setup() })
  afterEach(() => fs.rmSync(t.root, { recursive: true, force: true }))

  it('installs and reports completion when npm succeeds', () => {
    const res = t.run('install')
    expect(res.status).to.be(0)
    expect(fs.existsSync(path.join(t.moduleDir, 'index.js'))).to.be(true)
    expect(fs.existsSync(path.join(t.www, 'index.html'))).to.be(true)
    expect(t.log()).to.contain('Installation complete.')
  })

  // the configuration folder is part of every CCU backup (#54)
  describe('package in the configuration folder', () => {
    const pkg = () => path.join(t.root, 'config', 'addons', 'homekit-ccu', 'etc', 'homekit-ccu.tgz')
    beforeEach(() => {
      fs.mkdirSync(path.dirname(pkg()), { recursive: true })
      fs.writeFileSync(pkg(), 'package')
    })

    it('is removed after a successful install, with its empty folder', () => {
      expect(t.run('install').status).to.be(0)
      expect(fs.existsSync(pkg())).to.be(false)
      expect(fs.existsSync(path.dirname(pkg()))).to.be(false)
      expect(t.log()).to.contain('Installation complete.')
    })

    it('stays after a failed install, so it can run again', () => {
      expect(t.run('install', { STUB_NPM: 'fail' }).status).not.to.be(0)
      expect(fs.readFileSync(pkg(), 'utf8')).to.be('package')
      expect(t.run('install', { STUB_NPM: 'noindex' }).status).not.to.be(0)
      expect(fs.existsSync(pkg())).to.be(true)
    })
  })

  // applying the firewall makes the CCU log "iptables: Chain already exists" as user.err
  describe('firewall', () => {
    it('is left alone without the firewall library of OpenCCU', () => {
      expect(t.run('install').status).to.be(0)
      expect(t.run('uninstall').status).to.be(0)
      expect(t.tclScripts()).to.eql([])
    })

    it('is saved and applied by install and uninstall only when the list of ports changes', () => {
      fs.writeFileSync(t.firewallLib, '')
      expect(t.run('install').status).to.be(0)
      expect(t.run('uninstall').status).to.be(0)
      const scripts = t.tclScripts()
      expect(scripts.length).to.be(2)
      expect(scripts[0]).to.contain('foreach port {9874 49874} {')
      expect(scripts[1]).to.contain('foreach port [concat {9875 9874 49874 9950 ')
      scripts.forEach(script => {
        expect(script).to.contain('set before $Firewall_USER_PORTS\n')
        expect(script).to.contain('if {$Firewall_USER_PORTS ne $before} {\n  Firewall_saveConfiguration\n  Firewall_configureFirewall\n}')
        expect(script.split('Firewall_configureFirewall').length).to.be(2)
      })
    })

    // the configuration keeps the ports it opened in firewall-ports (lib/util/firewallPorts.js, #59)
    it('closes the ports the configuration opened on uninstall, read before the configuration is deleted', () => {
      fs.writeFileSync(t.firewallLib, '')
      const configDir = path.join(t.root, 'config', 'addons', 'homekit-ccu')
      fs.mkdirSync(configDir, { recursive: true })
      fs.writeFileSync(path.join(configDir, 'firewall-ports'), '9877 9878\n')
      expect(t.run('uninstall').status).to.be(0)
      expect(fs.existsSync(configDir)).to.be(false)
      expect(t.callLog()).to.contain('tclsh OWNED_PORTS=9877 9878\n')
    })

    it('closes only the fixed ports on uninstall without firewall-ports', () => {
      fs.writeFileSync(t.firewallLib, '')
      expect(t.run('uninstall').status).to.be(0)
      expect(t.callLog()).to.contain('tclsh OWNED_PORTS=\n')
    })

    // runs the scripts in a real tclsh against a stand-in of libfirewall.tcl, where there is one
    const hasTclsh = childProcess.spawnSync('tclsh', [], { input: 'exit 0' }).status === 0
    ;(hasTclsh ? it : it.skip)('applies the firewall only when a port was really removed (tclsh)', () => {
      fs.writeFileSync(t.firewallLib, '')
      expect(t.run('install').status).to.be(0)
      expect(t.run('uninstall').status).to.be(0)
      const [installScript, uninstallScript] = t.tclScripts()
      const lib = path.join(t.root, 'fake-libfirewall.tcl')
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
      expect(run(installScript, '9877 9878')).to.be('')
      expect(run(installScript, '9877 9874 9878 49874')).to.be('saved\napplied 9877 9878')
      expect(run(uninstallScript, '9877 9878')).to.be('')
      expect(run(uninstallScript, '9877 9950 9951')).to.be('saved\napplied 9877')
      // the ports of firewall-ports, nothing but numbers taken from it
      const withOwned = (ports, owned) => childProcess.execFileSync('tclsh', [], {
        input: uninstallScript.replace('source /lib/libfirewall.tcl', `source {${lib}}`),
        env: { ...process.env, PORTS: ports, OWNED_PORTS: owned }
      }).toString().trim()
      expect(withOwned('2010 9877 9878 1883 9950', '9877 9878\n')).to.be('saved\napplied 2010 1883')
      expect(withOwned('2010 9877 9878', '9878 ]; exec reboot; [ {9877} 9877x')).to.be('saved\napplied 2010 9877')
      expect(withOwned('2010 1883', '9877 9878')).to.be('')
    })
  })

  // the ffmpeg the add-on installed for the video doorbell (lib/util/ffmpegInstaller.js)
  it('keeps the installed ffmpeg on an update and removes it with the add-on', () => {
    fs.mkdirSync(t.ffmpegDir, { recursive: true })
    fs.writeFileSync(path.join(t.ffmpegDir, 'ffmpeg'), '')
    expect(t.run('install').status).to.be(0)
    expect(fs.existsSync(path.join(t.ffmpegDir, 'ffmpeg'))).to.be(true)
    expect(t.run('uninstall').status).to.be(0)
    expect(fs.existsSync(t.ffmpegDir)).to.be(false)
  })

  it('reset deletes the configuration and the pairing, stopping the server first', () => {
    fs.mkdirSync(t.moduleDir, { recursive: true })
    fs.writeFileSync(path.join(t.moduleDir, 'index.js'), '')
    const configDir = path.join(t.root, 'config', 'addons', 'homekit-ccu')
    fs.mkdirSync(path.join(configDir, 'persist'), { recursive: true })
    fs.writeFileSync(path.join(configDir, 'config.json'), '{}')
    fs.writeFileSync(path.join(configDir, 'persist', 'AccessoryInfo.0E1234567890.json'), '{}')
    fs.writeFileSync(path.join(configDir, '.hidden'), '')
    const res = t.run('reset')
    expect(res.status).to.be(0)
    expect(fs.readdirSync(configDir)).to.eql([])
    const daemon = t.callLog().split('\n').filter(line => line.startsWith('start-stop-daemon'))
    expect(daemon[0]).to.contain('--stop')
    expect(daemon[daemon.length - 1]).to.contain('--start')
    expect(t.log()).to.contain('Reset complete.')
  })

  it('reset starts the server also without a configuration directory', () => {
    fs.mkdirSync(t.moduleDir, { recursive: true })
    fs.writeFileSync(path.join(t.moduleDir, 'index.js'), '')
    expect(t.run('reset').status).to.be(0)
    expect(t.callLog()).to.contain('--start')
  })

  it('gives the WebUI files the time of the installation, so browsers load the new version', () => {
    expect(t.run('install').status).to.be(0)
    expect(Date.now() - fs.statSync(path.join(t.www, 'index.html')).mtimeMs).to.be.lessThan(60 * 1000)
  })

  it('removes WebUI files an update no longer has', () => {
    fs.mkdirSync(path.join(t.www, 'js'), { recursive: true })
    fs.writeFileSync(path.join(t.www, 'js', 'logview.js'), '')
    expect(t.run('install').status).to.be(0)
    expect(fs.existsSync(path.join(t.www, 'js', 'logview.js'))).to.be(false)
    expect(fs.existsSync(path.join(t.www, 'index.html'))).to.be(true)
  })

  // the CCU removes the upload directory update_script ran in while the background install
  // still works; npm needs a working directory that exists
  it('runs npm from an existing directory, not from the upload directory of update_script', () => {
    expect(t.run('install').status).to.be(0)
    expect(t.callLog()).to.contain('npm-version-cwd /\n')
    expect(t.log()).to.contain('NPM is: 10.0.0')
  })

  it('removes a half-installed addon directory before npm runs', () => {
    fs.mkdirSync(t.addonDir, { recursive: true })
    fs.writeFileSync(path.join(t.addonDir, 'package-lock.json'), '{}')
    const res = t.run('install')
    expect(res.status).to.be(0)
    expect(t.callLog()).to.contain('npm clean')
    expect(t.callLog()).not.to.contain('npm stale-lock')
  })

  it('fails without "Installation complete" when npm fails', () => {
    const res = t.run('install', { STUB_NPM: 'fail' })
    expect(res.status).not.to.be(0)
    expect(t.log()).to.contain('ERROR: npm install failed')
    expect(t.log()).to.contain('ENOTCACHED')
    expect(t.log()).not.to.contain('Installation complete')
    expect(fs.existsSync(t.www)).to.be(false)
  })

  it('fails when npm leaves no index.js behind', () => {
    const res = t.run('install', { STUB_NPM: 'noindex' })
    expect(res.status).not.to.be(0)
    expect(t.log()).to.contain('index.js')
    expect(t.log()).to.contain('ERROR')
    expect(t.log()).not.to.contain('Installation complete')
  })

  it('keeps the WebUI button of an existing installation when Node.js is too old', () => {
    fs.mkdirSync(path.join(t.moduleDir, 'etc'), { recursive: true })
    fs.writeFileSync(path.join(t.moduleDir, 'etc', 'hm_addon.js'), '')
    fs.writeFileSync(path.join(t.moduleDir, 'index.js'), '')
    const res = t.run('background_install', { STUB_NODE_VERSION: 'v20.11.0' })
    expect(res.status).not.to.be(0)
    expect(t.log()).to.contain('too old')
    expect(t.callLog()).not.to.contain('hm_addon.js')
    expect(fs.existsSync(path.join(t.moduleDir, 'index.js'))).to.be(true)
  })

  it('does not start the server when the background install fails', async function () {
    this.timeout(10000)
    const res = t.run('background_install', { STUB_NPM: 'fail' })
    expect(res.status).to.be(0)
    const start = Date.now()
    while (!/installation failed/.test(t.log())) {
      if (Date.now() - start > 8000) throw new Error('background install did not finish: ' + t.log())
      await new Promise(resolve => setTimeout(resolve, 50))
    }
    expect(t.callLog()).not.to.contain('start-stop-daemon --start')
    expect(t.log()).not.to.contain('Starting HomeKit-CCU')
  })

  // a CCU backup holds the rc.d script and the configuration, but not the program (.nobackup)
  describe('start after a restored CCU backup (#69)', function () {
    this.timeout(15000)
    const configDir = () => path.join(t.root, 'config', 'addons', 'homekit-ccu')
    const pkg = () => path.join(configDir(), 'etc', 'homekit-ccu.tgz')
    const monitCfg = () => path.join(t.root, 'monit', 'monit_homekit-ccu.cfg')
    const downloads = () => t.callLog().split('\n').filter(line => line.startsWith('curl '))
    const leftovers = () => fs.readdirSync(t.root).filter(name => name.startsWith('homekit-ccu-download'))
    let release

    beforeEach(() => {
      // a release archive like genscript.sh builds it; random content, so half of it is really cut off
      const dir = path.join(t.root, 'release')
      fs.mkdirSync(dir)
      fs.writeFileSync(path.join(dir, 'program'), require('crypto').randomBytes(20000))
      childProcess.execFileSync('tar', ['-czf', 'homekit-ccu.tgz', 'program'], { cwd: dir })
      childProcess.execFileSync('tar', ['-czf', 'release.tar.gz', 'homekit-ccu.tgz'], { cwd: dir })
      release = path.join(dir, 'release.tar.gz')
      // what the backup brings back
      fs.mkdirSync(configDir(), { recursive: true })
      fs.writeFileSync(path.join(configDir(), 'config.json'), '{"kept":true}')
      fs.mkdirSync(t.addonDir, { recursive: true })
      fs.writeFileSync(path.join(t.addonDir, '.nobackup'), '')
      fs.mkdirSync(path.dirname(monitCfg()), { recursive: true })
      fs.writeFileSync(monitCfg(), 'check process homekit-ccu')
    })

    const startAndWait = async (curl, env = {}) => {
      const res = t.run('start', { STUB_CURL: curl, STUB_PACKAGE: release, ...env })
      expect(res.status).to.be(0)
      const begin = Date.now()
      // the lock is released at the very end
      while (childProcess.spawnSync('flock', ['-n', path.join(t.root, 'homekit-ccu-install.lock'), 'true']).status !== 0) {
        if (Date.now() - begin > 12000) throw new Error('the installation did not finish: ' + t.log())
        await new Promise(resolve => setTimeout(resolve, 50))
      }
      expect(leftovers()).to.eql([])
      expect(fs.readFileSync(path.join(configDir(), 'config.json'), 'utf8')).to.be('{"kept":true}')
    }
    const expectInstalled = () => {
      expect(fs.existsSync(path.join(t.moduleDir, 'index.js'))).to.be(true)
      expect(t.callLog()).to.contain('start-stop-daemon --start')
      expect(fs.existsSync(pkg())).to.be(false)
    }
    const expectNotInstalled = () => {
      expect(t.callLog()).not.to.contain('start-stop-daemon --start')
      expect(t.log()).not.to.contain('HomeKit-CCU started')
      expect(t.log()).to.contain('was not installed again')
    }

    it('installs the release of its own version again and starts the server', async () => {
      await startAndWait('ok')
      expectInstalled()
      const version = /^VER=(.*)$/m.exec(fs.readFileSync(INSTALLER, 'utf8'))[1]
      expect(downloads().length).to.be(1)
      expect(downloads()[0]).to.contain(`https://github.com/bloop16/homekit-ccu/releases/download/v${version}/homekit-ccu-${version}.tar.gz`)
      expect(downloads()[0]).not.to.match(/ (-k|--insecure)/)
    })

    it('removes the monit config of the backup, monit would restart the missing server', async () => {
      await startAndWait('ok')
      expect(fs.existsSync(monitCfg())).to.be(false)
      expect(t.callLog()).to.contain('monit reload')
    })

    it('tries again while the network is not up and after an incomplete download', async () => {
      await startAndWait('000 503 cut ok')
      expectInstalled()
      expect(downloads().length).to.be(4)
    })

    it('gives up after 10 tries', async () => {
      await startAndWait('000')
      expectNotInstalled()
      expect(downloads().length).to.be(10)
    })

    it('does not try again when the release does not exist', async () => {
      await startAndWait('404')
      expectNotInstalled()
      expect(downloads().length).to.be(1)
      expect(t.log()).to.contain('GitHub has no release')
    })

    it('uses a package that is there already without a download', async () => {
      fs.mkdirSync(path.dirname(pkg()), { recursive: true })
      fs.copyFileSync(path.join(path.dirname(release), 'homekit-ccu.tgz'), pkg())
      await startAndWait('000')
      expectInstalled()
      expect(downloads()).to.eql([])
    })

    it('downloads nothing when Node.js is too old', async () => {
      await startAndWait('ok', { STUB_NODE_VERSION: 'v20.11.0' })
      expectNotInstalled()
      expect(downloads()).to.eql([])
      expect(t.log()).to.contain('too old')
    })

    it('leaves an installation that is running alone', () => {
      const lock = path.join(t.root, 'homekit-ccu-install.lock')
      const res = childProcess.spawnSync('flock', [lock, '/bin/sh', path.join(t.root, 'homekit-ccu'), 'start'], {
        cwd: t.root,
        encoding: 'utf8',
        env: { ...process.env, PATH: `${path.join(t.root, 'bin')}:${process.env.PATH}`, STUB_CALLS: t.calls }
      })
      expect(res.status).to.be(0)
      expect(t.log()).to.contain('already running')
      expect(t.callLog()).to.be('')
    })

    it('downloads nothing at a normal start', () => {
      fs.mkdirSync(t.moduleDir, { recursive: true })
      fs.writeFileSync(path.join(t.moduleDir, 'index.js'), '')
      expect(t.run('start').status).to.be(0)
      expect(downloads()).to.eql([])
      expect(t.callLog()).to.contain('start-stop-daemon --start')
      expect(fs.existsSync(monitCfg())).to.be(true)
    })
  })

  // OpenCCU: lighttpd-angel runs lighttpd, monit watches both by their pid files
  describe('lighttpd reload', () => {
    const withInitScript = () => fs.writeFileSync(t.lighttpdInit, '#!/bin/sh\necho "S50lighttpd $*" >> "$STUB_CALLS"\n', { mode: 0o755 })
    const lighttpdCalls = () => t.callLog().split('\n').filter(line => /^(S50lighttpd|killall|lighttpd) /.test(line))

    it('reloads through the init script while lighttpd-angel runs, without killing lighttpd', () => {
      withInitScript()
      fs.writeFileSync(t.angelPidfile, `${process.pid}\n`) // a live process
      expect(t.run('install').status).to.be(0)
      expect(t.run('uninstall').status).to.be(0)
      expect(lighttpdCalls()).to.eql(['S50lighttpd reload', 'S50lighttpd reload'])
    })

    // a reload restarts lighttpd: only for a changed config
    it('does not reload lighttpd on an update that leaves its config unchanged', () => {
      withInitScript()
      fs.writeFileSync(t.angelPidfile, `${process.pid}\n`)
      expect(t.run('install').status).to.be(0)
      expect(t.run('install').status).to.be(0)
      expect(lighttpdCalls()).to.eql(['S50lighttpd reload'])
      expect(t.log()).to.contain('lighttpd config unchanged')
    })

    it('reloads lighttpd on an update that changes its config', () => {
      withInitScript()
      fs.writeFileSync(t.angelPidfile, `${process.pid}\n`)
      fs.mkdirSync(path.join(t.root, 'lighttpd'), { recursive: true })
      fs.writeFileSync(path.join(t.root, 'lighttpd', 'homekit-ccu.conf'), '# config of an older version\n')
      expect(t.run('install').status).to.be(0)
      expect(lighttpdCalls()).to.eql(['S50lighttpd reload'])
    })

    it('starts lighttpd again through the init script when lighttpd-angel is gone', () => {
      withInitScript()
      fs.writeFileSync(t.angelPidfile, '999999999\n') // no such process
      expect(t.run('install').status).to.be(0)
      expect(lighttpdCalls()).to.eql(['S50lighttpd stop', 'killall lighttpd', 'S50lighttpd start'])
    })

    it('restarts lighttpd itself on a system without the init script', () => {
      expect(t.run('install').status).to.be(0)
      expect(lighttpdCalls()).to.eql(['killall lighttpd', 'lighttpd -f /etc/lighttpd/lighttpd.conf'])
    })
  })

  describe('legacy hap-homematic cleanup', () => {
    const BUTTONS = 'hap-homematic {CONFIG_URL /addons/hap-homematic/index.html CONFIG_DESCRIPTION {de x en y} ID hap-homematic CONFIG_NAME HAP-HomeMatic} '

    // hap-homematic is uninstalled first (update_script refuses otherwise); these can stay behind
    const createLeftovers = () => {
      const l = t.legacy
      fs.mkdirSync(path.dirname(l.monitCfg), { recursive: true })
      fs.writeFileSync(l.monitCfg, 'check process HapHomeMatic with pidfile /var/run/hap-homematic.pid\n')
      fs.mkdirSync(path.dirname(l.lighttpdConf), { recursive: true })
      fs.writeFileSync(l.lighttpdConf, '')
      fs.mkdirSync(l.configDir, { recursive: true })
      fs.writeFileSync(path.join(l.configDir, 'config.json'), '{}')
      fs.writeFileSync(l.hmAddons, BUTTONS)
    }

    it('removes what an uninstalled hap-homematic left behind but keeps its configuration', () => {
      createLeftovers()
      const res = t.run('install')
      expect(res.status).to.be(0)
      const l = t.legacy
      expect(fs.existsSync(l.monitCfg)).to.be(false)
      expect(t.callLog()).to.contain('monit reload')
      expect(fs.existsSync(l.lighttpdConf)).to.be(false)
      expect(t.callLog()).to.contain(`node ${path.join(t.moduleDir, 'etc', 'hm_addon.js')} hap-homematic\n`)
      expect(fs.existsSync(path.join(l.configDir, 'config.json'))).to.be(true)
      // the old button is removed before ours is created
      const calls = t.callLog()
      expect(calls.indexOf('hm_addon.js hap-homematic')).to.be.lessThan(calls.indexOf('hm_addon.js homekit-ccu'))
      ;['legacy monit config', 'legacy lighttpd config', 'legacy WebUI button']
        .forEach(step => expect(t.log()).to.contain(step))
      expect(t.log()).to.contain('Installation complete.')
    })

    it('does nothing when there are no leftovers', () => {
      fs.writeFileSync(t.legacy.hmAddons, 'homekit-ccu {CONFIG_URL /addons/homekit-ccu/index.html CONFIG_DESCRIPTION {de x en y} ID homekit-ccu CONFIG_NAME HomeKit} ')
      const res = t.run('install')
      expect(res.status).to.be(0)
      expect(t.callLog()).not.to.contain('hap-homematic')
      expect(t.callLog()).not.to.contain('legacy-rc')
      expect(t.callLog()).not.to.contain('monit')
      expect(t.log()).not.to.contain('legacy')
      expect(t.log()).to.contain('Installation complete.')
    })
  })

  it('points the start message at the log file the server uses', () => {
    const script = fs.readFileSync(INSTALLER, 'utf8')
    expect(script).not.to.contain('/tmp/homekit-ccu.log')
  })
})

// Runs update_script (what the CCU add-on upload executes) in a scratch copy of the extracted
// archive; CONFIG_DIR points into the scratch directory and node/the rc.d script are stubs.
const setupUpdate = () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hkccu-116u-'))
  const bin = path.join(root, 'bin')
  const archive = path.join(root, 'archive')
  const configDir = path.join(root, 'config')
  fs.mkdirSync(bin)
  fs.mkdirSync(archive)
  // node --version answers STUB_NODE_VERSION (empty output when unset, like a broken node)
  fs.writeFileSync(path.join(bin, 'node'), '#!/bin/sh\necho "$STUB_NODE_VERSION"\n', { mode: 0o755 })
  fs.writeFileSync(path.join(archive, 'homekit-ccu'), '#!/bin/sh\necho "rc $*" >> "$STUB_CALLS"\n')
  fs.writeFileSync(path.join(archive, 'homekit-ccu.tgz'), 'tgz')
  let script = fs.readFileSync(UPDATE_SCRIPT, 'utf8')
  const addonsDir = path.join(root, 'addons')
  ;[['CONFIG_DIR', configDir], ['ADDONS_DIR', addonsDir]].forEach(([name, value]) => {
    const line = new RegExp(`^${name}=.*$`, 'm')
    expect(line.test(script)).to.be(true) // update_script must keep defining ${name} on its own line
    script = script.replace(line, `${name}=${value}`)
  })
  fs.writeFileSync(path.join(archive, 'update_script'), script, { mode: 0o755 })
  const calls = path.join(root, 'calls')
  const run = (platform, nodeVersion) => childProcess.spawnSync('/bin/sh', ['update_script', platform], {
    cwd: archive,
    encoding: 'utf8',
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, STUB_CALLS: calls, STUB_NODE_VERSION: nodeVersion }
  })
  return {
    root,
    configDir,
    legacyRcScript: path.join(configDir, 'rc.d', 'hap-homematic'),
    legacyAddonDir: path.join(addonsDir, 'hap-homematic'),
    rcScript: path.join(configDir, 'rc.d', 'homekit-ccu'),
    tgz: path.join(configDir, 'addons', 'homekit-ccu', 'etc', 'homekit-ccu.tgz'),
    run,
    callLog: () => fs.existsSync(calls) ? fs.readFileSync(calls, 'utf8') : ''
  }
}

describe('HomeKit-CCU addon update_script', () => {
  let u
  beforeEach(() => { u = setupUpdate() })
  afterEach(() => fs.rmSync(u.root, { recursive: true, force: true }))

  it('installs on OpenCCU (HM-RASPBERRYMATIC) with Node.js 22+ and starts the background install', async () => {
    const res = u.run('HM-RASPBERRYMATIC', 'v22.12.0')
    expect(res.status).to.be(0)
    expect(fs.readFileSync(u.tgz, 'utf8')).to.be('tgz')
    expect(fs.statSync(u.rcScript).mode & 0o111).not.to.be(0)
    const start = Date.now()
    while (!/rc background_install/.test(u.callLog())) {
      if (Date.now() - start > 5000) throw new Error('background_install was not started')
      await new Promise(resolve => setTimeout(resolve, 20))
    }
  })

  it('accepts newer Node.js majors', () => {
    expect(u.run('HM-RASPBERRYMATIC', 'v24.3.0').status).to.be(0)
  })

  ;['CCU3', 'CCU2', ''].forEach(platform => {
    it(`refuses the platform '${platform}' without copying anything`, () => {
      const res = u.run(platform, 'v22.12.0')
      expect(res.status).to.be(1)
      expect(res.stderr).to.contain('unsupported platform')
      expect(res.stderr).to.contain('OpenCCU')
      expect(fs.existsSync(u.configDir)).to.be(false)
    })
  })

  it('refuses a too old Node.js before copying anything', () => {
    const res = u.run('HM-RASPBERRYMATIC', 'v20.11.0')
    expect(res.status).to.be(1)
    expect(res.stderr).to.contain('Node.js v20.11.0 is too old')
    expect(res.stderr).to.contain('Node.js 22 or newer')
    expect(fs.existsSync(u.configDir)).to.be(false)
    expect(u.callLog()).to.be('')
  })

  it('refuses when Node.js reports no version', () => {
    const res = u.run('HM-RASPBERRYMATIC', '')
    expect(res.status).to.be(1)
    expect(res.stderr).to.contain('Node.js not found')
    expect(fs.existsSync(u.configDir)).to.be(false)
  })

  it('refuses an unparsable Node.js version', () => {
    const res = u.run('HM-RASPBERRYMATIC', 'garbage')
    expect(res.status).to.be(1)
    expect(res.stderr).to.contain('too old')
    expect(fs.existsSync(u.configDir)).to.be(false)
  })

  describe('while hap-homematic is still installed', () => {
    const expectRefusal = (res) => {
      expect(res.status).to.be(1)
      expect(res.stderr).to.contain('hap-homematic is still installed')
      expect(res.stderr).to.contain('backup')
      expect(res.stderr).to.contain('uninstall hap-homematic')
      expect(fs.existsSync(u.rcScript)).to.be(false)
      expect(fs.existsSync(u.tgz)).to.be(false)
      expect(u.callLog()).to.be('')
    }

    it('refuses when its rc.d script exists', () => {
      fs.mkdirSync(path.dirname(u.legacyRcScript), { recursive: true })
      fs.writeFileSync(u.legacyRcScript, '#!/bin/sh\n')
      expectRefusal(u.run('HM-RASPBERRYMATIC', 'v22.12.0'))
    })

    it('refuses when its program directory exists', () => {
      fs.mkdirSync(u.legacyAddonDir, { recursive: true })
      expectRefusal(u.run('HM-RASPBERRYMATIC', 'v22.12.0'))
    })

    it('installs once only its configuration backup is left', () => {
      fs.mkdirSync(path.join(u.configDir, 'addons', 'hap-homematic'), { recursive: true })
      expect(u.run('HM-RASPBERRYMATIC', 'v22.12.0').status).to.be(0)
    })
  })

  it('does not mount /usr/local (CCU2-era leftover)', () => {
    expect(fs.readFileSync(UPDATE_SCRIPT, 'utf8')).not.to.match(/\bmount\b/)
  })
})

describe('HomeKit-CCU addon shell scripts', () => {
  const scripts = [INSTALLER, UPDATE_SCRIPT]
  const shells = ['/bin/sh', '/usr/bin/dash', '/bin/dash'].filter(sh => fs.existsSync(sh))

  it('parse with sh -n (and dash -n where available)', () => {
    shells.forEach(sh => scripts.forEach(script => {
      const res = childProcess.spawnSync(sh, ['-n', script], { encoding: 'utf8' })
      expect(res.status).to.be(0)
    }))
  })

  it('use no bash-only redirections or comparisons', () => {
    scripts.forEach(script => {
      const text = fs.readFileSync(script, 'utf8')
      expect(/&>/.test(text)).to.be(false)
      expect(/\[[^\]]*==[^\]]*\]/.test(text)).to.be(false)
    })
  })

  it('have LF line endings', () => {
    scripts.forEach(script => expect(fs.readFileSync(script, 'utf8').includes('\r')).to.be(false))
  })
})

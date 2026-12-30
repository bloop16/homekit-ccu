# Changelog

All notable changes to HomeKit-CCU are listed here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses
[Semantic Versioning](https://semver.org/). Versions up to 0.0.64 are those of hap-homematic.

## [Unreleased]

## [0.2.4] - unreleased

### Added
- A system variable shown as sensor (bool variable as contact, motion, leak, occupancy or smoke sensor) has the setting *Reverse the values*. The type *Contact* shows a variable that is on as closed, as hap-homematic did; for a variable like "heating on" that reads the wrong way round ([#64](https://github.com/bloop16/homekit-ccu/issues/64)). With the setting it shows as open. Without it a sensor stays as it is.

### Fixed
- After restoring a CCU backup, e.g. on a new SD card, HomeKit-CCU was missing and had to be installed by hand ([#69](https://github.com/bloop16/homekit-ccu/issues/69)): the program is not part of the backup, and the log still said "HomeKit-CCU started". The start now notices the missing program, downloads the release of the same version from GitHub and installs it in the background; configuration and HomeKit pairing come from the backup. This needs internet access, without it the log says what to do. It works with CCU backups made after the update to this version, as the start script comes from the backup.
- A system variable could stay "frozen" in Apple Home: its changes only arrive when the helper program `_hap_autotrigger_` on the CCU watches it, and that program was only built by *Update Trigger* with *Create/Update the CCU helper program* ticked. A variable mapped later, a program from hap-homematic or one that is not active never pressed the trigger key ([#64](https://github.com/bloop16/homekit-ccu/issues/64)). HomeKit-CCU now checks the program after each start and save and builds it again when a mapped variable is missing, it is not active or presses another key. The box counts as ticked unless it was switched off. The settings page shows the state of the program with *Repair helper program*, and the key list no longer offers channel 0 of a virtual remote, which has no key; nothing is preselected but the saved key. The program is built from the mapped variables, no longer from the listeners of the running accessories.
- The garage door of the special devices requeried its sensors after 30 seconds when *Sensor requery time* was never saved, although the settings page shows 5 seconds as the default; this is the case for a door that was set up with hap-homematic. It is 5 seconds now, as shown. A time you saved is not changed ([#62](https://github.com/bloop16/homekit-ccu/issues/62)).
- Each reload of the accessories (saving the configuration, refreshing the CCU cache) added one more listener per mapped system variable, until the add-on was restarted. The replaced accessories kept getting the changes of their variables, and the log showed e.g. `var Update Event V_HzModus will be handled by 5 registered callback` after four reloads ([#64](https://github.com/bloop16/homekit-ccu/issues/64)). A reload now starts with no variable listeners, as it already did for the datapoints of the devices, so each variable has one listener per accessory.

## [0.2.3] - 2026-12-04

### Changed
- HomeKit-CCU uses HAP-NodeJS 2.3.1, the HomeKit library, a correctness and security release ([release notes](https://github.com/homebridge/hap-nodejs/releases/tag/v2.3.1), [#51](https://github.com/bloop16/homekit-ccu/issues/51)). Pairing a new device is hardened (the key of the handshake now includes the setup code), and the files of the HomeKit pairing in the configuration folder can only be read by their owner. A damaged file of the pairing no longer stops the start but is set aside as `.<name>.corrupt-<time>` in the `persist` folder. Existing pairings stay as they are.

### Fixed
- The syslog of the CCU got the error messages `iptables: Chain already exists` and `ip6tables: Chain already exists` (as `user.err`) each time the add-on started or saved a new bridge, although nothing was wrong ([#50](https://github.com/bloop16/homekit-ccu/issues/50)). They come from the firewall of OpenCCU, which creates its `local-only` chain again whenever the firewall is applied. The add-on applied it on every start; now it does so only when the list of open ports really changes, so when its ports are already open the firewall is left alone and nothing is logged. Adding or removing a bridge can still log the two lines once, as that is OpenCCU applying the new ports.
- Installing or updating the add-on still logged the same two lines `iptables: Chain already exists` each time ([#57](https://github.com/bloop16/homekit-ccu/issues/57)): the installer applied the firewall to close the old configuration ports 9874/49874, also when they were long closed. Install and uninstall now apply it only when they really change the list of open ports, like the server since #50.
- The port of a bridge stayed open in the CCU firewall after the bridge was removed, and an uninstall left the ports of all bridges open ([#59](https://github.com/bloop16/homekit-ccu/issues/59)). The bridges get their ports in order from 9877 on each start, so removing one moves the ones after it: the port that was closed was taken again by the next bridge, and the last port stayed open for good. HomeKit-CCU now keeps the ports it opened in `firewall-ports` in its configuration folder, closes those no bridge needs any more, and an uninstall closes all of them. Ports it did not open are left alone. On the first start of this version it also closes ports between 9877 and 9949 that older versions (also hap-homematic) left open, unless something listens on them; each closed port is named in the log. Ports listed in `"firewallKeepPorts"` in `config.json` are never closed.
- The package of the add-on (`etc/homekit-ccu.tgz`, 3.4 MB) stayed in the configuration folder after the installation, so it was part of every CCU backup and added its full size to it, as it is already compressed ([#54](https://github.com/bloop16/homekit-ccu/issues/54)). The install only needs it while it runs; it is deleted after a successful install now (an update copies a new one anyway), and the next update removes the one of an older version. A failed install keeps it.

## [0.2.2] - 2026-11-09

### Changed
- HomeKit-CCU uses HAP-NodeJS 2.3.0, the HomeKit library. It does the handshakes of Apple devices with the crypto built into Node.js itself now ([homebridge/HAP-NodeJS#1135](https://github.com/homebridge/HAP-NodeJS/pull/1135)), so the add-on no longer does that itself, as it did since 0.2.1; the handshakes stay as fast. The new version also brings fixes of HAP-NodeJS, for example a malformed message from the video doorbell's data stream no longer stops the add-on, and a removed device no longer keeps its event registrations and controller storage.

### Fixed
- Two channels of the same type with the same name on one bridge, for example the outputs 3 and 4 of an HmIP-PSM both named after the plug, got the same accessory ID in Apple Home: the ID is made from the channel type and the name. The log only warned, and Apple Home mixed the two up, so switching one could switch or show the other. The second one is now left out of the bridge, with an error in the log naming both channels, and the settings page refuses such a name with *Another channel of this type already has this name on this bridge.* (*Ein anderer Kanal dieses Typs hat auf dieser Bridge schon diesen Namen.*). The IDs of all other accessories stay the same, so their rooms and automations in Apple Home are kept. A configuration that already has such a pair keeps the first channel; give the second one another name on the settings page.
- When the settings page refused to save new devices, the new device dialog and the setup assistant showed the reason in English also on a German page, for example *channel already in HomeKit*. The reason is now shown in the language of the page, as in the other dialogs.
- The watchdog registered the CUxD interface again every 5 minutes when it had no events, although its events still arrived, so the syslog of the CCU filled with pairs of INIT messages ([#45](https://github.com/bloop16/homekit-ccu/issues/45)). A quiet CUxD is asked with a ping first now: when its answer arrives as an event within 10 seconds, the registration is kept; only a failed ping or no event registers it again. BidCos-RF and HmIP-RF are watched as before.
- The file of a backup downloaded on the settings page was named day first and without leading zeros (`homekit-ccu-backup-31_10_2026_7_4_1.tar.gz`), so sorted by name the backups were not in the order of their time ([#42](https://github.com/bloop16/homekit-ccu/issues/42)). It is named year first with leading zeros now (`homekit-ccu-backup-2026-10-31_07-04-01.tar.gz`), in the local time of the CCU as before. Older backups can be restored as before.
- When the process behind the settings page ended, the next message to it took the whole add-on down with all HomeKit bridges (`uncaughtException … write EPIPE` in the log, a `.crash` file in the configuration folder). The bridges keep running now: the log names how the settings page process ended, and it is started again after 5 seconds (waiting up to 5 minutes when it keeps ending right away). Its own crash leaves the reason in a `.config.crash` file in the configuration folder, as the add-on does for itself.

## [0.2.1] - 2026-10-30

### Added
- *Reset HomeKit-CCU* (*HomeKit-CCU zurücksetzen*) on the settings page, under *Internals*: deletes the whole configuration after a question, with all HomeKit instances, devices, variables, programs and settings and the HomeKit pairing of all instances, and starts the add-on again as after a new installation ([#39](https://github.com/bloop16/homekit-ccu/issues/39)). The page loads again once the add-on is back. Before, a fresh start needed SSH, or uninstalling and installing the add-on again. Over SSH the same is `/usr/local/etc/config/rc.d/homekit-ccu reset`. The installed ffmpeg of the video doorbell stays.

### Fixed
- Right after a start, Apple Home showed some devices as "No Response", and the log said that their read handlers "didn't respond at all", for example for thermostats. Every Apple device connects to every bridge at once after a start, and the handshake of each connection ran in JavaScript: on a Raspberry Pi about 115 ms each, which kept the add-on busy for some 15 seconds. The handshakes now use the crypto built into Node.js (about 2 ms each).
- The CCU showed *Configuration data pending* (*Konfigurationsdaten stehen zur Übertragung an*) for an HmIP doorbell (e.g. HmIP-DSD-PCB) mapped as doorbell: the add-on had reported its key presses to the CCU as unused ([#32](https://github.com/bloop16/homekit-ccu/issues/32)). It reported the datapoints it uses before those that it registers only after asking the CCU (low battery, tamper, faults, keys, remotes, doorbells), and one of them reported before was then reported as unused. Now only the datapoints of a device without any accessory are reported as unused, and a datapoint registered after the report is reported as used then, also one that an older version reported as unused.
- The settings page stayed empty after the update to 0.2.0 when an adblocker such as uBlock Origin was on ([#37](https://github.com/bloop16/homekit-ccu/issues/37)): its privacy list (EasyPrivacy) blocks files named `logview.js`, and the page could not run without the log view. The log view is now named `journal.js` and is loaded only when the log is opened, so if an adblocker blocks it all the same, only the log view fails, with a message to allow the page in the adblocker. An update now also removes the files of the settings page that the new version no longer has, such as the old `logview.js`; before, they stayed on the CCU.

## [0.2.0] - 2026-10-12

### Added
- A switch channel (STATE on/off) can be added as a contact sensor (window or door contact) in Apple Home, for example a CUxD universal control unit set up as SWITCH for a contact the CCU has no device for ([#22](https://github.com/bloop16/homekit-ccu/issues/22)). On is open, off is closed; *Reverse the values* turns it around. A switch still gets the switch service unless the contact sensor is chosen.
- CI builds the add-on package of every pull request and push to master, to install on a CCU for testing: it is attached to the run on GitHub (*Artifacts*, kept 30 days) as a pre-release of the next patch version (after 0.1.4: `homekit-ccu-0.1.5-pr.<pull request>.<run>` or `homekit-ccu-0.1.5-dev.<run>`), so the CCU offers the next release as update.
- *Remove helper program* (*Hilfsprogramm entfernen*) next to *Update Trigger* on the settings page: removes the helper program of the variable trigger (`_hap_autotrigger_`) from the CCU after a question, and switches *Create/Update the CCU helper program.* (*CCU Hilfsprogramm erzeugen/aktualisieren*) off, so saving the trigger does not create it again. Before, the program stayed on the CCU when the box was switched off and had to be deleted in the WebUI of the CCU. Only a program of that name is removed.
- *Clear log* (*Log leeren*) in the log view of the settings page: empties the log of the add-on and its older part (`homekit-ccu.log.1`), after a question. The add-on writes on into the emptied log, whose first line says that it was cleared.
- *Show log* on the settings page (*Log anzeigen*): the log of the add-on on the page instead of only as a download. It starts with the last 1000 lines and shows new ones every few seconds while it is open (*Pause* stops that), errors and warnings marked in colour, in the light and the dark mode. The levels can be switched off and the lines searched, as text or, with the button `.*`, as regular expression (any case; one that is no valid one marks the field). The levels are filtered by the add-on, which reads further back for them (at most 4 MB), so with debug switched off in the view the other lines are found also when debug lines fill the end of the log; the view says how far back it goes. Only the end of the log and then the new lines are read, never the whole file.

### Changed
- The trigger of the variables on the settings page has a card of its own below their list, *Trigger and helper program* (*Trigger und Hilfsprogramm*): the key and *Create/Update the CCU helper program.* in it, *Update Trigger* and *Remove helper program* at its bottom. The button for new variables stays alone below the list.
- *Update Trigger* says whether the trigger was saved (and that the helper program is being updated, when its box is ticked), or asks for a trigger key when none is chosen. Before, it gave no answer, and without a key nothing happened.
- *Enable Debug* (*Debug einschalten*) moved from the menu of the settings page into the log view, as the switch *Debug log* (*Debug-Log*) next to *Pause*: the debug lines are switched on where they are read. The switch shows the mode the add-on reports, so also a change made elsewhere, and goes back when the request is refused.
- *Download Log* (*Log herunterladen*) is no longer in the menu of the settings page: the log view has the same button below the log.

### Fixed
- The interfaces were registered at the CCU before the add-on listened for its events, and when that port (9875) was in use, the add-on kept running without any changes from the CCU (Apple Home showed old states) until it was restarted, with only an error in the log. The interfaces are registered now once the add-on listens; a port in use is tried again after 30 s, then after twice as long each time, at most every 10 minutes.
- Every save in the settings (which reloads the accessories) added one more listener for new devices of the CCU: after many saves, one message of the CCU about new devices made the add-on read the device list from the CCU as many times at once. It is read once now, however often the settings were saved.
- An update of the add-on restarted the CCU's web server (lighttpd) also when its configuration for the add-on had not changed, and the installation log showed "Reloading lighttpd: ERROR". lighttpd now only reloads when that configuration changes (a new installation, or a version that changes it).
- The installation log showed no npm version ("NPM is:"): the CCU removes the upload directory while the installation still runs in it, and npm fails without a working directory. The installation now runs from `/`.
- The log of the add-on (`/var/log/homekit-ccu.log`, in the memory of the CCU) was moved to `homekit-ccu.log.1` at 2 MB only when the add-on started; with debug on it grew by several MB an hour until the next start. It is now moved at 5 MB, at the start and while running, and the configuration service writes into the new file instead of into the moved one.
- Right after the add-on started, Apple Home sometimes showed a device as "No Response" for a few seconds, and the log said that its read handler "didn't respond at all", for example for a thermostat whose values were not known yet. Its reads waited behind the scripts the add-on runs on the CCU at the start (databases, values of all devices). The reads and commands of Apple Home now go before that background work on the CCU.
- *Create/Update the CCU helper program.* (*CCU Hilfsprogramm erzeugen/aktualisieren*) in the settings of the variable trigger could not be switched off: after saving, the box was ticked again, and the next save switched the helper program back on. After *Update Trigger*, the box also showed off until the page was reloaded, and the next *Update Trigger* switched the helper program off. The box now stays as saved and shows it.
- After a start, every read of Apple Home for a low battery, a tampered device or a fault (window and door contacts, smoke detectors and others) went to the CCU on its own, one after the other, for up to 15 minutes, and the reads came close to the time after which Apple Home shows "No Response". These values were missing from the values the add-on reads at the start, because their devices only register them after asking the CCU whether they exist. They are now read together with one or two more scripts right after the start ([#28](https://github.com/bloop16/homekit-ccu/issues/28)).

## [0.1.4] - 2026-10-03

### Added
- A language menu in the header of the settings page (next to the theme): *Browser language* (as before), *English* or *Deutsch*. The choice is kept per browser and reloads the page.

### Added
- DALI gateway HmIP-DRG-DALI: each DALI channel gets only the controls its lamp can use. The channels were colour lights with a colour wheel and white temperature whatever lamp was connected; the capability the gateway reports for the channel (switch, dimmer, tunable white, RGB or RGBW) now decides: a plain dimmable lamp has brightness only, a tunable white lamp brightness and white temperature, a switch only on and off. A channel nothing is connected to, or one the CCU does not answer for, keeps everything. (hap-homematic #721)
- Combined signal giver HmIP-MP3P: its light channels (6 to 8) are a lightbulb with brightness and one of the eight colours of the device, like the HmIP-BSL. They showed up before as plain dimmers without an effect. The sound and the signals of the device are not available in Apple Home. (hap-homematic #624)

### Fixed
- A device could not be added when its file of saved values (`<host>_<device>_<channel>.pstore`, which keeps for example the last activation) was empty or cut off, as a power loss or a full disk leaves it ("Unexpected end of JSON input"). Such a file is now put aside as `.pstore.corrupt` with one warning in the log, the device starts without its old values, and a values file is written whole or not at all. A value that cannot be written (disk full) is logged instead of failing the device.
- The add-on did not start at all when its restart counter (`persist/restartCounter.json`, written at every start) was empty or cut off, as a power loss leaves it ("Unexpected end of JSON input"). Such a file counts from 0 now, with one warning in the log, and the counter is written whole or not at all; a counter that cannot be saved is logged instead of ignored.
- The CCU reported an update to an older version for ever when a pre-release (like 0.1.4-rc.1) was installed, because the update check answers the latest release and the CCU only compares the two as text. The check now answers the installed version, so no update is reported, unless the release is newer than it.
- The picture of a doorbell from a URL was not shown when the URL redirects (for example from http to https, or a camera or webhook behind a proxy): up to 5 redirects are followed now, never from https to http, and the user and password of the URL are sent only to its own host.
- A doorbell picture that could not be read when the add-on started was never tried again with *Read the picture again after* set to 0; it is tried again every minute now (with another time set, after that time).
- When the picture of a doorbell could not be loaded, the reason was only in the debug log while Apple Home showed the device picture on white, or a plain image. It is now written to the log as a warning, once for every reason.
- The menu of the settings page did not scroll on a phone: on a screen lower than the menu (about 820 px, so most phones held upright and every phone held sideways) the entries at its end (debug, log, support, changelog, restart) could not be reached. The menu now scrolls below its title.
- One timeout of the CCU's script engine (Rega) could empty the stored devices, variables, programs, rooms and functions; on the next start all mapped accessories disappeared from Apple Home, together with their rooms and automations. A database is now only replaced by a complete answer of the CCU, and an empty one that an older version saved is fetched again on the next start.
- Switching, variables and programs hung until the add-on was restarted when the connection to Rega dropped in the middle of an answer. The request now fails and the next one is served.
- An interface whose first registration failed when the add-on started (its daemon not ready yet, a refused connection) got no events until the add-on was restarted. It is now registered again after 30 s, then after twice as long each time, at most every 10 minutes.
- *Reset instance* in the settings never got an answer from the configuration service: the browser kept the request open and the list of bridges was not refreshed. It is answered now and the list is refreshed; a reset that fails or is refused (an unknown bridge) shows a message.
- Restoring a backup was reported as success also when the add-on refused it (unsafe entries, no `config.json`, not a tar archive) or when no file was uploaded: the dialog closed, nothing was restored and no message said why. Such an upload is refused now with the reason, which the dialog shows, and the dialog stays open for another file.
- *Enable Debug* and *Disable Debug* on the settings page showed no change until the page was reloaded: the page was sent the old mode, before the add-on had switched it, and the next update came 3 minutes later. The button now changes as soon as the debug mode is switched. Each click also started another update every 3 minutes, which no longer happens.
- A number variable shown as light sensor (*LuxOmeter*, e.g. the power of a balcony power plant) was refused by HomeKit whenever it was 0, with a warning in the log at every start and refresh, because the lowest light level HomeKit takes is 0.0001 lux. The sensor shows 0.0001 then, and every value of a number variable is kept within the range of its characteristic (a brightness or humidity at most 100) and sent as a number instead of a text.
- After installing, updating or uninstalling the add-on, OpenCCU reported "WatchDog: lighttpd-restart" and monit showed lighttpd as "Does not exist" for ever, while the WebUI still ran: the installer killed lighttpd, which also ended the lighttpd-angel that runs it, and started a lighttpd of its own that monit does not know. lighttpd is now reloaded through OpenCCU's own init script, gracefully, so a running WebUI page is not cut off. A lighttpd left in this state by an older version is ended and started properly on the next update.

## [0.1.3] - 2026-10-01

### Added
- *Picture as live video* in the settings of a doorbell without camera (off by default): opening the tile in Apple Home showed the picture for a moment and then a crossed out camera, because the camera refuses live video. Switched on, the picture is sent as an H.264 stream over SRTP that homekit-ccu makes itself in JavaScript, still without ffmpeg: an IDR frame with the picture uncompressed (at most 640x480), repeated as often as the bit rate Apple Home asks for allows (every 2 to 20 s), and frames between that only repeat it. A picture that is read again (*Read the picture again after*, e.g. the snapshot a camera stores) and has changed is shown by a running live video within about a second. A session ends when Apple Home stops it, the viewer disconnects, or the viewer stops sending RTCP after it sent some.

### Fixed
- On a CCU that runs the add-on itself, an interface that was quiet for 300 s got no events any more until the add-on was restarted: the watchdog registered it again with the address of the machine, but the event server of a local CCU listens only on 127.0.0.1. It happened on quiet interfaces, for example BidCos-RF with few devices at night, or CUxD. The watchdog now registers with the same address as the first connect.
- HM-Sec-SD-2: a degraded smoke chamber was never reported as fault. The datapoint was written `1:ERROR_SMOKE_CHAMBER` instead of `1.ERROR_SMOKE_CHAMBER` and looked up on a channel that does not exist.
- HM-TC-IT-WM-W-EU: the low temperature of the Eve schedule was 17 °C again after every restart (saved as `tempLow`, read as `tempLo`), and the next change of the schedule sent 17 °C to every low period of the week program on the thermostat.
- A number setting of 0 was shown as its default in the settings dialogs, e.g. *Read the picture again after* 0 as 10, and saving the dialog for any other change stored the default.
- The dialog of variables and programs replaced a stored 0, a switched off checkbox or an empty text with the default when it was saved, for example `AWAY_ARM` 0 of an alarm variable became 1 after only renaming it. A default of 0 was never filled in. A stored empty text is also shown as empty now.

## [0.1.2] - 2026-09-26

### Added
- Doorbells that Apple Home shows as doorbell: Apple Home knows a doorbell only as part of a camera, so a doorbell now has a camera with a still image, without ffmpeg and without live video. It is listed under "Cameras & Doorbells", a ring is notified with the picture and plays the chime on a HomePod. Like a video doorbell has to (HAP 11.3.2) it has a microphone and a speaker, which never stream. HmIP-DSD-PCB, HmIP-DBB and HM-Sen-DB-PCB are added as doorbell (the other choice is a programmable switch; windows, doors and the like are no longer offered for them); any other key or contact becomes one as special device "Doorbell". The picture is the one of the device in the CCU, a URL, a file, or one uploaded in the settings (stored with the configuration, so the backup has it). A picture that is replaced, like the snapshot a camera stores behind a URL, is read again when Apple Home asks for it, at most every 10 s (adjustable) and in the background; camera pictures fill the tile. The HmIP-DSD-PCB rings on a key press, or on its state when its channel is set to switch or contact mode in the CCU. Rings closer than 3 s count once.
- Video doorbell: *Install ffmpeg* in its settings downloads the static build of the Homebridge project (ffmpeg-for-homebridge v2.2.2, FFmpeg 8.0; arm64, x64 and 32 bit arm), installs it only when its SHA-256 matches the one of the add-on into its own directory (kept on updates, not in the backup, removed on uninstall) and starts the video doorbells. Its snapshot can come from a URL or file (also uploaded, read again every 10 s) instead of the video, so a battery camera is not woken for every snapshot. It rings like the doorbell (states when they become active, rings closer than 3 s once) and on the same datapoints.

### Changed
- The video doorbell is an accessory of the bridge it is assigned to, like the doorbell, instead of an accessory with a setup code of its own. Assigned to a bridge it stayed out of it, so the paired bridge looked empty, and its own port was not opened in the firewall. A video doorbell added to Apple Home with its own code before has to be removed there; it appears in its bridge. Without ffmpeg it stays out of the bridge instead of showing an empty accessory.

### Fixed
- Programs of the CCU could not be added since 0.1.0: the dialog sends no service class (a program has one only), and since the hardening in 0.1.0-rc.10 the configuration service refuses a save without a known class. Nothing was stored, the dialog closed as if it had worked, and the program list stayed empty. A program is now always stored as program accessory, whatever the browser sends; a program the CCU does not have is refused.
- The dialogs for new and edited variables and programs closed as if saving had worked when the configuration service refused it; they now show the reason and stay open. A program that is already added is marked in the list of new programs again.
- URL credentials (`rtsp://user:password@…`) in settings, for example the video source of a video doorbell, were written to the debug log with the objects the configuration service sends to the page.
- A video source that is neither a URL nor ffmpeg arguments starting with `-` (e.g. `re -f lavfi …`) was taken for a URL: ffmpeg looked for a file of that name and snapshot and stream failed. It is refused when saving, with the reason, and named in the log at the start.
- Live video stopped after about 30 s behind the restrictive firewall of the CCU: the viewer sends RTCP and talkback to a random UDP port, which the firewall drops, and the watchdog ended the stream. The return ports now come from 9950–9979, which the add-on opens while there is a video doorbell (and closes when there is none or the add-on is uninstalled).
- A video doorbell had no speaker without a talkback target and no microphone without audio; HAP requires both, and Apple Home then shows a doorbell but never asks it for a picture. It always has both now; audio and talkback still only stream when they are set.
- Live video with Opus audio broke off with packet times of 60 ms (Apple Watch, home hubs): the audio packets were limited to 188 bytes, too small for 60 ms at 24 kbit/s, and ffmpeg ended the whole stream. Their size now follows bit rate and packet time; a packet time Opus does not know takes 20 ms instead of ending the stream.
- The first press of every key after the add-on started never reached Apple Home, also the first ring of a doorbell (since 0.1.1-rc.4). The key accessories took the first event as the answer to the start query, but since the start values are read in bulk a key press has no start value. The other way round, a key accessory created later (saving the configuration) could report the last press again as a new one. A key press now never gets a start value, and every key event is a press.
- "CCU duty cycle" showed no value on a CCU without BidCos-RF devices: only BidCos-RF was asked. Like the CCU itself, the add-on now asks BidCos-RF and HmIP-RF, and the radio module of HmIP-RF can be chosen. A duty cycle of 0 % (an idle radio) is shown now; before, it counted as "no value".
- "CCU temperature" showed no value in a virtual machine (OVA, Proxmox): there is no CPU temperature there, the system page of the CCU shows "n/a" as well. It is only offered where the system has a temperature (a thermal zone, or the coretemp sensor of x86 hardware); an existing one answers "No Response" instead of an invalid value.

### Removed
- The special devices "HTTP switch" (unrelated to the CCU; https without a port went to port 80) and "battery indicator from a datapoint" (the devices show their battery level themselves). Stored ones are removed from the configuration at the first start, the log names them.

## [0.1.1] - 2026-09-24

### Added
- Setup assistant, step "Bridges and rooms": proposed bridges can be removed and bridges of your own added in every layout, not only floors. A name that is empty or already taken is refused before anything is created.

### Fixed
- Devices showed "No Response" when Apple Home read many values at once (app opened, bridge started): every read went to Rega, which runs one script at a time, and the later reads took longer than the 10 s of hap-nodejs. Reads are now answered from the values the CCU reports by its events; the values of all datapoints in use are read with a few bulk scripts at the start and every 15 minutes (catching lost events, never key presses), and Rega is asked only for a value not known yet, once for simultaneous reads. Where a device is asked again on purpose (KeyMatic after a command, garage door sensors, read-only switches, blinds, dimmers and Winmatic when they stop moving) it still goes to the CCU. The start values come with the bulk read instead of one request per datapoint. The setting "Force Cache usage" is gone, this is now always the case.
- A failed read of the low battery state (LOWBAT/LOW_BAT) left HomeKit without any answer.
- The configuration service ran with debug logging whenever the add-on started: the switch reached it as the text "false", which counts as true.
- The CCU session id could reach the log: in the session check of the configuration service (debug) and in the URL of a refused api request.
- Without BidCos-RF devices every start warned that the duty cycle of BidCos-RF is not available; it is no longer asked for then.
- Backup, log and support downloads answered `{"error":"Forbidden"}`: they submitted a hidden form, and because OpenCCU sends `Referrer-Policy: no-referrer`, the browser posted it with `Origin: null`, which the origin check refuses. The files are now fetched from the same origin and saved by the browser.
- "Reset pairing" deleted the pairing files from the configuration service while the bridge in the main process was still running and could write them again. The main process now stops the bridge with hap-nodejs' `destroy()`, which removes its pairing data, and publishes it anew; a reset requested during a reload runs right after it.
- The configuration service wrote nothing into `/var/log/homekit-ccu.log`, so refused api calls left no trace; it now logs into the file of the add-on.
- Firefox over HTTPS showed an empty configuration ("CORS request did not succeed", [#1](https://github.com/bloop16/homekit-ccu/issues/1)): the page came from the WebUI, its api from port 49874, and Firefox trusts the certificate of the CCU per port. The api now uses the address and port of the WebUI (lighttpd passes `/addons/homekit-ccu/api/` to the configuration server), so there is no cross-origin request and no second certificate. If the configuration server does not answer at all, the page says so and connects by itself once it runs.
- Uninstalling never closed the firewall ports 9874/49874: the shell replaced the port list of the Tcl script by an empty text.
- CUxD events were dropped ("multiCall unable to find Interface for HAP_CUxD."): CUxD often answers the registration only after binrpc's 5 s timeout, so the interface counted as not connected. The registration with CUxD now waits up to 30 s on a connection of its own (other commands keep 5 s), and an event with the id of the add-on marks its interface as connected. Switch states of CUxD devices reach Apple Home again.
- The RPC watchdog started a new reconnect every 10 s while the previous one was still waiting; late events no longer bring back an interface that is being disconnected, and the BIN-RPC connections of dropped interfaces are closed on a reload instead of reconnecting forever.
- A command for an interface that is not connected never finished; after a start without BidCos-RF devices the duty cycle query hung and the class settings were never rebuilt.
- Faults of `reportValueUsage` ("Transmission is pending", "Invalid XML-RPC message") were logged as `unhandledRejection`. They are harmless hints of the daemon and now only appear in the debug log.
- A read that failed at the CCU (e.g. a Rega error for a value not known yet) left HomeKit without any answer for most characteristics: the read handler stopped before it called back, hap-nodejs waited 10 s ("didn't respond at all"), Apple Home showed "No Response" and the rejection went unhandled. All read handlers now answer such a read with the last known value and write the failure into the debug log.

### Changed
- Saving the configuration only restarts bridges whose name, setup code or HomeKit id changed, and a bridge whose pairing is reset. The others keep running and get their new devices in one step, so Apple Home never sees them go away and a pairing that is going on is not broken.
- The log shows when a bridge is paired or unpaired, and warnings of hap-nodejs about invalid values of a device (they can make Apple Home refuse a bridge); the same warning is logged at most once a minute per bridge.
- The setup assistant asks to create the rooms in Apple Home first: while adding a bridge, Apple Home only offers existing rooms.
- The ports 9874 and 49874 are no longer used on the CCU; the installation closes them in the firewall. In remote mode the configuration stays on port 9874.
- The log names the version of the add-on and of Node.js at every start.
- A successful registration at an interface of the CCU is logged once (before, only in debug mode, so a connected HmIP-RF was not visible); the reconnects of the watchdog are not.
- "compatible devices found" is logged once per start; the rebuilds whenever the configuration page is opened only appear in the debug log.

## [0.1.0] - 2026-09-24

First release of the fork for OpenCCU 3.89+ (Node.js 22.12+). Moving from hap-homematic is
described in [doc/upgrading.md](doc/upgrading.md).

### Added
- Multi-gang switch actuators (e.g. HmIP-DRSI4, HmIP-BS2, HMW-IO-12) can become one Apple Home accessory with a switch per output, chosen per device in "new device" and in the setup assistant. The outputs share one room; Apple Home can still show them as separate tiles. Off by default, existing accessories stay as they are.
- New devices: HmIP-SWSD-2/-3 smoke detectors, Door Lock Drive Pro (DLP) and door lock sensor (DLS), irrigation valve (WSM) with run time, water stop (WSS), particulate sensor (SFD) as air quality, CO₂ traffic light HM-CC-SCD, window drive (MOD-WD-VK), presence detector (SPI) as occupancy sensor, sirens (ASIR) as an alarm switch, HmIP-ESI energy sensor (Eve), alarm actuator HM-Sec-SFA and door controller outputs.
- Remotes and wall buttons as one accessory with numbered buttons (ServiceLabel), instead of one accessory per key.
- Venetian blind tilt for HM-LC-Ja1PBU, colour temperature for HmIP-RGBW/LSC/E27/GU10, a latch "Open" switch and jammed state for the KeyMatic, a separate humidity sensor for wall thermostats.
- [Device list](doc/devices.md) with every supported family and how it looks in Apple Home.
- Thermostats (HmIP-eTRV, HmIP-WTH, heating groups, HM-CC-RT-DN, HM-TC-IT): heating state from the valve position, Eve valve position, "No Response" while unreachable.
- "No Response" in Apple Home for every HomeMatic device while the CCU reports it unreachable.
- Battery service for all battery-powered sensors that report LOW_BAT; StatusTampered and StatusFault for contacts, smoke detectors and other devices that report sabotage or errors.
- HoldPosition for HomematicIP blinds, CarbonDioxideSensor for the HmIP-SCTH230, "in use" for measuring plugs from their power.
- Accessory information as Apple expects it: manufacturer eQ-3, model = device type, serial number = channel address, firmware version read from the device.
- Light, dark and automatic theme in the configuration UI.
- Private security reports (SECURITY.md), Dependabot, CI on Node.js 22 and 24.

### Changed
- CCU groups (`INT…`, e.g. HmIP heating groups) are shown above their member devices in the setup assistant and in "new device"; ticking a group deselects what it sets in its members (e.g. their thermostats), everything else stays choosable. The setup assistant has a bridge field per device; a changed device moves to that bridge's section, devices left out can be brought back.
- New special devices start with the choice of their kind (video doorbell, garage door, HTTP switch, ...) and then show only the settings of that kind; rarely needed ones (ffmpeg, video size, actor delays) stay folded. Editing keeps the kind. The list shows readable kinds.
- Setup assistant, first entry of the menu and started on a new installation: proposes bridges from the CCU rooms (one per room, per floor or one for everything, small rooms on a shared bridge, locks and alarm on a bridge of their own) and the devices of the chosen functions. Bridges, rooms, devices, channels, names and Apple Home types stay changeable; a preview shows the result. New bridges start without devices, the assistant shows their QR codes and pairing state, then publishes the devices so they land in the room of their bridge. Devices already in HomeKit are never moved. It replaces the welcome wizard.
- Native defaults when a device is added: contacts as contact sensors, buttons as programmable buttons, wall thermostats as thermostats, plugs as outlets, switch actuators as switches, rain sensors as leak sensors, garage drive lights as lightbulbs. Devices that are already set up keep their type.
- Weather stations always show temperature, humidity and light natively in Apple Home; wind, rain and pressure stay in the Eve app. Multi-service accessories mark their main service, so Apple Home shows the right tile.
- HomeKit core: @homebridge/hap-nodejs 2.2 (was hap-nodejs 0.11), video doorbell on CameraController with Opus/AAC-ELD audio and optional two-way audio (`audio_return_target`), `advertiser` setting (bonjour-hap, ciao, avahi).
- Bridges are called "HomeKit-CCU" and "HomeKit-CCU <instance>"; accessory names follow Apple's rules. Accessory identities are unchanged, so rooms, scenes and automations stay.
- Battery level scales between empty and full cells instead of dividing by the nominal voltage.
- "New device" lists devices instead of single channels: search across device, channel, room and serial, a room filter, devices already in HomeKit and the second and third virtual channel of HomematicIP outputs hidden until asked for. Ticking a device selects its useful channels; the keys of a remote are one row. A second step sets name, Apple Home type (e.g. switch, outlet or light) and bridge for all chosen channels, which are saved at once. Each device shows its picture from the CCU WebUI; filters for CCU function (Gewerk), kind of device and radio system; the virtual CCU keys (HM-RCV-50, HmIP-RCV-50) are hidden until asked for.
- Configuration UI on Bootstrap 5.3 with a responsive layout; jQuery 4, Chart.js 4, showdown 2.1 with DOMPurify, qrcode-generator 2.0. "HomeKit Instances → Settings" is now "Publish devices".
- The configuration UI and its API require a CCU administrator session, also on the CCU; `config.json` gets `"configVersion": 2`, which turns the check on once for configurations from hap-homematic.
- Moving from hap-homematic works through its backup: the installer refuses to run while hap-homematic is installed; restoring a backup brings back configuration and HomeKit pairing.
- Installer: only OpenCCU, Node.js check before anything is copied, offline installation from the bundled package (about 3.5 MB), log in `/var/log/homekit-ccu.log` with rotation at 2 MB, monit service `HomekitCCU`.
- Dependencies: commander 15, formidable 3, binrpc 4.3, homematic-xmlrpc 2.0, fakegato-history 0.6.7 vendored without Google Drive; moment and chalk replaced by Node.js built-ins. Linting with neostandard (ESLint 9).

### Fixed
- A restored backup never brought back the persistent values of the accessories (the host name was not read correctly). The Support download failed while the session check is on.
- A new special device without an explicitly chosen bridge was on no bridge; it now goes to the first one. A second special device with the same name replaced the first; it is refused. The special device list did not refresh after saving.
- The virtual keys of HmIP-RCV-50 were offered as one remote with 50 buttons; each key is a programmable switch again, as for HM-RCV-50.
- Doorbell buttons (HmIP-DSD-PCB, HmIP-DBB, HM-Sen-DB-PCB) are added as a programmable switch: Apple Home shows a doorbell without a camera as "not supported". The doorbell service stays selectable.
- Saving a device answered before the configuration was written, so publishing right after could miss the change.
- Settings that are on by default could not be switched off permanently in the device dialog.
- Thermostat modes: OFF, HEAT and AUTO switch reliably, HEAT after OFF restores the last temperature, 0.5 °C steps, BidCos valve state no longer ×100, boost switch named "<name> Boost".
- Contacts: tilted and open count as open; "reverse" no longer flips the battery warning; Eve open/closed times.
- Garage doors, door lock drive, blinds, Winmatic, door opener, smoke detectors, weather stations, thermometers, plugs, RGB lights and buttons: correct states and values (details in the git history), no NaN or out-of-range values before the first event.
- Bridge PIN of a new installation changed on every start; bridge reset in the UI never removed the pairing.
- Restoring a backup kept the new keys, so Apple Home no longer recognised the bridge.
- The configuration server no longer ends on a directory request, a failed read or a failed session renewal; RPC event servers survive socket errors.
- Configuration UI: "reset instance" threw before doing anything, a failed save left the device dialog hanging.

### Removed
- The old Express configuration server, the in-UI update flow, the Debmatic instructions, an unfinished duplicate switch class (its devices move to the switch class automatically) and other unused code and images.

### Security
- Names from the CCU are shown as text in the configuration UI; before, a name containing HTML ran as script (stored XSS).
- Setup codes and the content of `config.json` are no longer written to the log; the video doorbell gets a random setup code instead of a fixed default.
- Same-origin CORS for the configuration API, session check for the live updates, update-check.cgi without query-string injection, ffmpeg errors in the log with credentials masked.
- The event servers (9875/9876) only take calls from the CCU and this machine; on the CCU they listen on 127.0.0.1 and port 9875 is closed in the CCU firewall again. Before, any host on the LAN could send fake device states to HomeKit.
- Service class names from the API and from `config.json` (also from a restored backup) must be classes of `lib/services`; a path could reach `require()` before.
- A restore upload is refused before anything is stored unless it carries a valid session (header), one restore at a time; backup and restore use private temp directories that are removed afterwards.
- No CCU session ids, setup codes or URL credentials in the log any more (ReGa scripts, IPC and HTTP switch messages); the log file is readable by root only.
- Without the session check the API only answers requests to an own address or name (DNS rebinding). Bridge ids like `__proto__` and non-numeric channel ids in datapoint queries are refused. The video doorbell only starts a program named ffmpeg.
- Downloads (backup, log, support data) post the session instead of putting it into the URL; the pairing code and port of a bridge are shown as text.
- sockjs (server and browser client, unmaintained) is replaced by long polling over the authenticated API: fewer dependencies, the same live updates.

## [0.0.16]
* Fixed Rega timeout causing full server crash — unhandledRejection now logged without process exit
* Added .catch() to all Rega Promise chains (fetchAllDevices, fetchRooms, hazDatapoint, setValue, setVariable, getVariableValue, runProgram, auth checks) — Rega errors no longer crash the server
* Rega requests are now serialised via a module-level queue — prevents socket hang-ups when Apple Home or the wizard triggers concurrent Rega calls
* Rega script() now retries up to 3 times with 5s delay on transient failures; ping uses 0 retries with 5s timeout
* Rega retry counter fixed — was stuck at "attempt 1/3" due to recursive setTimeout; replaced with async for loop
* Rega HTTP requests now use `Connection: close` and `agent: false` — fixes persistent socket hang-ups caused by Node.js HTTP keep-alive connection reuse against single-threaded ReGaHss
* Rega Content-Length now uses `Buffer.byteLength()` for correct byte count with multi-byte characters
* Rega queue adds 150ms pause between consecutive requests to avoid overloading ReGaHss
* Rega constructor accepts a `tag` parameter for per-caller log context (e.g. `[Rega] [getValue]`, `[Rega] [fetchRooms]`)
* Switched mDNS advertiser from ciao to bonjour-hap — fixes HomeKit device discovery failing on OpenCCU
* pingRega uses a short 5s timeout; unexpected Rega responses are now logged verbatim
* getValue() now fires events on cache hits — fixes registerAddressForEventProcessingAtAccessory needing ignoreCache=true workaround
* Fixed compatibleObjects IPC handler not calling sendObjects() — UI now updates when device list is loaded
* Removed npm registry version check — was always failing (package not public) and logging noise on every UI load
* Fixed console() typo (should be console.log) in configurationsrv shutdown handler
* Removed empty NotFound RPC handler, unused getValue()/callback param in setVariable, empty init() method
* HomeKit Instances UI: 3 overlapping action buttons merged into a responsive btn-group with CoreUI icons; text labels hidden on small screens
* Rega queue now rejects all pending requests when Rega is down — prevents flooding the log with retries from queued requests
* Version check cached — no longer reads package.json on every heartbeat (every 180s)
* Welcome wizard: skip bridges whose room is missing instead of showing "room not found" error
* Welcome wizard: fixed `playload` → `payload` typo breaking instance creation
* Welcome wizard: spelling fixes (recomented → recommended, Num o → Num of, channelzToAdd → channelsToAdd)
* Updated German locale keys to match corrected English strings
* Consolidated all addon lifecycle scripts (install.sh, uninstall.sh, start.sh, preinstall.sh) into single rc.d script
* rc.d script: install/uninstall_app/uninstall_config/start/stop/restart as named functions with dynamic dispatch
* rc.d log(): date format matches server output `[M/D/YYYY, H:MM:SS AM/PM]`; fixed `${@:2}` bashism for BusyBox ash compatibility
* rc.d background_install(): uses flock-based locking to prevent parallel installs; runs in background so CCU WebUI returns immediately
* rc.d status(): reports install and server state via flock lock check and PID file
* rc.d info(): dynamically shows install progress, hides config button and action buttons during install, shows "Server stopped" when not running
* rc.d install(): npm install failure now detected and logged instead of silently continuing with empty module directory
* rc.d stop(): pgrep pattern changed to `node.*homekit-ccu` to avoid killing the installer process
* rc.d run_server(): removed pipe to tee that prevented start-stop-daemon from fully detaching (caused WebUI overlay to hang)
* update_script: install runs in background so CCU WebUI popup returns immediately instead of timing out
* Unsupported platform now fails with error instead of silently exiting

## [0.0.15]
* Renamed project from hap-homematic to homekit-ccu
* npm package is now bundled in the addon tar — no public registry access required at install time
* Version is now derived from package.json as the single source of truth (addon_installer/VERSION removed)
* Node.js version is now shown alongside the addon version in CCU System Control
* Fixed OpenCCU compatibility issues
* Rega communication: added request queue (serializes concurrent requests to single-threaded Rega) and automatic retry with exponential backoff
* Improved error handling: added unhandledRejection handler, .catch() on all Promise chains in CCU/RPC/config layers
* Removed dead code: empty init() method, unused RPC NotFound handler, obsolete _index.js (2034 lines)
* Removed npm registry version check — config UI no longer requires internet access
* Fixed console() typo in configuration service
* Addon installer: safer process killing (xargs -r, error suppression), proper service stop/reinstall on update
* Build script: pre-build cleanup removes stale tarballs
* Lighttpd proxy config: reorganized with section comments and explicit ssl.engine per socket

## [0.0.64]
* OpenCCU compatibility
* Config UI is now proxied through lighttpd (ports 9874 HTTP, 49874 HTTPS) — fixes firewall and iframe issues on OpenCCU
* Addon firewall ports (9874, 49874) are automatically opened/closed on install/uninstall
* Dynamic XML-RPC port remapping for OpenCCU internal daemon ports (32001/32010/39292 → 2001/2010/9292)
* Node.js preinstall check — automatically downloads Node.js 20 if missing or too old
* Minimum Node.js version bumped to >= 20
* Removed vulnerable `ip` npm package (CVE-2024-29415), replaced with built-in Node.js modules
* Fixed `serialize-javascript` prototype pollution vulnerability via dependency override
* Fixed TotalConsumption Eve characteristic (UInt16 → FLOAT) for correct energy readings
* Fixed welcome wizard reopening after completion
* Fixed empty API response parsing error
* Optional basic auth for XML-RPC connections in remote mode (`-U`/`-P` CLI options)
* Config server bind address adapts to local vs remote mode
* Improved error handling for RPC init and translation file loading

## [0.0.63]
* Just one BugFix (in some cases the ui will not get devices from core)

## [0.0.62]
* mostly bugfixes
* added HmIP-BSL Lights
* added variable based Light sensor


## [0.0.61]
* added HmIP-DLD
* a backup file name will now contain the current date in the name
* some bugfixes

## [0.0.60]
* fixed the admin changelog bug
* added HmIP-SCTH230
* fixed var trigger helper generator
* fixed a crash that may occur when there are multiple service UUIDs in one instance
* temp sensor for HmIP-SRD is now optional
* added HomeMaticVariableBinarySwitchAccessory to use variables as other than switches (Fan / Lightbulb ...)
* added voltage level for MULTI_MODE_INPUT_TRANSMITTER

## [0.0.59]
* added HM-ES-TX-WM
* DIMMER are now available as Homekit FANs
* added HmIP-STE2-PCB
* first Test HmIP-HDM1
* Bug fixes
* introducing some fresh new bugs


## [0.0.58]
* Bug Fixes for Thermometer and Weather Station
* added HmIP-DSD-PCB
* auto refresh for cached ccu data on at the point the user loads the ui
* added HmIP-SRD


## [0.0.57]
* restore from backup will also restore the accessory infos for an existing homekit mapping
* new : reset of an instance
* added SIMPLE_SWITCH_RECEIVER to support garage door drives
* added all types of Keys as a Trigger for a Motion sensor
* support for HM-SwI-3-FM 
* support for HM-LC-DW-WM
* better HmIP-MOD-HO support
* BugFixes
* some fresh new Bugs


## [0.0.56]
* BugFixes

## [0.0.55]
* Bug fixes
* new Instances are now able to setup by using the qr code
* added some new device types


## [0.0.54]
* Bug Fixes
* customizable lock mode for Keymatic 
* CCU Temperature Chart 

## [0.0.53]
* fixed a problem that some installations are not able to create or edit devices anymore

## [0.0.51]
* worked on some timing issues

## [0.0.50]
* added multiple key device
* added http device
* fixed a bug in garage door


## [0.0.49]
* fixed a bug that some installations are not able to add new devices
* fixed a bug that special devices are not added anymore


## [0.0.48]
* bugfixes
* garage door datapoint now have selectors
* devices can be assigned to multiple hap instances

## [0.0.47]
* pimped dimmers
* garage door service has no onTime settings
* added variable based devices
* fixed some bugs


## [0.0.46]
* removed a bug in BROLL

## [0.0.45]
* eve thermo for HM-TC-IT-WM-W-EU
* fix for garage service
* some other bug fixes
* new problems new bugs 

## [0.0.44]
* flexible Alarm System
* Thermostats have not Off/Manu/Auto Modes
* Blinds with Slats
* some bugfixes
* even more new bugs


## [0.0.43]
* optional Co2 Variable for Thermometer
* some UI BugFixes
* alarm system will now send pushes
* other bug fixes
* introduced fresh new bugs

## [0.0.42]
* the welcome wizzard is back after a short visit at the beach 

## [0.0.41]
* changed WebUI to use WebSockets (beta)
* added Battery Indicators
* fixed evehistory for variables and ccu temp sensor
* fixed HmIP-MOD-HO

## [0.0.40]
* bugfix

## [0.0.39]
* some bug fixes and improvements 

## [0.0.38]
* Added a config backup
* Monitoring is now optional
* Bugfix for variables and programs with : in names
* Bugfix HmIP RadiatorThermostate
* Special device Garagedoor opener will now work with KEY devices
* Added HmIP-SWO-*
* Removed HmIP-ASIR support cause there is no need
* Fixed WinMatic


## [0.0.37]
* added optional ramp time for dimmers thanks to @comtel2000
* new hap instances will be named as HomeMatic .... (removed the _ ) thanks to @detLAN for researching this
* added a support dialog for new devices and issues


## [0.0.36]
* added HmIP-SWD

## [0.0.35]
* added HmIP-SWO-*
* added HmIP-STHO, 
* added HmIP-SRH
* added HmIP-SAM(Contact version)

## [0.0.34]
* Fix for Instances/Settings

## [0.0.33]
* some tweeks for the webUI

## [0.0.32]
* added sorting for webui lists
* implemented a nicer update button

## [0.0.31]
* only setup the monitor if system is not in debug and there was a pid file created by the launcher

## [0.0.30]
* homekit-ccu will install a config for the raspberrymatic monitoring service (if there is one)
* added variable based thermometers
* new special device which will show the ccu core temperature

## [0.0.29]
* WebUI Fixed Internals in left menu
* Fixed AlarmSystem (internal vs night mode)

## [0.0.28]
* prevent the system from crash on invalid GarageDoorSensors configuration
* changed State() to Value() for fetching data from ccu
* added JALOUSIE channel to blind accessories
* removed fault characteristics from leak sensor (there is no such datapoint)

## [0.0.27]
* changed a https client call - for backwards compatibility to old node8 version on ccu3 devices

## [0.0.26]
* added special devices
* fixed CCU startup bug
* added optional ccu authentication for configuration page
* added optional https transport for configuration page

## [0.0.25]
* Added IP Blinds

## [0.0.24]
* Added WinMatic
* Changed Plugin installer to prevent backing up all the stuff (RaspberryMatic Only)

## [0.0.23]
* Bugfix for devices with service configuration like devtype:channeltype
* added a testmode

## [0.0.22]
* the webUI is now able to show the changelog
* more interal logging


## [0.0.21]
* fixed a bug, which prevents the plugin from knowing about some smoke detectors
* added a listener, to "newDevice" event on the interface, so the plugin will query the ccu for new devices, as the are teached in the ccu

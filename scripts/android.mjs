// The Android emulator that Dockerfile.dev installs, with Firefox for Android
// on it.
import { execFile as execFileCallback, execFileSync, spawn } from 'node:child_process'
import { mkdirSync, openSync, existsSync } from 'node:fs'
import path from 'node:path'
import { promisify } from 'node:util'

const execFile = promisify(execFileCallback)

const avd = 'transover'
const port = 5554
export const serial = `emulator-${port}`
export const firefoxApk = 'org.mozilla.firefox'
const userHome = process.env.ANDROID_USER_HOME

async function adb(...args) {
  const { stdout } = await execFile('adb', ['-s', serial, ...args])
  return stdout.trim()
}

async function isRunning() {
  const { stdout } = await execFile('adb', ['devices'])
  return stdout.split('\n').some(line => line.startsWith(`${serial}\t`))
}

// Boots the emulator unless it is already running. stop() shuts down only an
// emulator this started, saving its state so that the next boot is quick.
export async function startEmulator() {
  if (await isRunning()) return { stop() {} }

  const { stdout: avds } = await execFile('emulator', ['-list-avds'])
  if (!avds.split('\n').includes(avd)) {
    execFileSync('avdmanager', ['create', 'avd', '--name', avd, '--package', process.env.ANDROID_SYSTEM_IMAGE, '--device', 'pixel_7'], {
      input: 'no\n',
      stdio: ['pipe', 'inherit', 'inherit'],
    })
  }

  mkdirSync(userHome, { recursive: true })
  const logPath = path.join(userHome, 'emulator.log')
  const log = openSync(logPath, 'a')
  const emulator = spawn('emulator', [
    '-avd', avd,
    '-port', String(port),
    '-no-window',
    '-no-audio',
    '-no-boot-anim',
    '-no-metrics',
    // The swiftshader modes segfault on boot in the container.
    '-gpu', 'guest',
  ], { stdio: ['ignore', log, log] })

  function onEarlyExit(code, signal) {
    console.error(`The emulator exited (${signal || `code ${code}`}) while booting - see ${logPath}`)
    process.exit(1)
  }
  emulator.once('exit', onEarlyExit)

  console.log('Booting the Android emulator...')
  await adb('wait-for-device')
  while (await adb('shell', 'getprop', 'sys.boot_completed') !== '1') {
    await new Promise(resolve => setTimeout(resolve, 1000))
  }
  emulator.off('exit', onEarlyExit)

  return { stop: () => adb('emu', 'kill') }
}

export async function installFirefox() {
  const packages = await adb('shell', 'pm', 'list', 'packages', firefoxApk)
  if (packages.split('\n').includes(`package:${firefoxApk}`)) return

  const { version } = await (await fetch('https://product-details.mozilla.org/1.0/mobile_versions.json')).json()
  const apk = path.join(userHome, `fenix-${version}.apk`)
  if (!existsSync(apk)) {
    console.log(`Downloading Firefox for Android ${version}...`)
    execFileSync('curl', [
      '-fL', '--progress-bar', '-o', apk,
      `https://archive.mozilla.org/pub/fenix/releases/${version}/android/fenix-${version}-android-x86_64/fenix-${version}.multi.android-x86_64.apk`,
    ], { stdio: 'inherit' })
  }
  await adb('install', apk)
}

// Turns on Settings → Remote debugging via USB, which web-ext needs to install
// the extension, by writing Firefox's preferences file as root (the AOSP
// system image allows adb root). Firefox writes that file from memory as it
// runs, hence the force-stop; and before Firefox first runs there is no file,
// so it is created with the owner and SELinux context of the app's data
// directory. Writing through the existing file keeps its own.
export async function enableRemoteDebugging() {
  await execFile('adb', ['-s', serial, 'root'])
  await adb('wait-for-device')

  const app = `/data/data/${firefoxApk}`
  const prefs = `${app}/shared_prefs/fenix_preferences.xml`
  const setting = '<boolean name="pref_key_remote_debugging" value="true" />'
  await adb('shell', [
    'set -e',
    `am force-stop ${firefoxApk}`,
    `if [ ! -f ${prefs} ]; then`,
    `  mkdir -p ${app}/shared_prefs`,
    `  printf '<?xml version="1.0" encoding="utf-8" standalone="yes" ?>\\n<map>\\n</map>\\n' > ${prefs}`,
    `  chown -R $(stat -c %u:%g ${app}) ${app}/shared_prefs`,
    `  chcon -R $(stat -c %C ${app}) ${app}/shared_prefs`,
    `  chmod 771 ${app}/shared_prefs`,
    `  chmod 660 ${prefs}`,
    'fi',
    `sed -e '/pref_key_remote_debugging/d' -e 's#</map>#    ${setting}\\n</map>#' ${prefs} > /data/local/tmp/fenix_preferences.xml`,
    `cat /data/local/tmp/fenix_preferences.xml > ${prefs}`,
    'rm /data/local/tmp/fenix_preferences.xml',
  ].join('\n'))
}

// Mirrors the screen in a window. Mouse presses and drags reach the device as
// a finger would; hovering is not forwarded, since a phone has no hover.
export function showScreen() {
  return spawn('scrcpy', [
    '--serial', serial,
    '--no-audio',
    '--no-mouse-hover',
    '--window-title', 'Transover on Android',
    '--verbosity', 'error',
  ], {
    stdio: 'inherit',
    // scrcpy's bundled adb would restart the adb server at its own version.
    env: { ...process.env, ADB: path.join(process.env.ANDROID_HOME, 'platform-tools', 'adb') },
  })
}

// adb shell hands its arguments to the device's shell as one command line.
export function openUrl(url) {
  const quoted = `'${url.replaceAll('\'', '\'\\\'\'')}'`
  return adb('shell', 'am', 'start', '-a', 'android.intent.action.VIEW', '-d', quoted, firefoxApk)
}

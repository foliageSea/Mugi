import assert from 'node:assert/strict'
import test from 'node:test'
import {
  WebUsbConnection,
  agentCommand,
  detectThumbnailMime,
  filterBatchIconPackages,
} from '../dist/index.js'

const pngBase64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9ZKx8AAAAASUVORK5CYII='

function stream(bytes = new Uint8Array()) {
  const payload = typeof bytes === 'string' ? new TextEncoder().encode(bytes) : bytes
  return new ReadableStream({
    start(c) {
      c.enqueue(payload)
      c.close()
    },
  })
}

function makeAgentConnection(responder) {
  const commands = []
  const dex = new Uint8Array(112)
  dex.set(new TextEncoder().encode('dex\n035\0'))
  const adb = {
    serial: 'agent-fixture',
    disconnected: new Promise(() => {}),
    subprocess: {
      shellProtocol: {
        async spawn(command) {
          commands.push(command)
          const output = responder(command) ?? new Uint8Array()
          return {
            stdout: stream(output),
            stderr: stream(),
            exited: Promise.resolve(0),
            kill() {},
          }
        },
      },
    },
    async sync() {
      return {
        async write({ file }) {
          for await (const _chunk of file) {
            /* consume */
          }
        },
        async dispose() {},
      }
    },
  }
  const connection = new WebUsbConnection({}, adb, 'Pixel', 0, 0, {
    appIconSource: async () => dex,
  })
  return { connection, commands }
}

test('agent helpers quote commands, filter batch packages, and detect thumbnail mime', () => {
  const cmd = agentCommand('/data/local/tmp/mugi/mugi-agent.dex', 'files-search', [
    '/sdcard/My Dir',
    "a'b",
  ])
  assert.match(cmd, /dev\.mugi\.agent\.Main 'files-search' '\/sdcard\/My Dir'/)
  assert.deepEqual(
    filterBatchIconPackages(['com.example.one', 'com.example.one', 'bad;cmd', 'android']),
    ['com.example.one', 'android'],
  )
  const jpeg = new Uint8Array(20)
  jpeg.set([0xff, 0xd8, 0xff, 0xe0])
  assert.equal(detectThumbnailMime(jpeg), 'image/jpeg')
  assert.equal(detectThumbnailMime(new Uint8Array(20)), undefined)
})

test('WebUSB agent supports apps-list, batch icons, search, thumbnail, and media-scan', async () => {
  const jpegBytes = new Uint8Array(24)
  jpegBytes.set([0xff, 0xd8, 0xff, 0xe0])
  const { connection } = makeAgentConnection((cmd) => {
    if (cmd.includes("'apps-list'"))
      return JSON.stringify({
        apps: [
          {
            package: 'com.example.app',
            name: '示例应用',
            system: false,
            disabled: false,
            launchable: true,
            versionName: '2.0',
            versionCode: 20,
            apkSize: 4096,
          },
        ],
      })
    if (cmd.includes("'app-icons-batch'"))
      return JSON.stringify({ icons: { 'com.example.app': pngBase64 } })
    if (cmd.includes("'files-search'"))
      return JSON.stringify({
        path: '/sdcard',
        query: 'photo',
        truncated: false,
        results: [
          {
            path: '/sdcard/DCIM/photo.jpg',
            name: 'photo.jpg',
            size: 1200,
            isDir: false,
            mtime: 100,
          },
        ],
      })
    if (cmd.includes("'thumbnail'")) return jpegBytes
    if (cmd.includes("'media-scan'"))
      return JSON.stringify({ ok: true, path: '/sdcard/DCIM/photo.jpg' })
    if (cmd.includes("'ui-hierarchy'"))
      return JSON.stringify({
        width: 1080,
        height: 2400,
        packageName: 'com.android.settings',
        nodeCount: 1,
        truncated: false,
        root: {
          index: 0,
          id: 'android:id/content',
          className: 'android.widget.FrameLayout',
          packageName: 'com.android.settings',
          text: '',
          contentDesc: '',
          bounds: [0, 0, 1080, 2400],
          clickable: false,
          enabled: true,
          checked: false,
          focused: false,
          scrollable: false,
          visible: true,
          children: [],
        },
      })
    if (cmd.includes("'processes'"))
      return JSON.stringify({
        totalMemoryKb: 8388608,
        availableMemoryKb: 4194304,
        lowMemory: false,
        processes: [
          {
            pid: 1001,
            uid: 10123,
            processName: 'com.example.app',
            packageName: 'com.example.app',
            appName: '示例应用',
            importance: 'foreground',
            pssKb: 51200,
            rssKb: 64000,
            threads: 18,
          },
        ],
      })
    if (cmd.includes("'displays'"))
      return JSON.stringify({
        displays: [
          {
            id: 0,
            name: 'Built-in Screen',
            width: 1080,
            height: 2400,
            densityDpi: 420,
            state: 2,
          },
        ],
      })
    return ''
  })

  const apps = await connection.agentApps()
  assert.equal(apps.length, 1)
  assert.equal(apps[0].name, '示例应用')

  const icons = await connection.appIconsBatch(['com.example.app', 'bad;pkg'])
  assert.equal(icons.size, 1)
  assert.equal(icons.get('com.example.app').type, 'image/png')

  const search = await connection.searchFiles('/sdcard', 'photo')
  assert.equal(search.results[0].path, '/sdcard/DCIM/photo.jpg')

  const thumb = await connection.fileThumbnail('/sdcard/DCIM/photo.jpg', 128)
  assert.equal(thumb.type, 'image/jpeg')

  const scan = await connection.mediaScan('/sdcard/DCIM/photo.jpg')
  assert.equal(scan.ok, true)

  const hierarchy = await connection.uiHierarchy()
  assert.equal(hierarchy.root.id, 'android:id/content')

  const procs = await connection.agentProcesses()
  assert.equal(procs.processes[0].appName, '示例应用')

  const displays = await connection.agentDisplays()
  assert.equal(displays[0].name, 'Built-in Screen')
})

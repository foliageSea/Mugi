import assert from 'node:assert/strict'
import test from 'node:test'
import { AudioPlayer, ScrcpyAudioEncoderError, WebUsbSession } from '../dist/scrcpy/index.js'
import { audioEncoderFailed } from '../dist/scrcpy/audio-error.js'
import { serverCommand, serverFileMissing } from '../dist/helpers.js'
import { WebUsbConnection } from '../dist/index.js'

const opusLog = '[server] ERROR: Could not create default audio encoder for opus'
const aacLog = '[server] ERROR: Could not create default audio encoder for aac'
const encode = (text) => new TextEncoder().encode(text)
const nextTurn = () => new Promise((resolve) => setImmediate(resolve))
const fatal = Uint8Array.of(0, 0, 0, 1)
const video = new Uint8Array(82)
video.set(encode('h264'), 65)
video[69] = 0x20 // Keyframe packet PTS flag
video[80] = 1 // Payload length
video[81] = 0x65

function socket() {
  let c
  let ended = false
  const writable = new WritableStream()
  return {
    stream: {
      readable: new ReadableStream({
        start(controller) {
          c = controller
        },
      }),
      writable,
    },
    send(bytes) {
      c.enqueue(bytes)
    },
    close() {
      if (!ended) {
        ended = true
        c.close()
      }
    },
  }
}

function setup(t, support = true) {
  const configs = []
  const attempts = []
  const events = []
  const errors = []
  let owner
  const global = (name, value) => {
    const previous = globalThis[name]
    globalThis[name] = value
    t.after(() => {
      if (previous === undefined) delete globalThis[name]
      else globalThis[name] = previous
    })
  }
  global(
    'window',
    Object.assign(new EventTarget(), {
      AudioContext: class {
        async close() {}
      },
    }),
  )
  global('document', new EventTarget())
  global(
    'AudioDecoder',
    class {
      static async isConfigSupported(config) {
        configs.push(config)
        return { supported: support }
      }
      configure() {
        this.state = 'configured'
      }
      close() {
        this.state = 'closed'
      }
    },
  )
  global('EncodedVideoChunk', class {})
  global(
    'VideoDecoder',
    class {
      constructor(hooks) {
        this.hooks = hooks
      }
      configure() {
        this.state = 'configured'
      }
      decode() {
        this.hooks.output({ displayWidth: 64, displayHeight: 64, close() {} })
      }
      close() {
        this.state = 'closed'
      }
    },
  )
  const canvas = Object.assign(new EventTarget(), { getContext: () => ({ drawImage() {} }) })
  const connection = {
    registerSessionCleanup: () => () => {},
    claimAudio(id) {
      owner = id
      return true
    },
    releaseAudio(id) {
      if (owner === id) owner = undefined
    },
    releasePowerOwner: () => false,
    async startSession(opts, _signal, codec) {
      const last = attempts.at(-1)
      assert.ok(!last || last.closed, 'the previous attempt closes before another starts')
      if (opts.audio) assert.equal(owner, 'test', 'retain audio ownership across retries')
      const audio = opts.audio ? socket() : undefined
      const attempt = {
        codec: opts.audio ? codec : undefined,
        video: socket(),
        control: socket(),
        audio,
        log: '',
        closed: false,
        writes: [],
      }
      attempt.control.stream.writable = new WritableStream({
        write: (bytes) => attempt.writes.push(bytes),
      })
      attempts.push(attempt)
      const exited = new Promise((resolve) => {
        attempt.exit = resolve
      })
      return {
        video: attempt.video.stream,
        control: attempt.control.stream,
        audio: audio?.stream,
        process: { exited },
        logs: () => attempt.log,
        settledLogs: async () => {
          await nextTurn()
          return attempt.log
        },
        async close() {
          attempt.closed = true
          attempt.video.close()
          attempt.control.close()
          audio?.close()
          attempt.exit(0)
        },
      }
    },
  }
  const session = new WebUsbSession(
    connection,
    { id: 'test', opts: { audio: true, mode: 'display', startApp: 'example.app' } },
    canvas,
    {
      onFirstFrame: () => events.push(['frame']),
      onControlReady: () => events.push(['control']),
      onAudioFallback: (codec) => events.push(['fallback', codec]),
      onError: (e) => errors.push(e),
    },
  )
  t.after(() => session.close())
  session.start()
  return { attempts, events, errors, configs, getOwner: () => owner, session }
}

async function waitForAttempt(attempts, n) {
  for (let i = 0; i < 10 && attempts.length < n; i++) await nextTurn()
  assert.equal(attempts.length, n)
  await nextTurn()
  return attempts[n - 1]
}

test('encoder failures require explicit initialization evidence from the attempt', () => {
  assert.equal(audioEncoderFailed(opusLog, 'opus'), true)
  assert.equal(audioEncoderFailed(opusLog, 'aac'), false)
  const stack = (fn, owner) =>
    'android.media.MediaCodec$CodecException\n\tat android.media.MediaCodec.' +
    fn +
    '(Native Method)\n\tat ' +
    owner +
    '.encode(AudioEncoder.java:253)'
  assert.equal(
    audioEncoderFailed(
      stack('native_configure', 'com.genymobile.scrcpy.audio.AudioEncoder'),
      'opus',
    ),
    true,
  )
  assert.equal(
    audioEncoderFailed(
      stack('native_configure', 'com.genymobile.scrcpy.video.SurfaceEncoder'),
      'opus',
    ),
    false,
  )
  assert.equal(
    audioEncoderFailed(
      stack('queueInputBuffer', 'com.genymobile.scrcpy.audio.AudioEncoder'),
      'opus',
    ),
    false,
  )
  assert.equal(
    audioEncoderFailed(
      '[server] ERROR: Audio capture error\n[server] ERROR: MediaCodec error',
      'opus',
    ),
    false,
  )
  const error = new ScrcpyAudioEncoderError('opus', opusLog, new Error('server exited'))
  assert.equal(error.code, 'scrcpy_audio_encoder')
  assert.equal(error.logs, opusLog)
  assert.equal(
    serverFileMissing('java.lang.ClassNotFoundException: com.genymobile.scrcpy.Server'),
    true,
  )
  assert.equal(serverFileMissing('Audio capture: No such file or directory'), false)
  assert.match(
    serverCommand({ mode: 'mirror', audio: true }, '00000001', 'aac'),
    /audio_codec=aac\b/,
  )
  assert.doesNotMatch(
    serverCommand({ mode: 'mirror', audio: false }, '00000001', 'aac'),
    /audio_codec=/,
  )
})

test('confirmed Opus initialization failure switches once to browser-supported AAC', async (t) => {
  const { attempts, events, errors, configs } = setup(t)
  const first = await waitForAttempt(attempts, 1)
  assert.equal(first.writes[0][0], 16, 'launch the virtual display app before its first frame')
  first.video.send(video)
  await nextTurn()
  assert.deepEqual(events, [['control']], 'do not publish a first frame from a failed attempt')
  first.audio.send(fatal.subarray(0, 2))
  first.audio.send(fatal.subarray(2))
  queueMicrotask(() => {
    first.log = opusLog
  })
  const second = await waitForAttempt(attempts, 2)
  assert.equal(second.codec, 'aac')
  assert.deepEqual(configs, [AudioPlayer.decoderConfig('aac')])
  second.audio.send(Uint8Array.of(0, ...encode('aac')))
  second.video.send(video)
  await nextTurn()
  assert.deepEqual(events, [['control'], ['control'], ['fallback', 'aac'], ['frame']])
  assert.deepEqual(errors, [])
})

for (const supported of [false, true]) {
  test(
    'confirmed encoder failures downgrade to silence (AAC supported: ' + supported + ')',
    async (t) => {
      const { attempts, events, errors, getOwner } = setup(t, supported)
      const first = await waitForAttempt(attempts, 1)
      first.audio.send(fatal)
      first.log = opusLog
      if (supported) {
        const second = await waitForAttempt(attempts, 2)
        second.audio.send(fatal)
        second.log = aacLog
      }
      const last = await waitForAttempt(attempts, supported ? 3 : 2)
      assert.equal(last.codec, undefined)
      assert.equal(getOwner(), undefined)
      last.video.send(video)
      await nextTurn()
      assert.deepEqual(events, [
        ...attempts.map(() => ['control']),
        ['fallback', undefined],
        ['frame'],
      ])
      assert.deepEqual(errors, [])
    },
  )
}

test('generic fatal audio config is surfaced without retry or coded audio error', async (t) => {
  const { attempts, events, errors } = setup(t)
  const first = await waitForAttempt(attempts, 1)
  first.audio.send(fatal)
  first.log = '[server] ERROR: Audio capture error'
  for (let i = 0; i < 4; i++) await nextTurn()
  assert.equal(attempts.length, 1)
  assert.deepEqual(events, [['control']])
  assert.equal(errors.length, 1)
  assert.equal(errors[0].code, undefined)
  assert.match(errors[0].message, /Audio capture error/)
})

test('optional audio EOF without evidence cannot block otherwise healthy video', async (t) => {
  const { attempts, events, errors, getOwner } = setup(t)
  const first = await waitForAttempt(attempts, 1)
  first.audio.close()
  first.video.send(video)
  for (let i = 0; i < 4; i++) await nextTurn()
  assert.equal(attempts.length, 1)
  assert.equal(getOwner(), undefined)
  assert.deepEqual(events, [['control'], ['frame']])
  assert.deepEqual(errors, [])
})

test('an unrelated failure during no-audio fallback retains earlier log but not its code', async (t) => {
  const { attempts, events, errors } = setup(t, false)
  const first = await waitForAttempt(attempts, 1)
  first.audio.send(fatal)
  first.log = opusLog
  const second = await waitForAttempt(attempts, 2)
  second.log = '[server] ERROR: Could not create default video encoder for h264'
  second.exit(1)
  for (let i = 0; i < 4; i++) await nextTurn()
  assert.equal(attempts.length, 2)
  assert.deepEqual(events, [['control'], ['control']])
  assert.equal(errors[0].code, undefined)
  assert.match(errors[0].message, /video encoder.*h264/)
  assert.ok(errors[0].message.includes(opusLog))
})

test('socket startup retains fragmented shell stderr, returns a coded error and cleans up', async () => {
  const stdout = socket(),
    stderr = socket()
  let serial = 0,
    killed = 0,
    closed = 0
  let exit
  const process = {
    stdout: stdout.stream.readable,
    stderr: stderr.stream.readable,
    exited: new Promise((resolve) => {
      exit = resolve
    }),
    kill() {
      killed++
    },
  }
  const adb = {
    serial: 'test',
    disconnected: new Promise(() => {}),
    subprocess: {
      shellProtocol: {
        async spawn(command) {
          assert.match(command, /audio_codec=opus/)
          return process
        },
      },
    },
    async createSocket() {
      if (++serial === 1)
        return {
          close() {
            closed++
          },
        }
      stderr.send(encode('[server] ERROR: Could not create default '))
      stdout.send(encode('[server] INFO: Separate stdout\n'))
      await nextTurn()
      stderr.send(encode('audio encoder for opus\n'))
      stdout.close()
      stderr.close()
      exit(1)
      throw new Error('ADB socket open failed')
    },
  }
  const connection = new WebUsbConnection({}, adb, 'test', 0, 0)
  connection.serverReady = Promise.resolve() // Stub only the binary upload.
  await assert.rejects(connection.startSession({ mode: 'mirror', audio: true }), (error) => {
    assert.equal(error.code, 'scrcpy_audio_encoder')
    assert.equal(error.codec, 'opus')
    assert.match(error.message, /Separate stdout/)
    assert.ok(error.logs.includes(opusLog))
    return true
  })
  assert.equal(killed, 1)
  assert.equal(closed, 1)
})

test('close during pending classification does not retry or publish stale hooks', async (t) => {
  const { attempts, events, errors, session, getOwner } = setup(t)
  const first = await waitForAttempt(attempts, 1)
  first.audio.send(fatal)
  first.log = opusLog
  await session.close()
  assert.equal(attempts.length, 1)
  assert.equal(first.closed, true)
  assert.equal(getOwner(), undefined)
  assert.deepEqual(events, [['control']])
  assert.deepEqual(errors, [])
})

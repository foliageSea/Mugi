import assert from 'node:assert/strict'
import test from 'node:test'
import { WebUsbAgentDaemon } from '../dist/index.js'

const encoder = new TextEncoder()
const decoder = new TextDecoder()

test('WebUsbAgentDaemon multiplexes RPC calls and dispatches pushed events', async () => {
  let stdoutController
  const stdout = new ReadableStream({
    start(controller) {
      stdoutController = controller
    },
  })
  const received = []
  const stdin = new WritableStream({
    write(chunk) {
      const text = decoder.decode(chunk)
      for (const line of text.split('\n')) {
        const trimmed = line.trim()
        if (!trimmed) continue
        const msg = JSON.parse(trimmed)
        received.push(msg)
        if (msg.method === 'clipboard-get') {
          stdoutController.enqueue(
            encoder.encode(
              JSON.stringify({
                type: 'response',
                id: msg.id,
                ok: true,
                data: { text: 'synced-value' },
              }) + '\n',
            ),
          )
        }
        if (msg.method === 'shutdown') {
          stdoutController.close()
        }
      }
    },
  })

  const adb = {
    subprocess: {
      shellProtocol: {
        async spawn() {
          queueMicrotask(() => {
            stdoutController.enqueue(
              encoder.encode('{"type":"ready","version":1,"sdk":35,"capabilities":["events"]}\n'),
            )
          })
          return {
            stdin,
            stdout,
            stderr: new ReadableStream({
              start(c) {
                c.close()
              },
            }),
            exited: Promise.resolve(0),
            kill() {
              try {
                stdoutController.close()
              } catch {
                /* already closed */
              }
            },
          }
        },
      },
    },
  }

  let exited = false
  const daemon = await WebUsbAgentDaemon.start(
    adb,
    '/data/local/tmp/mugi/mugi-agent.dex',
    undefined,
    () => {
      exited = true
    },
  )

  const events = []
  const unsubscribe = daemon.subscribe((evt) => events.push(evt))
  stdoutController.enqueue(
    encoder.encode('{"type":"event","event":"state","ts":100,"data":{"unlocked":true}}\n'),
  )

  const clip = await daemon.call('clipboard-get')
  assert.deepEqual(clip, { text: 'synced-value' })
  assert.equal(events.length, 1)
  assert.equal(events[0].event, 'state')

  unsubscribe()
  await daemon.close()
  assert.equal(daemon.isClosed, true)
  assert.ok(received.some((m) => m.method === 'shutdown'))
  await new Promise((r) => setTimeout(r, 10))
  assert.equal(exited, true)
})

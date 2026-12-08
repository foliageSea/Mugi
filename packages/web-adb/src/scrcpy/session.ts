import type { AdbSocket } from '@yume-chan/adb'
import { AudioPlayer, VideoPlayer } from './player.js'
import { attachInput } from './input.js'
import { Action, ControlEncoder, DeviceMsgParser, StreamParser } from './protocol.js'
import { KEYCODE } from './keymap.js'
import type { ScrcpySessionInfo, SessionOptions } from '../types.js'
import { abortable } from '../helpers.js'
import {
  audioEncoderFailed,
  ScrcpyAudioEncoderError,
  type ScrcpyAudioCodec,
} from './audio-error.js'
import type { WebUsbConnection, WebUsbScrcpyChannels } from '../connection.js'
import type { MaybeConsumable, WritableStreamDefaultWriter } from '@yume-chan/stream-extra'

export interface WebUsbSessionHooks {
  onDeviceName?: (name: string) => void
  onClose?: (reason?: string) => void
  onClipboard?: (text: string) => void
  onFirstFrame?: () => void
  onError?: (error: unknown) => void
  onResize?: (width: number, height: number) => void
  onFrameSize?: (width: number, height: number) => void
  onAudioEnd?: () => void
  onAudioUnavailable?: () => void
  /** Fired once a fallback shows video. No codec means the session has no audio. */
  onAudioFallback?: (codec?: string) => void
  onDisplayPower?: (on: boolean) => void
  onControlReady?: () => void
  // Reserved for transports with resumable sessions; WebUSB never fires it.
  onReconnecting?: (reconnecting: boolean) => void
}

export class WebUsbSession {
  private channels?: WebUsbScrcpyChannels
  private controlWriter?: WritableStreamDefaultWriter<MaybeConsumable<Uint8Array>>
  private detachInput?: () => void
  private onControlWriteError?: (error: unknown) => void
  private player?: VideoPlayer
  private audio: AudioPlayer | null = null
  private connecting?: Promise<void>
  private closed = false
  private frameSize = { width: 0, height: 0 }
  private sendQueue = Promise.resolve()
  private controller = new AbortController()
  private closing?: Promise<void>
  private unregister: () => void
  private wakeTimer?: ReturnType<typeof setTimeout>

  constructor(
    private readonly connection: WebUsbConnection,
    private readonly info: ScrcpySessionInfo,
    private readonly canvas: HTMLCanvasElement,
    private readonly hooks: WebUsbSessionHooks = {},
  ) {
    this.unregister = connection.registerSessionCleanup(() => this.close('USB 连接已关闭'))
  }

  getVideoCounters() {
    return this.player?.getVideoCounters() ?? { frames: 0, bytes: 0 }
  }

  start() {
    if (this.connecting || this.closed) return
    this.connecting = this.connect().catch((error) => this.fail(error))
  }

  private async connect() {
    const opts = { ...this.info.opts }
    const signal = this.controller.signal
    if (opts.audio && !this.connection.claimAudio(this.info.id)) {
      opts.audio = false
      this.hooks.onAudioEnd?.()
      this.hooks.onAudioUnavailable?.()
    }
    const audioFailures: ScrcpyAudioEncoderError[] = []
    let codec: ScrcpyAudioCodec = 'opus'
    for (;;) {
      signal.throwIfAborted()
      let audioReady: boolean
      try {
        audioReady = await this.connectAttempt(opts, codec)
      } catch (error) {
        signal.throwIfAborted()
        if (!opts.audio || !(error instanceof ScrcpyAudioEncoderError)) {
          if (!audioFailures.length) throw error
          throw new Error(
            [
              error instanceof Error ? error.message : String(error),
              ...audioFailures.map((e) => e.message),
            ].join('\n'),
            { cause: error },
          )
        }
        audioFailures.push(error)
        if (codec === 'opus' && (await abortable(AudioPlayer.isSupported('aac'), signal))) {
          codec = 'aac'
        } else {
          opts.audio = false
          this.connection.releaseAudio(this.info.id)
        }
        continue
      }
      signal.throwIfAborted()
      if (audioFailures.length) this.hooks.onAudioFallback?.(audioReady ? codec : undefined)
      if (!signal.aborted) this.hooks.onFirstFrame?.()
      return
    }
  }

  private async connectAttempt(opts: SessionOptions, codec: ScrcpyAudioCodec): Promise<boolean> {
    const signal = this.controller.signal
    const channels = await this.connection.startSession(opts, signal, codec)
    if (this.closed) {
      await channels.close()
      signal.throwIfAborted()
    }
    this.channels = channels
    const active = () => !this.closed && this.channels === channels
    // A successful audio header only goes out after MediaCodec.start().
    let videoReady = false,
      audioHeader = !channels.audio,
      audioReady = false,
      committed = false
    let failure: { error: unknown; remote: boolean } | undefined
    let done!: () => void
    const ready = new Promise<void>((resolve) => {
      done = resolve
    })
    const checkReady = () => {
      if (videoReady && audioHeader) done()
    }
    const fail = (error: unknown, remote = false) => {
      if (!active()) return
      if (committed) {
        const log = remote ? channels.logs() : ''
        this.fail(
          log
            ? new Error(`${error instanceof Error ? error.message : String(error)}\n${log}`, {
                cause: error,
              })
            : error,
        )
      } else {
        failure ??= { error, remote }
        done()
      }
    }
    const onAudioState = (playing: boolean) => {
      if (failure) return
      audioHeader = true
      audioReady = playing
      checkReady()
    }
    const timer = setTimeout(() => {
      if (videoReady && !audioHeader) {
        const log = channels.logs()
        if (audioEncoderFailed(log, codec))
          fail(new ScrcpyAudioEncoderError(codec, log, new Error('等待音频通道初始化超时。')))
        else onAudioState(false)
      } else fail(new Error('等待视频首帧超时。'), true)
    }, 20000)
    try {
      const player = new VideoPlayer(this.canvas, {
        onFirstFrame: () => {
          videoReady = true
          checkReady()
        },
        onResize: (width, height) => {
          this.frameSize = { width, height }
          this.hooks.onResize?.(width, height)
        },
        onFrameSize: this.hooks.onFrameSize,
        onRequestKeyFrame: () => this.send(ControlEncoder.resetVideo()),
        onError: fail,
      })
      this.player = player
      void channels.process.exited.then(
        () => fail(new Error('scrcpy-server 已退出。'), true),
        (error) => fail(error, true),
      )
      this.controlWriter = channels.control.writable.getWriter()
      this.onControlWriteError = (error) => fail(error, true)
      // Virtual displays may need their app to start before they can render.
      if (opts.startApp) this.send(ControlEncoder.startApp(opts.startApp))
      void this.readVideo(channels.video, player, active, fail)
      if (channels.audio)
        void this.readAudio(channels.audio, active, fail, onAudioState, async () => {
          const log = await channels.settledLogs()
          if (!active() || failure) return false
          const error = new Error('音频通道在初始化前已断开。')
          if (audioEncoderFailed(log, codec)) fail(new ScrcpyAudioEncoderError(codec, log, error))
          return !failure
        })
      void this.readControl(channels.control, active, fail)
      this.detachInput = attachInput(
        this.canvas,
        (message: Uint8Array) => active() && this.send(message),
        () => this.frameSize,
      )
      this.hooks.onControlReady?.()
      await abortable(ready, signal)
      if (failure) {
        const { error, remote } = failure
        if (!remote) throw error
        const log =
          !audioHeader && channels.audio
            ? await abortable(channels.settledLogs(), signal)
            : channels.logs()
        signal.throwIfAborted()
        if (!audioHeader && channels.audio && audioEncoderFailed(log, codec))
          throw new ScrcpyAudioEncoderError(codec, log, error)
        throw log
          ? new Error(`${error instanceof Error ? error.message : String(error)}\n${log}`, {
              cause: error,
            })
          : error
      }
      committed = true
      return audioReady
    } catch (error) {
      if (active()) {
        this.channels = undefined
        this.detachInput?.()
        this.detachInput = undefined
        const writer = this.controlWriter
        this.controlWriter = undefined
        this.onControlWriteError = undefined
        this.player?.close()
        this.audio?.close()
        this.audio = null
        this.frameSize = { width: 0, height: 0 }
        await channels.close()
        writer?.releaseLock()
        await this.sendQueue
      }
      throw error
    } finally {
      clearTimeout(timer)
    }
  }

  private async readVideo(
    socket: AdbSocket,
    player: VideoPlayer,
    active: () => boolean,
    fail: (error: unknown, remote?: boolean) => void,
  ) {
    const parser = new StreamParser(true, (event: any) => {
      if (!active()) return
      switch (event.type) {
        case 'device':
          this.hooks.onDeviceName?.(event.name)
          break
        case 'codec':
          player.configure(event.codec)
          break
        case 'session':
          player.handleSession(event.width, event.height)
          break
        case 'packet':
          player.handlePacket(event.pts, event.config, event.key, event.payload)
          break
      }
    })
    try {
      for await (const chunk of socket.readable) {
        if (!active()) break
        try {
          parser.push(chunk)
        } catch (error) {
          fail(error)
          break
        }
      }
      fail(new Error('视频通道已断开'), true)
    } catch (error) {
      fail(error, true)
    }
  }

  private async readAudio(
    socket: AdbSocket,
    active: () => boolean,
    fail: (error: unknown, remote?: boolean) => void,
    onAudioState: (playing: boolean) => void,
    onEarlyEnd: () => Promise<boolean>,
  ) {
    let header = false,
      fatal = false,
      announcedEnd = false
    const announceEnd = () => {
      if (!announcedEnd && active()) this.hooks.onAudioEnd?.()
      announcedEnd = true
    }
    const disablePlayback = () => {
      if (!active()) return
      this.audio?.close()
      this.audio = null
      // Browser decoding failure does not stop Android's audio capture.
      // Keep ownership until the server's audio socket actually ends.
      onAudioState(false)
      announceEnd()
    }
    const parser = new StreamParser(false, (event: any) => {
      if (!active()) return
      if (event.type === 'disabled') {
        fatal = event.fatal
        if (fatal) fail(new Error('scrcpy-server 音频通道初始化失败。'), true)
        else {
          header = true
          onAudioState(false)
        }
      } else if (event.type === 'codec') {
        header = true
        try {
          this.audio = new AudioPlayer({ onError: disablePlayback })
          this.audio.configure(event.codec)
          onAudioState(true)
        } catch (error) {
          console.warn('audio unavailable:', error)
          disablePlayback()
        }
      } else if (event.type === 'packet' && this.audio) {
        try {
          this.audio.handlePacket(event.pts, event.config, event.payload)
        } catch (error) {
          console.warn('audio unavailable:', error)
          disablePlayback()
        }
      }
    })
    try {
      for await (const chunk of socket.readable) {
        if (!active()) break
        parser.push(chunk)
      }
    } catch {
      // Optional audio can end without closing the video after initialization.
    } finally {
      if (active() && !fatal) {
        if ((header || (await onEarlyEnd())) && active()) {
          this.audio?.close()
          this.audio = null
          this.connection.releaseAudio(this.info.id)
          onAudioState(false)
          announceEnd()
        }
      }
    }
  }

  private async readControl(
    socket: AdbSocket,
    active: () => boolean,
    fail: (error: unknown, remote?: boolean) => void,
  ) {
    const parser = new DeviceMsgParser((message: any) => {
      if (active() && message.type === 'clipboard') this.hooks.onClipboard?.(message.text)
    })
    try {
      for await (const chunk of socket.readable) {
        if (!active()) break
        try {
          parser.push(chunk)
        } catch (error) {
          fail(error)
          break
        }
      }
      fail(new Error('控制通道已断开'), true)
    } catch (error) {
      fail(error, true)
    }
  }

  send(message: Uint8Array) {
    if (!this.controlWriter || this.closed) return false
    const writer = this.controlWriter
    this.sendQueue = this.sendQueue
      .then(async () => {
        if (!this.closed && writer === this.controlWriter) await writer.write(message)
      })
      .catch((error) => {
        if (writer === this.controlWriter) this.onControlWriteError?.(error)
      })
    return true
  }

  setDisplayPower(on: boolean) {
    clearTimeout(this.wakeTimer)
    if (on) {
      if (!this.send(ControlEncoder.setDisplayPower(true))) return false
      this.wakeTimer = setTimeout(() => {
        if (!this.closed) this.send(ControlEncoder.backOrScreenOn(0))
      }, 250)
    } else if (!this.send(ControlEncoder.setDisplayPower(false))) {
      return false
    }
    this.connection.setPowerOwner(this.info.id, !on)
    this.hooks.onDisplayPower?.(on)
    return true
  }

  wakeScreen() {
    clearTimeout(this.wakeTimer)
    if (!this.send(ControlEncoder.setDisplayPower(true))) return false
    this.connection.setPowerOwner(this.info.id, false)
    this.hooks.onDisplayPower?.(true)
    this.wakeTimer = setTimeout(() => {
      if (this.closed) return
      this.send(ControlEncoder.keycode(Action.down, KEYCODE.WAKEUP, 0, 0))
      this.send(ControlEncoder.keycode(Action.up, KEYCODE.WAKEUP, 0, 0))
    }, 250)
    return true
  }

  async lockScreen() {
    if (this.closed) return false
    if (this.connection.releasePowerOwner(this.info.id)) {
      if (!this.wakeScreen()) return false
      await new Promise((resolve) => setTimeout(resolve, 350))
    }
    clearTimeout(this.wakeTimer)
    if (this.closed) return false
    const down = this.send(ControlEncoder.keycode(Action.down, KEYCODE.SLEEP, 0, 0))
    const up = this.send(ControlEncoder.keycode(Action.up, KEYCODE.SLEEP, 0, 0))
    if (down && up) this.hooks.onDisplayPower?.(false)
    return down && up
  }

  // detach mirrors Session.detach for the shared window contract. WebUSB
  // channels cannot outlive the page, so detaching is a full close.
  detach(): Promise<void> {
    return this.close('page detached')
  }

  close(reason = 'window closed'): Promise<void> {
    if (this.closing) return this.closing
    this.closed = true
    this.controller.abort()
    clearTimeout(this.wakeTimer)
    this.detachInput?.()
    this.player?.close()
    this.audio?.close()
    this.audio = null
    const restorePower = this.connection.releasePowerOwner(this.info.id)
    this.unregister()
    this.closing = (async () => {
      let timer: ReturnType<typeof setTimeout> | undefined
      try {
        await Promise.race([
          (async () => {
            await this.sendQueue
            if (restorePower && this.controlWriter) {
              await this.controlWriter.write(ControlEncoder.setDisplayPower(true))
              await new Promise((resolve) => setTimeout(resolve, 300))
              await this.controlWriter.write(ControlEncoder.backOrScreenOn(0))
            }
          })(),
          new Promise<void>((resolve) => {
            timer = setTimeout(resolve, 1000)
          }),
        ])
      } catch {
        /* USB may already be unplugged. */
      } finally {
        clearTimeout(timer)
        try {
          await this.channels?.close()
        } finally {
          await this.connecting
          this.connection.releaseAudio(this.info.id)
          this.controlWriter?.releaseLock()
        }
      }
    })().catch(() => {})
    this.hooks.onClose?.(reason)
    return this.closing
  }

  private fail(error: unknown) {
    if (this.closed) return
    this.hooks.onError?.(error)
    this.close(String(error))
  }
}

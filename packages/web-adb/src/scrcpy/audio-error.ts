export type ScrcpyAudioCodec = 'opus' | 'aac'

export class ScrcpyAudioEncoderError extends Error {
  readonly code = 'scrcpy_audio_encoder'

  constructor(
    readonly codec: ScrcpyAudioCodec,
    readonly logs: string,
    cause: unknown,
  ) {
    super(`scrcpy-server 无法初始化 ${codec.toUpperCase()} 音频编码器。${logs}`, { cause })
    this.name = 'ScrcpyAudioEncoderError'
  }
}

export function audioEncoderFailed(logs: string, codec: ScrcpyAudioCodec) {
  // scrcpy 4.1's explicit diagnostic for createEncoderByType().
  const creation = /^\[server\] ERROR: Could not create default audio encoder for (\w+)\s*$/gm
  if (Array.from(logs.matchAll(creation)).some((m) => m[1] === codec)) return true

  // Uncaught initialization errors (e.g. MediaCodec.CodecException from
  // configure/start) also write a stack. Require the MediaCodec initialization
  // frames to lead directly into AudioEncoder, not SurfaceEncoder or capture.
  return /(?:^|\n)[ \t]*at android\.media\.MediaCodec\.(?:native_setup|<init>|createEncoderByType|native_configure|configure|native_start|start|native_setCallback|setCallback)\([^\n]+\)\r?\n(?:[ \t]*at android\.media\.MediaCodec\.[^\n]+\r?\n)*[ \t]*at com\.genymobile\.scrcpy\.audio\.AudioEncoder\.(?:createMediaCodec|encode)\(/.test(
    logs,
  )
}

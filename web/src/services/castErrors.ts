import { shallowRef } from 'vue'
import { toast } from 'vue-sonner'
import { errorText } from './api'

const AUDIO_ENCODER_ERROR = 'scrcpy_audio_encoder'
const titles = {
  create: '无法创建投屏窗口',
  audio: '切换音频失败',
  playback: '投屏失败',
} as const

export function isCastAudioEncoderError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    error.code === AUDIO_ENCODER_ERROR
  )
}

interface CastErrorDetails {
  title: string
  summary: string
  diagnostics: string
  retryWithoutAudio?: () => void
}

export const castErrorDetails = shallowRef<CastErrorDetails>()

export function notifyCastError(
  operation: keyof typeof titles,
  error: unknown,
  retryWithoutAudio?: () => void,
) {
  const fields = typeof error === 'object' && error !== null ? error : undefined
  const audioEncoder = isCastAudioEncoderError(error)
  const diagnostics =
    fields && 'details' in fields && typeof fields.details === 'string'
      ? fields.details
      : errorText(error)
  const report: CastErrorDetails = {
    title: titles[operation],
    summary: audioEncoder ? '设备无法启动音频编码。' : '请检查设备连接后重试。',
    diagnostics: diagnostics || '未返回错误详情。',
    retryWithoutAudio: audioEncoder ? retryWithoutAudio : undefined,
  }
  toast.error(report.title, {
    description: report.summary,
    duration: 10_000,
    action: {
      label: '详情',
      onClick: () => {
        castErrorDetails.value = report
      },
    },
  })
}

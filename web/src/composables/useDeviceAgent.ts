import { onBeforeUnmount, ref, shallowRef, watch, type Ref } from 'vue'
import {
  connectAgentEvents,
  getDeviceClipboard,
  setDeviceClipboard,
  type AgentControlState,
  type AgentEventFrame,
  type AgentEventListener,
} from '@/services/agent'

export interface ClipboardHistoryEntry {
  text: string
  ts: number
  source: 'device' | 'pc'
}

export function useDeviceAgent(serial: Ref<string>, connected: Ref<boolean>) {
  const agentState = shallowRef<AgentControlState | null>(null)
  const eventsConnected = ref(false)
  const clipboardText = ref('')
  const clipboardHistory = ref<ClipboardHistoryEntry[]>([])
  const listeners = new Set<AgentEventListener>()

  let stopEvents: (() => void) | undefined

  function pushClipboardHistory(text: string, source: 'device' | 'pc') {
    const trimmed = text.trim()
    if (!trimmed) return
    clipboardText.value = text
    const next = [
      { text, ts: Date.now(), source },
      ...clipboardHistory.value.filter((item) => item.text !== text),
    ].slice(0, 20)
    clipboardHistory.value = next
  }

  function handleEvent(frame: AgentEventFrame) {
    if (frame.event === 'state' && frame.data && typeof frame.data === 'object') {
      const candidate = frame.data as Partial<AgentControlState>
      if (typeof candidate.sdk === 'number' && candidate.volumes) {
        agentState.value = candidate as AgentControlState
      }
    } else if (frame.event === 'clipboard' && frame.data && typeof frame.data === 'object') {
      const text = (frame.data as { text?: unknown }).text
      if (typeof text === 'string') {
        pushClipboardHistory(text, 'device')
      }
    }
    for (const listener of listeners) {
      try {
        listener(frame)
      } catch {
        /* isolate subscriber errors */
      }
    }
  }

  function onAgentEvent(listener: AgentEventListener) {
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
    }
  }

  async function refreshClipboard() {
    if (!serial.value || !connected.value) return ''
    const text = await getDeviceClipboard(serial.value)
    clipboardText.value = text
    if (text) pushClipboardHistory(text, 'device')
    return text
  }

  async function pushClipboard(text: string) {
    if (!serial.value || !connected.value) return
    await setDeviceClipboard(serial.value, text)
    pushClipboardHistory(text, 'pc')
  }

  watch(
    [serial, connected],
    ([target, isConnected]) => {
      stopEvents?.()
      stopEvents = undefined
      eventsConnected.value = false
      agentState.value = null
      clipboardText.value = ''
      clipboardHistory.value = []
      if (!target || !isConnected) return
      stopEvents = connectAgentEvents(target, handleEvent, (ready) => {
        eventsConnected.value = ready
      })
    },
    { immediate: true },
  )

  onBeforeUnmount(() => {
    stopEvents?.()
    stopEvents = undefined
    listeners.clear()
  })

  return {
    agentState,
    eventsConnected,
    clipboardText,
    clipboardHistory,
    onAgentEvent,
    refreshClipboard,
    pushClipboard,
  }
}

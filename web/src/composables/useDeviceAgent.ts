import { onBeforeUnmount, ref, shallowRef, watch, type Ref } from 'vue'
import {
  connectAgentEvents,
  getDeviceClipboard,
  setDeviceClipboard,
  type AgentControlState,
  type AgentEventFrame,
  type AgentEventListener,
  type AgentNotificationEvent,
} from '@/services/agent'

export interface ClipboardHistoryEntry {
  text: string
  ts: number
  source: 'device' | 'pc'
}

const NOTIFICATIONS_MUTE_KEY = 'mugi.notifications-muted'

function readMuted() {
  try {
    return localStorage.getItem(NOTIFICATIONS_MUTE_KEY) === 'on'
  } catch {
    return false
  }
}

export function useDeviceAgent(serial: Ref<string>, connected: Ref<boolean>) {
  const agentState = shallowRef<AgentControlState | null>(null)
  const eventsConnected = ref(false)
  const clipboardText = ref('')
  const clipboardHistory = ref<ClipboardHistoryEntry[]>([])
  const notifications = ref<AgentNotificationEvent[]>([])
  const unreadNotifications = ref(0)
  const notificationsMuted = ref(readMuted())
  const listeners = new Set<AgentEventListener>()

  watch(notificationsMuted, (value) => {
    try {
      localStorage.setItem(NOTIFICATIONS_MUTE_KEY, value ? 'on' : 'off')
    } catch {
      /* optional preference */
    }
  })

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

  function pushNotification(item: AgentNotificationEvent) {
    notifications.value = [item, ...notifications.value].slice(0, 50)
    unreadNotifications.value++
  }

  function markNotificationsRead() {
    unreadNotifications.value = 0
  }

  function clearNotifications() {
    notifications.value = []
    unreadNotifications.value = 0
  }

  function dismissNotification(id: string) {
    notifications.value = notifications.value.filter((n) => n.id !== id)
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
    } else if (frame.event === 'notification' && frame.data && typeof frame.data === 'object') {
      const raw = frame.data as Partial<AgentNotificationEvent>
      if (typeof raw.title === 'string' || typeof raw.text === 'string') {
        pushNotification({
          id: raw.id || `n-${Date.now()}`,
          packageName: raw.packageName || '',
          appName: raw.appName || raw.packageName || '系统通知',
          title: raw.title || raw.appName || '新通知',
          text: raw.text || '',
          isToast: !!raw.isToast,
          ts: typeof raw.ts === 'number' ? raw.ts : Date.now(),
        })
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
      notifications.value = []
      unreadNotifications.value = 0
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
    notifications,
    unreadNotifications,
    notificationsMuted,
    markNotificationsRead,
    clearNotifications,
    dismissNotification,
    onAgentEvent,
    refreshClipboard,
    pushClipboard,
  }
}

import { test, expect, type Page } from '@playwright/test'

const pngPixel = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+Xl1sAAAAASUVORK5CYII=',
  'base64',
)

async function setupAgentMocks(page: Page) {
  let clipboard = '手机初始剪贴板'
  const controlActions: { action: string; value?: string }[] = []
  let mediaVolume = 8
  const makeControlState = () => ({
    sdk: 35,
    unlocked: true,
    interactive: true,
    airplane: false,
    ringerMode: 'normal',
    nightMode: 'no',
    battery: { percent: 88, charging: false, status: '放电中', power: '未接电源' },
    wifi: { enabled: true, connected: true, ssid: 'Office-5G', rssi: -52 },
    bluetooth: {
      enabled: true,
      connectedDevices: [{ name: 'Pixel Buds', address: 'AA:BB', battery: 90 }],
    },
    brightness: { level: 150, auto: false, display: { level: 0.5, min: 0, max: 1 } },
    volumes: {
      music: { level: mediaVolume, min: 0, max: 15 },
      ring: { level: 5, min: 0, max: 7 },
      notification: { level: 4, min: 0, max: 7 },
      alarm: { level: 6, min: 0, max: 7 },
    },
  })
  await page.route('**/api/**', async (route) => {
    const req = route.request()
    const path = new URL(req.url()).pathname
    if (path.endsWith('/capabilities')) {
      await route.fulfill({ json: { network: 'local', adbAllowed: true, webusbAllowed: true } })
    } else if (path === '/api/devices') {
      await route.fulfill({
        json: { devices: [{ serial: 'phone', model: 'Agent Phone', state: 'device' }] },
      })
    } else if (path.endsWith('/agent/control-state')) {
      await route.fulfill({ json: makeControlState() })
    } else if (path.endsWith('/agent/control')) {
      const body = req.postDataJSON() as { action: string; value?: string }
      controlActions.push(body)
      if (body.action === 'volume-up') mediaVolume = Math.min(15, mediaVolume + 1)
      await route.fulfill({ json: { ok: true, state: makeControlState() } })
    } else if (path.endsWith('/agent/volume')) {
      const body = req.postDataJSON() as { stream?: string; value?: number }
      if (body.stream === 'music' && typeof body.value === 'number') mediaVolume = body.value
      await route.fulfill({ json: { level: mediaVolume, min: 0, max: 15 } })
    } else if (path.endsWith('/agent/clipboard')) {
      if (req.method() === 'PUT') {
        const body = req.postDataJSON() as { text?: string }
        clipboard = body.text ?? ''
        await route.fulfill({ json: { ok: true } })
      } else {
        await route.fulfill({ json: { text: clipboard } })
      }
    } else if (path.endsWith('/agent/ui-hierarchy')) {
      await route.fulfill({
        json: {
          width: 1080,
          height: 2400,
          packageName: 'com.android.settings',
          nodeCount: 2,
          truncated: false,
          root: {
            index: 0,
            id: '',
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
            children: [
              {
                index: 0,
                id: 'com.android.settings:id/search_bar',
                className: 'android.widget.TextView',
                packageName: 'com.android.settings',
                text: '搜索设置',
                contentDesc: '搜索',
                bounds: [60, 120, 1020, 240],
                clickable: true,
                enabled: true,
                checked: false,
                focused: false,
                scrollable: false,
                visible: true,
                children: [],
              },
            ],
          },
        },
      })
    } else if (path.endsWith('/agent/processes')) {
      await route.fulfill({
        json: {
          totalMemoryKb: 8388608,
          availableMemoryKb: 4194304,
          lowMemory: false,
          processes: [
            {
              pid: 2048,
              uid: 10120,
              processName: 'com.example.demo',
              packageName: 'com.example.demo',
              appName: '演示应用',
              importance: 'foreground',
              pssKb: 102400,
              rssKb: 131072,
              threads: 24,
            },
          ],
        },
      })
    } else if (path.endsWith('/screenshot')) {
      await route.fulfill({ contentType: 'image/png', body: pngPixel })
    } else {
      await route.fulfill({ json: { apps: [], output: '' } })
    }
  })

  await page.routeWebSocket('**/ws/devices/*/agent/events', (ws) => {
    ws.send(JSON.stringify({ type: 'ready' }))
    setTimeout(() => {
      ws.send(
        JSON.stringify({
          type: 'event',
          event: 'notification',
          ts: Date.now(),
          data: {
            id: 'n-1',
            packageName: 'com.example.chat',
            appName: '即时消息',
            title: '新消息提醒',
            text: '你好，这是一条测试通知',
            isToast: false,
            ts: Date.now(),
          },
        }),
      )
    }, 100)
  })

  await page.goto('/')
  await expect(page.getByRole('button', { name: '布局检查器', exact: true })).toBeEnabled()
  return { getClipboard: () => clipboard, controlActions }
}

test('clipboard sync, notification mirroring, layout inspector and process profiler work end to end', async ({
  page,
}) => {
  const state = await setupAgentMocks(page)

  // DEX-first control center fast path
  await page.getByRole('button', { name: '控制中心', exact: true }).click()
  const controlDialog = page.getByRole('dialog', { name: '控制中心', exact: true })
  await expect(controlDialog).toBeVisible()
  await expect(controlDialog.getByText('8 / 15')).toBeVisible()
  await controlDialog.getByRole('button', { name: '调高音量', exact: true }).click()
  await expect(controlDialog.getByText('9 / 15')).toBeVisible()
  await expect.poll(() => state.controlActions.some((a) => a.action === 'volume-up')).toBe(true)
  await page.keyboard.press('Escape')

  // Notification mirroring arrives via WS
  await page.getByRole('button', { name: /设备通知/ }).click()
  const notifDialog = page.getByRole('dialog', { name: '设备通知镜像' })
  await expect(notifDialog).toBeVisible()
  await expect(notifDialog.getByText('新消息提醒')).toBeVisible()
  await expect(notifDialog.getByText('你好，这是一条测试通知')).toBeVisible()
  await page.keyboard.press('Escape')

  // Clipboard sync popover
  await page.getByRole('button', { name: '剪贴板同步', exact: true }).click()
  const textarea = page.locator('textarea')
  await expect(textarea).toHaveValue('手机初始剪贴板')
  await textarea.fill('发送到手机的文字')
  await page.getByRole('button', { name: '发送到手机' }).click()
  await expect.poll(() => state.getClipboard()).toBe('发送到手机的文字')
  await page.keyboard.press('Escape')

  // Layout Inspector window
  await page.getByRole('button', { name: '布局检查器', exact: true }).click()
  const inspector = page.getByTestId('layout-inspector-panel')
  await expect(inspector).toBeVisible()
  await expect(inspector.getByText('#search_bar')).toBeVisible()
  await inspector.getByText('#search_bar').click()
  await expect(inspector.getByText('com.android.settings:id/search_bar')).toBeVisible()

  // Process Profiler window
  await page.getByRole('button', { name: '进程分析', exact: true }).click()
  const profiler = page.getByTestId('process-profiler-panel')
  await expect(profiler).toBeVisible()
  await expect(profiler.getByText('演示应用')).toBeVisible()
  await expect(profiler.getByText('2048')).toBeVisible()
})

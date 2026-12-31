import { test, expect, type Page } from '@playwright/test'

const pngPixel = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+Xl1sAAAAASUVORK5CYII=',
  'base64',
)

async function setupAgentMocks(page: Page) {
  let clipboard = '手机初始剪贴板'
  await page.route('**/api/**', async (route) => {
    const req = route.request()
    const path = new URL(req.url()).pathname
    if (path.endsWith('/capabilities')) {
      await route.fulfill({ json: { network: 'local', adbAllowed: true, webusbAllowed: true } })
    } else if (path === '/api/devices') {
      await route.fulfill({
        json: { devices: [{ serial: 'phone', model: 'Agent Phone', state: 'device' }] },
      })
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
  return { getClipboard: () => clipboard }
}

test('clipboard sync, notification mirroring, layout inspector and process profiler work end to end', async ({
  page,
}) => {
  const state = await setupAgentMocks(page)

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

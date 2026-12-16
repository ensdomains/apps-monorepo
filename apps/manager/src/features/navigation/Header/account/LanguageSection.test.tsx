import { i18n } from '@lingui/core'
import { createServerEntry } from '@tanstack/react-start/server'
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { getLocale, setLocale } from '@/lib/locale'
import { render } from '@/utils/test-utils'
import { LanguageSection } from './LanguageSection'

afterEach(async () => {
  cleanup()
  await setLocale(null)
  i18n.loadAndActivate({ locale: 'en', messages: {} })
})

it('loads Simplified Chinese and remembers the selection', async () => {
  const onAction = vi.fn()
  render(<LanguageSection onAction={onAction} />)

  const selector = screen.getByRole('combobox', { name: 'Language' })
  const chinese = screen.getByRole('option', { name: '简体中文' })
  fireEvent.change(selector, {
    target: { value: chinese.getAttribute('value') },
  })

  expect(await screen.findByRole('combobox', { name: '语言' })).toHaveValue(
    'zh',
  )
  await waitFor(() => expect(onAction).toHaveBeenCalledOnce())
  expect(document.cookie.split('; ')).toContain('locale=zh')

  const server = createServerEntry({ fetch: () => new Response(getLocale()) })
  const request = new Request('https://manager.test/')
  request.headers.set('cookie', document.cookie)
  const response = await server.fetch(request)
  expect(await response.text()).toBe('zh')
})

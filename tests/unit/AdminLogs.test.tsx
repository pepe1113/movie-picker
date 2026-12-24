import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen } from '@testing-library/react'
import { I18nextProvider } from 'react-i18next'
import { createMemoryRouter, RouterProvider } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import i18n from '@/i18n/config'
import * as AdminLayout from '@/pages/admin/AdminLayout'
import * as RecommendationLogs from '@/pages/admin/RecommendationLogs'
import {
  AdminRequiredError,
  listRecommendationLogs,
} from '@/services/supabase/recommendationLogs'
import { useAuthStore } from '@/stores/authStore'

vi.mock('@/services/supabase/recommendationLogs', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  listRecommendationLogs: vi.fn(),
}))

function authenticate() {
  useAuthStore.setState({
    user: {
      uid: 'user-id',
      email: 'user@example.com',
      displayName: 'User',
      photoURL: null,
    },
    isAuthenticated: true,
  })
}

async function renderAdmin() {
  await i18n.changeLanguage('zh-TW')
  const router = createMemoryRouter(
    [
      {
        path: '/admin',
        Component: AdminLayout.Component,
        children: [{ index: true, Component: RecommendationLogs.Component }],
      },
    ],
    { initialEntries: ['/admin'] },
  )
  render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={new QueryClient()}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </I18nextProvider>,
  )
}

describe('Admin recommendation logs', () => {
  beforeEach(() => {
    vi.mocked(listRecommendationLogs).mockReset()
    useAuthStore.setState({
      user: null,
      isAuthenticated: false,
      isLoading: false,
    })
  })

  it('shows sign-in when signed out', async () => {
    await renderAdmin()
    expect(screen.getByText('請先登入管理員帳號')).toBeInTheDocument()
    expect(listRecommendationLogs).not.toHaveBeenCalled()
  })

  it('tells non-admins they lack permission', async () => {
    authenticate()
    vi.mocked(listRecommendationLogs).mockRejectedValue(
      new AdminRequiredError(),
    )
    await renderAdmin()
    expect(await screen.findByText('你沒有管理員權限。')).toBeInTheDocument()
  })

  it('shows a log with its text, answers, picks and error', async () => {
    authenticate()
    const media = { id: 1, title: 'Logged Pick', year: '2026', votes: 100 }
    vi.mocked(listRecommendationLogs).mockResolvedValue([
      {
        id: 'log-1',
        created_at: '2026-12-24T09:00:00Z',
        media_type: 'movie',
        request_text: '想看輕鬆的',
        answers: { mood: 'relaxed', providers: [8] },
        query_plan: null,
        candidates: [media],
        recommendations: [media],
        used_fallback: false,
        error: 'rerank timeout',
        duration_ms: 1200,
      },
    ])
    await renderAdmin()
    expect(await screen.findByText('想看輕鬆的')).toBeInTheDocument()
    expect(screen.getByText('輕鬆好笑')).toBeInTheDocument()
    expect(screen.getByText('Netflix')).toBeInTheDocument()
    expect(screen.getAllByText('Logged Pick')[0]).toBeInTheDocument()
    expect(screen.getByText('rerank timeout')).toBeInTheDocument()
  })
})

import { useTranslation } from 'react-i18next'
import { NavLink, Outlet } from 'react-router-dom'
import { Button } from '@/components/ui/button'
import { useAuthStore } from '@/stores/authStore'

export function Component() {
  const { t } = useTranslation()
  const { isAuthenticated, isLoading, signIn } = useAuthStore()

  return (
    <div className="container mx-auto space-y-6 px-4 py-10 md:px-12 lg:px-16">
      <h1 className="text-3xl font-bold md:text-4xl">{t('admin.title')}</h1>
      <nav
        aria-label={t('admin.title')}
        className="border-border flex gap-4 border-b"
      >
        <NavLink
          to="/admin"
          end
          className={({ isActive }) =>
            isActive
              ? 'border-accent border-b-2 pb-2 font-semibold'
              : 'text-muted-foreground pb-2'
          }
        >
          {t('admin.nav.logs')}
        </NavLink>
      </nav>

      {isLoading ? (
        <p className="text-muted-foreground py-20 text-center">
          {t('admin.loading')}
        </p>
      ) : isAuthenticated ? (
        <Outlet />
      ) : (
        <div className="border-border bg-card text-card-foreground flex flex-col gap-3 rounded-lg border p-4 shadow-sm sm:flex-row sm:items-center sm:justify-between">
          <p className="font-semibold">{t('admin.signIn.title')}</p>
          <Button variant="outline" size="sm" onClick={() => signIn()}>
            {t('admin.signIn.action')}
          </Button>
        </div>
      )}
    </div>
  )
}

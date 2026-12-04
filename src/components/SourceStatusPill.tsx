import { useStore } from '../state/store'
import type { SourceStatus } from '../state/store'

export function SourceStatusPill({ status }: { status: SourceStatus | undefined }) {
  const { t } = useStore()
  if (!status || status === 'idle') return null
  const label = status === 'ok' ? t('settings.connected') : status === 'fail' ? t('settings.failed') : '…'
  return <span className={`statuspill statuspill--${status}`}>{label}</span>
}

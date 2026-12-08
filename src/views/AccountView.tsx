import { useMemo, useRef, useState } from 'react'
import { useStore } from '../state/store'
import { AccountError, avatarFromFile, handleFor, useAccount, verifyPassword } from '../lib/account'
import { IconSpark, IconTransfer, IconUser } from '../components/Icons'
import type { TranslationKey } from '../i18n'

type Tab = 'profile' | 'security' | 'privacy' | 'data'
const TABS: Tab[] = ['profile', 'security', 'privacy', 'data']

function initials(nickname: string): string {
  const words = nickname.trim().split(/\s+/).filter(Boolean)
  return ((words[0]?.[0] ?? 'L') + (words[1]?.[0] ?? '')).toUpperCase()
}

function errorText(t: (key: TranslationKey) => string, error: unknown): string {
  if (error instanceof AccountError) {
    const key = error.code as TranslationKey
    const text = t(key)
    if (text !== key) return text
  }
  return t('account.error')
}

function AccountAvatar({ avatar, nickname, size = 44 }: { avatar: string | null; nickname: string; size?: number }) {
  return (
    <span className={`account-avatar${avatar ? ' has-image' : ''}`} style={{ width: size, height: size }} aria-hidden="true">
      {avatar ? <img src={avatar} alt="" /> : <b>{initials(nickname)}</b>}
    </span>
  )
}

function AuthPanel() {
  const { t, setView } = useStore()
  const { hasAccount, register, signIn, resetAccount } = useAccount()
  const [mode, setMode] = useState<'login' | 'register'>(hasAccount ? 'login' : 'register')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [nickname, setNickname] = useState('')
  const [terms, setTerms] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [forgot, setForgot] = useState(false)
  const [resetEmail, setResetEmail] = useState('')
  const [resetBusy, setResetBusy] = useState(false)

  const submit = async (event: React.FormEvent) => {
    event.preventDefault()
    setError('')
    if (mode === 'register' && !terms) { setError(t('account.err.terms')); return }
    if (mode === 'register' && password !== confirm) { setError(t('account.err.passwordMatch')); return }
    setBusy(true)
    try {
      if (mode === 'login') await signIn(email, password)
      else await register(email, password, nickname)
      setPassword('')
      setConfirm('')
    } catch (caught) {
      setError(errorText(t, caught))
    } finally {
      setBusy(false)
    }
  }

  const doReset = async () => {
    if (!window.confirm(t('account.resetConfirm'))) return
    setResetBusy(true)
    setError('')
    try {
      resetAccount(resetEmail)
      setForgot(false)
      setMode('register')
      setNickname('')
    } catch (caught) {
      setError(errorText(t, caught))
    } finally {
      setResetBusy(false)
    }
  }

  return (
    <div className="view account-view">
      <button className="account-back" onClick={() => setView('discover')}>← {t('account.back')}</button>
      <div className="account-auth">
        <section className="account-auth__story">
          <span className="account-eyebrow"><IconSpark size={14} /> {t('account.eyebrow')}</span>
          <h1>{t('account.authTitle')}</h1>
          <p>{t('account.authLead')}</p>
          <ul className="account-points">
            <li><span>01</span>{t('account.pointProfile')}</li>
            <li><span>02</span>{t('account.pointSecurity')}</li>
            <li><span>03</span>{t('account.pointTransfer')}</li>
          </ul>
          <div className="account-leafmark" aria-hidden="true">
            <svg viewBox="0 0 32 32" width="120" height="120"><path d="M16 27c0-9 5-14 12-15-1 8-5 13-12 15Z" fill="currentColor" opacity=".9" /><path d="M16 27c0-7-4-11-10-12 1 6 4 10 10 12Z" fill="currentColor" opacity=".5" /></svg>
          </div>
        </section>
        <section className="account-auth__card">
          <div className="account-auth__tabs" role="tablist" aria-label={t('account.title')}>
            {!hasAccount && (
              <>
                <button role="tab" aria-selected={mode === 'register'} className={mode === 'register' ? 'is-active' : ''} onClick={() => { setMode('register'); setError('') }}>{t('account.signUp')}</button>
                <button role="tab" aria-selected={mode === 'login'} className={mode === 'login' ? 'is-active' : ''} onClick={() => { setMode('login'); setError('') }}>{t('account.signIn')}</button>
              </>
            )}
            {hasAccount && <span className="account-auth__returning">{t('account.returning')}</span>}
          </div>
          <div className="account-auth__heading">
            <span className="account-auth__icon"><IconUser size={21} /></span>
            <div>
              <h2>{mode === 'register' ? t('account.createTitle') : t('account.welcomeBack')}</h2>
              <p>{mode === 'register' ? t('account.createHint') : t('account.loginHint')}</p>
            </div>
          </div>
          <form className="account-form" onSubmit={submit}>
            {mode === 'register' && (
              <label className="field">
                <span>{t('account.nickname')}</span>
                <input value={nickname} onChange={(event) => setNickname(event.target.value)} autoComplete="nickname" placeholder={t('account.nicknamePlaceholder')} maxLength={28} required />
                <em>{t('account.nicknameHint')}</em>
              </label>
            )}
            <label className="field">
              <span>{t('account.email')}</span>
              <input type="email" value={email} onChange={(event) => setEmail(event.target.value)} autoComplete="email" placeholder="you@example.com" required />
            </label>
            <label className="field">
              <span>{t('account.password')}</span>
              <input type="password" value={password} onChange={(event) => setPassword(event.target.value)} autoComplete={mode === 'register' ? 'new-password' : 'current-password'} placeholder="••••••••" required />
              {mode === 'register' && <em>{t('account.passwordHint')}</em>}
            </label>
            {mode === 'register' && (
              <label className="field">
                <span>{t('account.passwordRepeat')}</span>
                <input type="password" value={confirm} onChange={(event) => setConfirm(event.target.value)} autoComplete="new-password" placeholder="••••••••" required />
              </label>
            )}
            {mode === 'register' && (
              <label className="account-check">
                <input type="checkbox" checked={terms} onChange={(event) => setTerms(event.target.checked)} />
                <span>{t('account.terms')}</span>
              </label>
            )}
            {error && <p className="account-error" role="alert">{error}</p>}
            <button className="btn btn--primary account-submit" type="submit" disabled={busy}>
              {busy ? t('account.working') : mode === 'register' ? t('account.create') : t('account.signIn')}
            </button>
          </form>
          {hasAccount && mode === 'login' && (
            <div className="account-recovery">
              {!forgot ? (
                <button className="textbtn" onClick={() => setForgot(true)}>{t('account.forgot')}</button>
              ) : (
                <div className="account-recovery__box">
                  <p>{t('account.resetHint')}</p>
                  <input type="email" value={resetEmail} onChange={(event) => setResetEmail(event.target.value)} placeholder={t('account.email')} />
                  <button className="textbtn textbtn--danger" onClick={() => void doReset()} disabled={resetBusy}>{resetBusy ? t('account.working') : t('account.reset')}</button>
                </div>
              )}
            </div>
          )}
          <p className="account-local-note">{t('account.localNote')}</p>
        </section>
      </div>
    </div>
  )
}

function pluralKey(locale: string, count: number, one: TranslationKey, few: TranslationKey, many: TranslationKey): TranslationKey {
  if (locale !== 'ru') return count === 1 ? one : many
  const last = count % 10
  const lastTwo = count % 100
  if (last === 1 && lastTwo !== 11) return one
  if (last >= 2 && last <= 4 && (lastTwo < 12 || lastTwo > 14)) return few
  return many
}

function AccountDashboard() {
  const { t, locale, liked, plays, playlists, setView } = useStore()
  const { account, signOut, setNickname, setAvatar, setPrivacy, changePassword, changeEmail, exportAccount, importAccount, deleteAccount } = useAccount()
  const [tab, setTab] = useState<Tab>('profile')
  const [nickname, setNicknameDraft] = useState(account?.nickname ?? '')
  const [nicknameBusy, setNicknameBusy] = useState(false)
  const [email, setEmailDraft] = useState(account?.email ?? '')
  const [emailPassword, setEmailPassword] = useState('')
  const [emailBusy, setEmailBusy] = useState(false)
  const [currentPassword, setCurrentPassword] = useState('')
  const [nextPassword, setNextPassword] = useState('')
  const [repeatPassword, setRepeatPassword] = useState('')
  const [passwordBusy, setPasswordBusy] = useState(false)
  const [deletePassword, setDeletePassword] = useState('')
  const [deleteBusy, setDeleteBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [avatarBusy, setAvatarBusy] = useState(false)
  const avatarInput = useRef<HTMLInputElement | null>(null)
  const importInput = useRef<HTMLInputElement | null>(null)

  const playsTotal = useMemo(() => Object.values(plays).reduce((sum, value) => sum + value, 0), [plays])
  if (!account) return null

  const flash = (message: string) => {
    setNotice(message)
    setError('')
    window.setTimeout(() => setNotice(''), 3200)
  }

  const saveNickname = async (event: React.FormEvent) => {
    event.preventDefault()
    setNicknameBusy(true)
    setError('')
    try {
      setNickname(nickname)
      flash(t('account.nicknameChanged'))
    } catch (caught) {
      setError(errorText(t, caught))
    } finally {
      setNicknameBusy(false)
    }
  }

  const pickAvatar = async (file: File | undefined) => {
    if (!file) return
    setAvatarBusy(true)
    setError('')
    try {
      const data = await avatarFromFile(file)
      setAvatar(data)
      flash(t('account.avatarChanged'))
    } catch (caught) {
      setError(errorText(t, caught))
    } finally {
      setAvatarBusy(false)
      if (avatarInput.current) avatarInput.current.value = ''
    }
  }

  const saveEmail = async (event: React.FormEvent) => {
    event.preventDefault()
    setEmailBusy(true)
    setError('')
    try {
      await changeEmail(emailPassword, email)
      setEmailPassword('')
      flash(t('account.emailChanged'))
    } catch (caught) {
      setError(errorText(t, caught))
    } finally {
      setEmailBusy(false)
    }
  }

  const savePassword = async (event: React.FormEvent) => {
    event.preventDefault()
    setError('')
    if (nextPassword !== repeatPassword) { setError(t('account.err.passwordMatch')); return }
    setPasswordBusy(true)
    try {
      await changePassword(currentPassword, nextPassword)
      setCurrentPassword('')
      setNextPassword('')
      setRepeatPassword('')
      flash(t('account.passwordChanged'))
    } catch (caught) {
      setError(errorText(t, caught))
    } finally {
      setPasswordBusy(false)
    }
  }

  const downloadAccount = () => {
    const blob = new Blob([exportAccount()], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = `leafy-account-${account.email.replace(/[^a-z0-9]+/gi, '-')}.json`
    link.click()
    window.setTimeout(() => URL.revokeObjectURL(url), 2000)
    flash(t('account.exported'))
  }

  const loadAccount = async (file: File | undefined) => {
    if (!file) return
    if (!window.confirm(t('account.importReplace'))) return
    setError('')
    try {
      await importAccount(await file.text())
      flash(t('account.imported'))
    } catch (caught) {
      setError(errorText(t, caught))
    } finally {
      if (importInput.current) importInput.current.value = ''
    }
  }

  const removeAccount = async () => {
    setError('')
    if (!deletePassword) { setError(t('account.err.badPassword')); return }
    if (!(await verifyPassword(account, deletePassword))) { setError(t('account.err.badPassword')); return }
    if (!window.confirm(t('account.deleteConfirm'))) return
    setDeleteBusy(true)
    try {
      deleteAccount()
    } catch (caught) {
      setError(errorText(t, caught))
      setDeleteBusy(false)
    }
  }

  const memberDate = new Date(account.createdAt).toLocaleDateString(locale === 'ru' ? 'ru-RU' : 'en-US', { month: 'long', year: 'numeric' })
  const daysWith = Math.max(1, Math.ceil((Date.now() - account.createdAt) / 86_400_000))
  const dayLast = daysWith % 10
  const dayLastTwo = daysWith % 100
  const dayKey: TranslationKey = locale === 'ru'
    ? dayLast === 1 && dayLastTwo !== 11 ? 'account.dayOne'
      : dayLast >= 2 && dayLast <= 4 && (dayLastTwo < 12 || dayLastTwo > 14) ? 'account.dayFew'
        : 'account.dayMany'
    : daysWith === 1 ? 'account.dayOne' : 'account.dayMany'

  return (
    <div className="view account-view">
      <div className="account-hero">
        <div className="account-hero__identity">
          <div className="account-hero__avatar">
            <AccountAvatar avatar={account.avatar} nickname={account.nickname} size={92} />
            <button className="account-hero__camera" onClick={() => avatarInput.current?.click()} disabled={avatarBusy} aria-label={t('account.editAvatar')}>
              {avatarBusy ? '…' : '+'}
            </button>
          </div>
          <div className="account-hero__copy">
            <span className="account-eyebrow"><IconSpark size={13} /> {t('account.localBadge')}</span>
            <h1>{account.nickname}</h1>
            <p>{handleFor(account.nickname)} <span>·</span> {account.privacy.hideEmail ? '••••••' : account.email}</p>
            <small>{t('account.memberSince')} {memberDate}</small>
          </div>
        </div>
        <div className="account-hero__actions">
          <button className="btn btn--primary" onClick={() => setView('transfer')}><IconTransfer size={16} /> {t('account.transferOpen')}</button>
          <button className="btn account-btn-quiet" onClick={signOut}>{t('account.signOut')}</button>
        </div>
      </div>

      <div className="account-stats">
        <div><strong>{liked.length}</strong><span>{t(pluralKey(locale, liked.length, 'account.statsLikesOne', 'account.statsLikesFew', 'account.statsLikesMany'))}</span></div>
        <div><strong>{account.privacy.hideActivity ? '—' : playsTotal.toLocaleString(locale === 'ru' ? 'ru-RU' : 'en-US')}</strong><span>{t(pluralKey(locale, playsTotal, 'account.statsPlaysOne', 'account.statsPlaysFew', 'account.statsPlaysMany'))}</span></div>
        <div><strong>{playlists.length}</strong><span>{t(pluralKey(locale, playlists.length, 'account.statsPlaylistsOne', 'account.statsPlaylistsFew', 'account.statsPlaylistsMany'))}</span></div>
        <div><strong>{daysWith}</strong><span>{t(dayKey)}</span></div>
      </div>

      {(notice || error) && <p className={`account-flash${error ? ' is-error' : ''}`} role="status">{error || notice}</p>}

      <div className="account-tabs" role="tablist" aria-label={t('account.title')}>
        {TABS.map((item) => (
          <button key={item} role="tab" aria-selected={tab === item} className={tab === item ? 'is-active' : ''} onClick={() => { setTab(item); setError(''); setNotice('') }}>
            {t(('account.tab.' + item) as TranslationKey)}
          </button>
        ))}
      </div>

      {tab === 'profile' && (
        <div className="account-grid">
          <section className="account-panel">
            <header><h2>{t('account.profileTitle')}</h2><p>{t('account.profileHint')}</p></header>
            <form className="account-form" onSubmit={saveNickname}>
              <label className="field"><span>{t('account.nickname')}</span><input value={nickname} onChange={(event) => setNicknameDraft(event.target.value)} maxLength={28} /><em>{t('account.nicknameHint')}</em></label>
              <button className="btn btn--primary" type="submit" disabled={nicknameBusy}>{nicknameBusy ? t('account.working') : t('account.save')}</button>
            </form>
            <div className="account-avatar-row">
              <div><b>{t('account.avatarTitle')}</b><p>{t('account.avatarHint')}</p></div>
              <div className="account-avatar-row__actions">
                <button className="btn account-btn-quiet" onClick={() => avatarInput.current?.click()} disabled={avatarBusy}>{t('account.editAvatar')}</button>
                {account.avatar && <button className="textbtn textbtn--danger" onClick={() => setAvatar(null)}>{t('account.removeAvatar')}</button>}
              </div>
            </div>
            <input ref={avatarInput} hidden type="file" accept="image/png,image/jpeg,image/webp" onChange={(event) => void pickAvatar(event.target.files?.[0])} />
          </section>
          <aside className="account-panel account-panel--soft">
            <header><h2>{t('account.identityTitle')}</h2><p>{t('account.identityHint')}</p></header>
            <dl className="account-identity">
              <div><dt>{t('account.email')}</dt><dd>{account.privacy.hideEmail ? '••••••' : account.email}</dd></div>
              <div><dt>{t('account.handle')}</dt><dd>{handleFor(account.nickname)}</dd></div>
              <div><dt>{t('account.memberSince')}</dt><dd>{memberDate}</dd></div>
            </dl>
          </aside>
        </div>
      )}

      {tab === 'security' && (
        <div className="account-grid">
          <section className="account-panel">
            <header><h2>{t('account.emailTitle')}</h2><p>{t('account.emailHint')}</p></header>
            <form className="account-form" onSubmit={saveEmail}>
              <label className="field"><span>{t('account.newEmail')}</span><input type="email" value={email} onChange={(event) => setEmailDraft(event.target.value)} required /></label>
              <label className="field"><span>{t('account.currentPassword')}</span><input type="password" value={emailPassword} onChange={(event) => setEmailPassword(event.target.value)} autoComplete="current-password" required /></label>
              <button className="btn btn--primary" type="submit" disabled={emailBusy}>{emailBusy ? t('account.working') : t('account.changeEmail')}</button>
            </form>
            <hr className="account-rule" />
            <header><h2>{t('account.passwordTitle')}</h2><p>{t('account.passwordChangeHint')}</p></header>
            <form className="account-form" onSubmit={savePassword}>
              <label className="field"><span>{t('account.currentPassword')}</span><input type="password" value={currentPassword} onChange={(event) => setCurrentPassword(event.target.value)} autoComplete="current-password" required /></label>
              <label className="field"><span>{t('account.newPassword')}</span><input type="password" value={nextPassword} onChange={(event) => setNextPassword(event.target.value)} autoComplete="new-password" required /><em>{t('account.passwordHint')}</em></label>
              <label className="field"><span>{t('account.passwordRepeat')}</span><input type="password" value={repeatPassword} onChange={(event) => setRepeatPassword(event.target.value)} autoComplete="new-password" required /></label>
              <button className="btn btn--primary" type="submit" disabled={passwordBusy}>{passwordBusy ? t('account.working') : t('account.changePassword')}</button>
            </form>
          </section>
          <aside className="account-panel account-panel--soft">
            <header><h2>{t('account.sessionTitle')}</h2><p>{t('account.sessionHint')}</p></header>
            <div className="account-session"><span className="account-session__pulse" /><div><b>{t('account.sessionLocal')}</b><p>{t('account.sessionLocalHint')}</p></div></div>
            <button className="btn account-btn-quiet" onClick={signOut}>{t('account.signOut')}</button>
          </aside>
        </div>
      )}

      {tab === 'privacy' && (
        <div className="account-grid">
          <section className="account-panel">
            <header><h2>{t('account.privacyTitle')}</h2><p>{t('account.privacyHint')}</p></header>
            <label className="account-toggle">
              <span><b>{t('account.hideEmail')}</b><em>{t('account.hideEmailHint')}</em></span>
              <input type="checkbox" checked={account.privacy.hideEmail} onChange={(event) => setPrivacy('hideEmail', event.target.checked)} />
              <i aria-hidden="true" />
            </label>
            <label className="account-toggle">
              <span><b>{t('account.hideActivity')}</b><em>{t('account.hideActivityHint')}</em></span>
              <input type="checkbox" checked={account.privacy.hideActivity} onChange={(event) => setPrivacy('hideActivity', event.target.checked)} />
              <i aria-hidden="true" />
            </label>
          </section>
          <aside className="account-panel account-panel--soft">
            <header><h2>{t('account.privacyNoteTitle')}</h2><p>{t('account.privacyNote')}</p></header>
            <p className="account-fineprint">{t('account.privacyFine')}</p>
          </aside>
        </div>
      )}

      {tab === 'data' && (
        <div className="account-grid">
          <section className="account-panel">
            <header><h2>{t('account.dataTitle')}</h2><p>{t('account.dataHint')}</p></header>
            <div className="account-data-row"><div><b>{t('account.export')}</b><p>{t('account.exportHint')}</p></div><button className="btn account-btn-quiet" onClick={downloadAccount}>{t('account.export')}</button></div>
            <div className="account-data-row"><div><b>{t('account.import')}</b><p>{t('account.importHint')}</p></div><button className="btn account-btn-quiet" onClick={() => importInput.current?.click()}>{t('account.import')}</button></div>
            <input ref={importInput} hidden type="file" accept="application/json,.json" onChange={(event) => void loadAccount(event.target.files?.[0])} />
            <div className="account-danger">
              <b>{t('account.deleteTitle')}</b>
              <p>{t('account.deleteHint')}</p>
              <input type="password" value={deletePassword} onChange={(event) => setDeletePassword(event.target.value)} placeholder={t('account.currentPassword')} autoComplete="current-password" />
              <button className="btn btn--danger" onClick={() => void removeAccount()} disabled={deleteBusy}>{deleteBusy ? t('account.working') : t('account.delete')}</button>
            </div>
          </section>
          <aside className="account-panel account-panel--soft">
            <header><h2>{t('account.transferTitle')}</h2><p>{t('account.transferHint')}</p></header>
            <button className="btn btn--primary" onClick={() => setView('transfer')}><IconTransfer size={16} /> {t('account.transferOpen')}</button>
          </aside>
        </div>
      )}
    </div>
  )
}

export function AccountView() {
  const { account, signedIn } = useAccount()
  return signedIn && account ? <AccountDashboard /> : <AuthPanel />
}

import { useSyncExternalStore } from 'react'

export type AccountPrivacy = {
  /** Hide the address from the profile header. */
  hideEmail: boolean
  /** Hide the listening figures in the public-looking profile summary. */
  hideActivity: boolean
}

export type AccountCredential = {
  algorithm: 'PBKDF2-SHA256'
  iterations: number
  salt: string
  hash: string
}

export type StoredAccount = {
  schema: 1
  id: string
  email: string
  nickname: string
  avatar: string | null
  createdAt: number
  updatedAt: number
  privacy: AccountPrivacy
  credential: AccountCredential
}

export type AccountExport = {
  format: 'leafy-account' | 'leefy-account'
  version: 1
  exportedAt: number
  account: StoredAccount
}

export type AccountSnapshot = {
  account: StoredAccount | null
  signedIn: boolean
  hasAccount: boolean
}

const KEY = 'leafy.account.v1'
const SESSION_KEY = 'leafy.account.session.v1'
const PBKDF2_ITERATIONS = 210_000
const MAX_AVATAR_EDGE = 384
const MAX_AVATAR_BYTES = 2 * 1024 * 1024

export class AccountError extends Error {
  code: string
  constructor(code: string, message = code) {
    super(message)
    this.name = 'AccountError'
    this.code = code
  }
}

const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/
const nicknamePattern = /^[\p{L}\p{N} ._'-]+$/u

export function normalizeEmail(value: string): string {
  return value.trim().toLowerCase()
}

export function validateEmail(value: string): boolean {
  const email = normalizeEmail(value)
  return email.length <= 254 && emailPattern.test(email)
}

export function normalizeNickname(value: string): string {
  return value.normalize('NFKC').replace(/\s+/g, ' ').trim()
}

export function validateNickname(value: string): string | null {
  const nickname = normalizeNickname(value)
  if (nickname.length < 2 || nickname.length > 28) return 'account.err.nicknameLength'
  if (!nicknamePattern.test(nickname)) return 'account.err.nicknameChars'
  return null
}

export function handleFor(nickname: string): string {
  const clean = normalizeNickname(nickname)
    .toLowerCase()
    .replace(/['’]/g, '')
    .replace(/\s+/g, '_')
    .replace(/[^\p{L}\p{N}._-]/gu, '')
  return '@' + (clean || 'listener')
}

export function passwordIssue(value: string): string | null {
  if (value.length < 8) return 'account.err.passwordShort'
  if (value.length > 200) return 'account.err.passwordLong'
  if (!/[\p{L}\p{N}]/u.test(value)) return 'account.err.passwordWeak'
  return null
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = ''
  const chunk = 0x8000
  for (let offset = 0; offset < bytes.length; offset += chunk) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunk))
  }
  return btoa(binary)
}

function base64ToBytes(value: string): Uint8Array {
  const binary = atob(value)
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index)
  return bytes
}

async function derive(password: string, salt: Uint8Array, iterations: number): Promise<string> {
  if (!crypto?.subtle) throw new AccountError('account.err.crypto')
  const material = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits'])
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: salt as BufferSource, iterations }, material, 256)
  return bytesToBase64(new Uint8Array(bits))
}

async function makeCredential(password: string): Promise<AccountCredential> {
  const salt = crypto.getRandomValues(new Uint8Array(16))
  return {
    algorithm: 'PBKDF2-SHA256',
    iterations: PBKDF2_ITERATIONS,
    salt: bytesToBase64(salt),
    hash: await derive(password, salt, PBKDF2_ITERATIONS),
  }
}

function sameHash(left: string, right: string): boolean {
  if (left.length !== right.length) return false
  let diff = 0
  for (let index = 0; index < left.length; index += 1) diff |= left.charCodeAt(index) ^ right.charCodeAt(index)
  return diff === 0
}

export async function verifyPassword(account: StoredAccount, password: string): Promise<boolean> {
  try {
    const { iterations, salt, hash } = account.credential
    const candidate = await derive(password, base64ToBytes(salt), iterations)
    return sameHash(candidate, hash)
  } catch {
    return false
  }
}

export async function createAccount(email: string, password: string, nickname: string): Promise<StoredAccount> {
  if (!validateEmail(email)) throw new AccountError('account.err.email')
  const nickIssue = validateNickname(nickname)
  if (nickIssue) throw new AccountError(nickIssue)
  const passwordProblem = passwordIssue(password)
  if (passwordProblem) throw new AccountError(passwordProblem)
  const now = Date.now()
  return {
    schema: 1,
    id: crypto.randomUUID(),
    email: normalizeEmail(email),
    nickname: normalizeNickname(nickname),
    avatar: null,
    createdAt: now,
    updatedAt: now,
    privacy: { hideEmail: false, hideActivity: false },
    credential: await makeCredential(password),
  }
}

export function isStoredAccount(value: unknown): value is StoredAccount {
  if (!value || typeof value !== 'object') return false
  const item = value as Partial<StoredAccount>
  return item.schema === 1
    && typeof item.id === 'string'
    && validateEmail(String(item.email ?? ''))
    && typeof item.nickname === 'string'
    && Boolean(item.credential)
    && item.credential?.algorithm === 'PBKDF2-SHA256'
    && typeof item.credential?.hash === 'string'
    && typeof item.credential?.salt === 'string'
    && Number(item.credential?.iterations) >= 100_000
}

function readAccount(): StoredAccount | null {
  try {
    const raw = localStorage.getItem(KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as unknown
    return isStoredAccount(parsed) ? parsed : null
  } catch {
    return null
  }
}

function writeAccount(account: StoredAccount | null): void {
  try {
    if (account) localStorage.setItem(KEY, JSON.stringify(account))
    else localStorage.removeItem(KEY)
  } catch {
    throw new AccountError('account.err.storage')
  }
}

function readSession(): boolean {
  try { return localStorage.getItem(SESSION_KEY) !== 'out' } catch { return false }
}

function writeSession(signedIn: boolean): void {
  try { localStorage.setItem(SESSION_KEY, signedIn ? 'in' : 'out') } catch {}
}

let snapshot: AccountSnapshot = (() => {
  const account = readAccount()
  return { account, hasAccount: Boolean(account), signedIn: Boolean(account) && readSession() }
})()
const listeners = new Set<() => void>()

function refresh(): void {
  const account = readAccount()
  snapshot = { account, hasAccount: Boolean(account), signedIn: Boolean(account) && readSession() }
  for (const listener of listeners) listener()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

if (typeof window !== 'undefined') {
  window.addEventListener('storage', (event) => {
    if (event.key === KEY || event.key === SESSION_KEY) refresh()
  })
}

function requireSignedIn(): StoredAccount {
  if (!snapshot.account || !snapshot.signedIn) throw new AccountError('account.err.signedOut')
  return snapshot.account
}

async function register(email: string, password: string, nickname: string): Promise<StoredAccount> {
  if (readAccount()) throw new AccountError('account.err.exists')
  const account = await createAccount(email, password, nickname)
  writeAccount(account)
  writeSession(true)
  refresh()
  return account
}

async function signIn(email: string, password: string): Promise<StoredAccount> {
  const account = readAccount()
  if (!account) throw new AccountError('account.err.noAccount')
  if (normalizeEmail(email) !== account.email) throw new AccountError('account.err.badLogin')
  if (!(await verifyPassword(account, password))) throw new AccountError('account.err.badLogin')
  writeSession(true)
  refresh()
  return account
}

function signOut(): void {
  writeSession(false)
  refresh()
}

function update(mutator: (current: StoredAccount) => StoredAccount): StoredAccount {
  const current = requireSignedIn()
  const next = { ...mutator(current), updatedAt: Date.now() }
  writeAccount(next)
  refresh()
  return next
}

function setNickname(nickname: string): StoredAccount {
  const issue = validateNickname(nickname)
  if (issue) throw new AccountError(issue)
  return update((current) => ({ ...current, nickname: normalizeNickname(nickname) }))
}

function setAvatar(avatar: string | null): StoredAccount {
  if (avatar && (!avatar.startsWith('data:image/') || avatar.length > 1_500_000)) throw new AccountError('account.err.avatar')
  return update((current) => ({ ...current, avatar }))
}

function setPrivacy(key: keyof AccountPrivacy, value: boolean): StoredAccount {
  return update((current) => ({ ...current, privacy: { ...current.privacy, [key]: Boolean(value) } }))
}

async function changePassword(currentPassword: string, nextPassword: string): Promise<StoredAccount> {
  const current = requireSignedIn()
  if (!(await verifyPassword(current, currentPassword))) throw new AccountError('account.err.badPassword')
  const issue = passwordIssue(nextPassword)
  if (issue) throw new AccountError(issue)
  const credential = await makeCredential(nextPassword)
  return update((account) => ({ ...account, credential }))
}

async function changeEmail(password: string, nextEmail: string): Promise<StoredAccount> {
  const current = requireSignedIn()
  if (!(await verifyPassword(current, password))) throw new AccountError('account.err.badPassword')
  if (!validateEmail(nextEmail)) throw new AccountError('account.err.email')
  return update((account) => ({ ...account, email: normalizeEmail(nextEmail) }))
}

function exportAccount(): string {
  const account = requireSignedIn()
  const payload: AccountExport = { format: 'leafy-account', version: 1, exportedAt: Date.now(), account }
  return JSON.stringify(payload, null, 2)
}

function parseAccountFile(text: string): StoredAccount {
  let parsed: unknown
  try { parsed = JSON.parse(text) } catch { throw new AccountError('account.err.file') }
  const payload = parsed as Partial<AccountExport>
  if (payload.format !== 'leafy-account' && payload.format !== 'leefy-account' || payload.version !== 1 || !isStoredAccount(payload.account)) {
    throw new AccountError('account.err.file')
  }
  return payload.account
}

function importAccount(text: string): StoredAccount {
  const account = parseAccountFile(text)
  writeAccount(account)
  writeSession(true)
  refresh()
  return account
}

function deleteAccount(): void {
  requireSignedIn()
  writeAccount(null)
  writeSession(false)
  refresh()
}

/** A local profile has no mail server behind it, so recovery is an explicit, typed reset. */
function resetAccount(email: string): void {
  const account = readAccount()
  if (!account || normalizeEmail(email) !== account.email) throw new AccountError('account.err.badLogin')
  writeAccount(null)
  writeSession(false)
  refresh()
}

export async function avatarFromFile(file: File): Promise<string> {
  if (!file.type.startsWith('image/')) throw new AccountError('account.err.avatarType')
  if (file.size > MAX_AVATAR_BYTES) throw new AccountError('account.err.avatarSize')
  const bitmap = await createImageBitmap(file)
  const side = Math.min(bitmap.width, bitmap.height)
  const sourceX = Math.round((bitmap.width - side) / 2)
  const sourceY = Math.round((bitmap.height - side) / 2)
  const edge = Math.min(MAX_AVATAR_EDGE, side)
  const canvas = document.createElement('canvas')
  canvas.width = edge
  canvas.height = edge
  const context = canvas.getContext('2d')
  if (!context) throw new AccountError('account.err.avatar')
  context.imageSmoothingQuality = 'high'
  context.drawImage(bitmap, sourceX, sourceY, side, side, 0, 0, edge, edge)
  bitmap.close()
  return canvas.toDataURL('image/jpeg', 0.86)
}

export function useAccount() {
  const state = useSyncExternalStore(subscribe, () => snapshot, () => snapshot)
  return {
    ...state,
    register,
    signIn,
    signOut,
    setNickname,
    setAvatar,
    setPrivacy,
    changePassword,
    changeEmail,
    exportAccount,
    importAccount,
    deleteAccount,
    resetAccount,
    reload: refresh,
  }
}

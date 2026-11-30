'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import { RefreshCw, Trash2, Upload, CheckSquare, AlertCircle, ChevronDown } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Checkbox } from '@/components/ui/checkbox'
import { CategoryCombobox } from '@/components/category-combobox'
import { cn } from '@/lib/utils'
import { buildMonarchTransactionsUrl, toTransactionYmd } from '@/lib/monarch-url'
import { partitionMonarchCategoriesForPicker } from '@/lib/monarch-categories'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'

type Tx = {
  id: string
  occurred_at: string
  email_received_at?: string | null
  amount: number
  direction?: 'debit' | 'credit'
  merchant_raw: string
  category: string | null
  status: 'pending' | 'needs_review' | 'published' | 'failed'
  bank_ref_id: string
  raw_payload?: {
    publish_error?: string
  }
}

type TxStatusFilter = 'all' | Tx['status']

type MonarchCategoryOption = {
  id: string
  name: string
}

type StatusMessage = {
  text: string
  monarchHref?: string
  variant?: 'info' | 'error'
}

function txDateYmd(tx: Tx) {
  return toTransactionYmd(tx.email_received_at ?? tx.occurred_at)
}

const STATUS_CONFIG: Record<
  Tx['status'],
  { label: string; className: string }
> = {
  pending: {
    label: 'Pending',
    className: 'bg-warning/20 text-yellow-800 border-warning/30',
  },
  needs_review: {
    label: 'Review',
    className: 'bg-primary/10 text-primary border-primary/20',
  },
  published: {
    label: 'Published',
    className: 'bg-positive/10 text-green-800 border-positive/20',
  },
  failed: {
    label: 'Failed',
    className: 'bg-destructive/10 text-destructive border-destructive/20',
  },
}

type CategoryPickerGroups = {
  pinned: MonarchCategoryOption[]
  rest: MonarchCategoryOption[]
}

type TransactionCategoryFieldProps = {
  txId: string
  value: string
  onCategoryChange: (txId: string, next: string) => void
  categoryGroups: CategoryPickerGroups
  hasCategories: boolean
  disabled: boolean
}

function TransactionCategoryField({
  value,
  onCategoryChange,
  txId,
  categoryGroups,
  hasCategories,
  disabled,
}: TransactionCategoryFieldProps) {
  if (hasCategories) {
    const { pinned, rest } = categoryGroups
    return (
      <CategoryCombobox
        value={value}
        onChange={(next) => onCategoryChange(txId, next)}
        pinned={pinned}
        rest={rest}
        disabled={disabled}
      />
    )
  }
  return (
    <input
      className="h-7 w-full rounded-lg border border-border bg-background text-[12px] text-foreground px-2 focus:outline-none focus:ring-2 focus:ring-ring"
      placeholder="Category"
      value={value}
      onChange={(e) => onCategoryChange(txId, e.target.value)}
      disabled={disabled}
    />
  )
}

export default function TransactionsPage() {
  const [txs, setTxs] = useState<Tx[]>([])
  const [categories, setCategories] = useState<MonarchCategoryOption[]>([])
  const [categoryDrafts, setCategoryDrafts] = useState<Record<string, string>>({})
  const [usdPerInr, setUsdPerInr] = useState<number | null>(null)
  const [rateDate, setRateDate] = useState<string | null>(null)
  const [isLoading, setIsLoading] = useState(false)
  const [isFetching, setIsFetching] = useState(false)
  const [statusFilter, setStatusFilter] = useState<TxStatusFilter>('needs_review')
  const [selectedIds, setSelectedIds] = useState<Record<string, boolean>>({})
  const [deletingId, setDeletingId] = useState<string | null>(null)
  const [publishingAll, setPublishingAll] = useState(false)
  const [savingCategoryId, setSavingCategoryId] = useState<string | null>(null)
  const [statusMessage, setStatusMessage] = useState<StatusMessage | null>(null)
  const [defaultAccountId, setDefaultAccountId] = useState<string | null>(null)
  const [pinnedCategoryNames, setPinnedCategoryNames] = useState<string[]>([])
  const [monarchWarning, setMonarchWarning] = useState<string | null>(null)
  const [publishDropdownOpen, setPublishDropdownOpen] = useState(false)
  const publishSplitRef = useRef<HTMLDivElement>(null)

  async function load() {
    setIsLoading(true)
    const res = await fetch('/api/transactions')
    const json = await res.json()
    const rows = json.data ?? []
    const fxRate = typeof json?.fx?.usdPerInr === 'number' ? json.fx.usdPerInr : null
    setUsdPerInr(fxRate)
    setRateDate(typeof json?.fx?.rateDate === 'string' ? json.fx.rateDate : null)
    setTxs(rows)
    setCategoryDrafts((prev) => {
      const next = { ...prev }
      for (const tx of rows as Tx[]) {
        // Prefer a non-empty local draft; otherwise pick up categories set server-side
        // (e.g. filled in from a sibling transaction of the same merchant).
        next[tx.id] = prev[tx.id] || tx.category || ''
      }
      return next
    })
    setSelectedIds((prev) => {
      const next = { ...prev }
      for (const tx of rows as Tx[]) {
        if (next[tx.id] == null) next[tx.id] = false
      }
      return next
    })
    setIsLoading(false)
    return rows.length as number
  }

  async function loadCategories() {
    try {
      const res = await fetch('/api/connect/monarch/categories')
      const json = await res.json().catch(() => null)
      if (!res.ok) {
        setCategories([])
        setMonarchWarning(json?.error ?? `Could not load Monarch categories (HTTP ${res.status}).`)
        return
      }
      setCategories((json?.categories ?? []) as MonarchCategoryOption[])
      setMonarchWarning(null)
    } catch (error) {
      setCategories([])
      setMonarchWarning(
        `Could not load Monarch categories (${error instanceof Error ? error.message : 'network error'}).`
      )
    }
  }

  async function loadMonarchConnection() {
    const res = await fetch('/api/connect/monarch')
    const json = await res.json()
    if (!res.ok) return
    const accountId = typeof json?.defaultAccountId === 'string' ? json.defaultAccountId : null
    setDefaultAccountId(accountId || null)
  }

  async function loadPinnedCategories() {
    const res = await fetch('/api/settings/preferences')
    const json = await res.json()
    if (!res.ok) return
    const names = json?.pinnedCategoryNames
    if (Array.isArray(names)) setPinnedCategoryNames(names.filter((n: unknown) => typeof n === 'string'))
  }

  async function fetchNow() {
    setIsFetching(true)
    try {
      await fetchFromGmail()
    } finally {
      setIsFetching(false)
    }
  }

  async function fetchFromGmail() {
    setStatusMessage({ text: 'Fetching latest Gmail transactions…' })
    const res = await fetch('/api/gmail/fetch-now', { method: 'POST' })
    if (!res.ok) {
      setStatusMessage({
        text: 'Fetch failed. Check server logs and try again.',
        variant: 'error',
      })
      return
    }
    const json = await res.json()
    const summary = json?.summary
    const count = await load()
    if (summary?.gmailError) {
      setStatusMessage({
        text: summary.gmailError.message,
        variant: 'error',
      })
      return
    }
    if (summary) {
      setStatusMessage({
        text: `Fetched: ${summary.fetched} matched · ${summary.parsed} parsed · ${summary.inserted} inserted · ${summary.duplicates} dupes · ${summary.autoCategorized ?? 0} auto-categorized · ${summary.republished ?? 0} retried to Monarch · ${count} total`,
      })
      return
    }
    setStatusMessage({ text: `Fetch complete — ${count} transaction(s) loaded.` })
  }

  async function deleteTransaction(id: string) {
    const shouldDelete = window.confirm(
      'Delete this transaction? You can refetch it from Gmail and apply updated rules.'
    )
    if (!shouldDelete) return
    setDeletingId(id)
    const res = await fetch(`/api/transactions/${id}`, { method: 'DELETE' })
    if (!res.ok) {
      setStatusMessage({ text: 'Failed to delete transaction. Please try again.' })
      setDeletingId(null)
      return
    }
    await load()
    setDeletingId(null)
    setStatusMessage({ text: 'Transaction deleted. You can refetch now to apply new rules.' })
  }

  async function saveSelectedCategories() {
    const ids = filteredTxs.map((tx) => tx.id).filter((id) => selectedIds[id])
    if (ids.length === 0) {
      setStatusMessage({ text: 'Select at least one transaction.' })
      return
    }
    setSavingCategoryId('__bulk__')
    let successCount = 0
    let failCount = 0
    for (const id of ids) {
      const category = categoryDrafts[id]?.trim()
      if (!category) { failCount += 1; continue }
      try {
        const res = await fetch(`/api/transactions/${id}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ category }),
        })
        if (res.ok) successCount += 1
        else failCount += 1
      } catch { failCount += 1 }
    }
    await load()
    setSavingCategoryId(null)
    setStatusMessage({
      text:
        failCount === 0
          ? `Saved category for ${successCount} transaction(s).`
          : `Saved ${successCount}, failed ${failCount}.`,
    })
  }

  async function deleteSelectedTransactions() {
    const ids = filteredTxs.map((tx) => tx.id).filter((id) => selectedIds[id])
    if (ids.length === 0) { setStatusMessage({ text: 'Select at least one transaction.' }); return }
    const shouldDelete = window.confirm(`Delete ${ids.length} transaction(s)?`)
    if (!shouldDelete) return
    setDeletingId('__bulk__')
    let successCount = 0
    let failCount = 0
    for (const id of ids) {
      try {
        const res = await fetch(`/api/transactions/${id}`, { method: 'DELETE' })
        if (res.ok) successCount += 1
        else failCount += 1
      } catch { failCount += 1 }
    }
    await load()
    setDeletingId(null)
    setStatusMessage({
      text:
        failCount === 0
          ? `Deleted ${successCount} transaction(s).`
          : `Deleted ${successCount}, failed ${failCount}.`,
    })
  }

  function monarchHrefForPublishedDates(dates: string[]) {
    if (!defaultAccountId || dates.length === 0) return undefined
    const startDate = dates.reduce((earliest, date) => (date < earliest ? date : earliest))
    const endDate = dates.reduce((latest, date) => (date > latest ? date : latest))
    return buildMonarchTransactionsUrl(defaultAccountId, startDate, endDate)
  }

  async function publishTransactions(eligible: { id: string; category: string }[]) {
    setPublishingAll(true)
    const txById = new Map(txs.map((tx) => [tx.id, tx]))
    let successCount = 0
    let failCount = 0
    const publishedDates: string[] = []
    for (const row of eligible) {
      try {
        const res = await fetch(`/api/transactions/${row.id}/republish`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ category: row.category }),
        })
        if (res.ok) {
          successCount += 1
          const tx = txById.get(row.id)
          const ymd = tx ? txDateYmd(tx) : null
          if (ymd) publishedDates.push(ymd)
        } else {
          failCount += 1
        }
      } catch {
        failCount += 1
      }
    }
    await load()
    setPublishingAll(false)
    const monarchHref = monarchHrefForPublishedDates(publishedDates)
    setStatusMessage({
      text:
        failCount === 0
          ? `Published ${successCount} transaction(s).`
          : `Published ${successCount}, failed ${failCount}.`,
      monarchHref: successCount > 0 ? monarchHref : undefined,
    })
  }

  async function publishSelectedTransactions() {
    const eligible = filteredTxs
      .filter((tx) => selectedIds[tx.id])
      .map((tx) => ({ id: tx.id, category: categoryDrafts[tx.id]?.trim() }))
      .filter((row): row is { id: string; category: string } => Boolean(row.category))
    if (eligible.length === 0) {
      setStatusMessage({ text: 'Select at least one transaction with an assigned category.' })
      return
    }
    await publishTransactions(eligible)
  }

  async function publishAllVisible() {
    const eligible = filteredTxs
      .filter((tx) => tx.status !== 'published')
      .map((tx) => ({ id: tx.id, category: categoryDrafts[tx.id]?.trim() }))
      .filter((row): row is { id: string; category: string } => Boolean(row.category))
    if (eligible.length === 0) {
      setStatusMessage({ text: 'No unpublished transactions with a category in the current view.' })
      return
    }
    await publishTransactions(eligible)
  }

  useEffect(() => {
    if (!publishDropdownOpen) return
    function handleClickOutside(e: MouseEvent) {
      if (publishSplitRef.current && !publishSplitRef.current.contains(e.target as Node)) {
        setPublishDropdownOpen(false)
      }
    }
    document.addEventListener('mousedown', handleClickOutside)
    return () => document.removeEventListener('mousedown', handleClickOutside)
  }, [publishDropdownOpen])

  useEffect(() => {
    const id = window.setTimeout(() => {
      void load()
      void loadCategories()
      void loadMonarchConnection()
      void loadPinnedCategories()
    }, 0)
    return () => window.clearTimeout(id)
  }, [])

  const usdToInr = usdPerInr && usdPerInr > 0 ? 1 / usdPerInr : null
  const filteredTxs = txs.filter((tx) => (statusFilter === 'all' ? true : tx.status === statusFilter))
  const selectedCount = filteredTxs.reduce((count, tx) => count + (selectedIds[tx.id] ? 1 : 0), 0)
  const allSelected = filteredTxs.length > 0 && selectedCount === filteredTxs.length
  const isBusy = isLoading || isFetching || publishingAll || Boolean(deletingId) || Boolean(savingCategoryId)
  const categoryGroups = useMemo(
    () => partitionMonarchCategoriesForPicker(categories, pinnedCategoryNames),
    [categories, pinnedCategoryNames]
  )
  const hasCategories = categories.length > 0

  const handleCategoryChange = useCallback((txId: string, next: string) => {
    setCategoryDrafts((prev) => ({ ...prev, [txId]: next }))
  }, [])

  return (
    <div className="p-4 md:p-6 space-y-4 md:space-y-5 max-w-6xl mx-auto">
      {/* Header */}
      <div className="flex items-start justify-between gap-3">
        <div>
          <h1 className="text-[24px] md:text-[28px] leading-tight tracking-[-0.5px] text-foreground">Transactions</h1>
          <p className="text-[12px] md:text-[13px] text-muted-foreground mt-0.5">
            {usdToInr
              ? `1 USD = ${usdToInr.toFixed(2)} INR${rateDate ? ` · ${rateDate}` : ''}`
              : 'FX rate unavailable'}
          </p>
        </div>
        <Button
          onClick={fetchNow}
          disabled={isBusy}
          variant="default"
          size="sm"
          className="gap-2 shrink-0"
        >
          <RefreshCw className={cn('h-3.5 w-3.5', isFetching && 'animate-spin')} />
          <span className="hidden sm:inline">{isFetching ? 'Fetching…' : 'Fetch Gmail'}</span>
          <span className="sm:hidden">{isFetching ? '…' : 'Fetch'}</span>
        </Button>
      </div>

      {/* Toolbar */}
      <div className="space-y-2">
        {/* Status filter pills */}
        <div className="flex items-center gap-1.5 overflow-x-auto pb-2 -mx-4 px-4 md:mx-0 md:px-0 border-b border-border/50 flex-nowrap md:flex-wrap">
          {(
            [
              { value: 'all', label: 'All' },
              { value: 'pending', label: 'Pending' },
              { value: 'needs_review', label: 'Review' },
              { value: 'failed', label: 'Failed' },
              { value: 'published', label: 'Published' },
            ] as { value: TxStatusFilter; label: string }[]
          ).map(({ value, label }) => {
            const isActive = statusFilter === value
            const statusCfg = value !== 'all' ? STATUS_CONFIG[value as Tx['status']] : null
            return (
              <button
                key={value}
                onClick={() => setStatusFilter(value)}
                className={cn(
                  'h-7 px-3 rounded-full border text-[12px] font-medium transition-colors shrink-0 whitespace-nowrap cursor-pointer',
                  isActive
                    ? value === 'all'
                      ? 'bg-foreground/10 text-foreground border-foreground/20'
                      : statusCfg?.className
                    : 'bg-transparent text-muted-foreground border-border hover:border-foreground/30 hover:text-foreground'
                )}
              >
                {label}
              </button>
            )
          })}
        </div>

        {/* Bulk actions — Save/Delete scroll on mobile; Publish menu must sit outside overflow-x-auto */}
        <div className="flex items-center gap-2 pb-1 -mx-4 px-4 md:mx-0 md:px-0 md:pb-0">
          <div className="flex items-center gap-2 overflow-x-auto md:overflow-visible md:flex-wrap flex-1 min-w-0">
            <Button
              variant="outline"
              size="sm"
              onClick={saveSelectedCategories}
              disabled={isBusy || selectedCount === 0}
              className="gap-1.5 text-[13px] shrink-0"
            >
              <CheckSquare className="h-3.5 w-3.5" />
              {savingCategoryId === '__bulk__' ? 'Saving…' : `Save (${selectedCount})`}
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={deleteSelectedTransactions}
              disabled={isBusy || selectedCount === 0}
              className="gap-1.5 text-[13px] shrink-0 text-destructive hover:text-destructive"
            >
              <Trash2 className="h-3.5 w-3.5" />
              {deletingId === '__bulk__' ? 'Deleting…' : `Delete (${selectedCount})`}
            </Button>
          </div>
          <div ref={publishSplitRef} className="relative flex shrink-0">
            <Button
              variant="default"
              size="sm"
              onClick={publishAllVisible}
              disabled={isBusy}
              className="gap-1.5 text-[13px] rounded-r-none pr-2.5"
            >
              <Upload className="h-3.5 w-3.5" />
              {publishingAll ? 'Publishing…' : 'Publish all'}
            </Button>
            <Button
              variant="default"
              size="sm"
              onClick={() => setPublishDropdownOpen((v) => !v)}
              disabled={isBusy}
              className="px-1.5 rounded-l-none border-l border-primary-foreground/20"
              aria-label="More publish options"
            >
              <ChevronDown className="h-3.5 w-3.5" />
            </Button>
            {publishDropdownOpen && (
              <div className="absolute top-full left-0 mt-1 z-20 w-full rounded-lg border border-border bg-card shadow-md overflow-hidden">
                <button
                  type="button"
                  onClick={() => { void publishSelectedTransactions(); setPublishDropdownOpen(false) }}
                  disabled={isBusy || selectedCount === 0}
                  className="flex h-9 w-full items-center gap-1.5 px-3 text-[13px] font-medium text-foreground hover:bg-muted/50 disabled:cursor-not-allowed disabled:opacity-50 whitespace-nowrap"
                >
                  <Upload className="h-3.5 w-3.5 shrink-0" />
                  {`Publish (${selectedCount})`}
                </button>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Status message */}
      {monarchWarning && (
        <div className="flex items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2.5 text-[13px] text-destructive">
          <AlertCircle className="h-3.5 w-3.5 shrink-0 mt-0.5 text-destructive" />
          <span>
            {monarchWarning}{' '}
            <Link
              href="/settings"
              className="font-medium text-primary underline underline-offset-2 hover:text-primary/80"
            >
              Open Settings
            </Link>
          </span>
        </div>
      )}

      {statusMessage && (
        <div
          className={cn(
            'flex items-start gap-2 rounded-lg border px-4 py-2.5 text-[13px]',
            statusMessage.variant === 'error'
              ? 'bg-destructive/5 border-destructive/30 text-destructive'
              : 'bg-card border-border text-foreground'
          )}
        >
          <AlertCircle
            className={cn(
              'h-3.5 w-3.5 shrink-0 mt-0.5',
              statusMessage.variant === 'error' ? 'text-destructive' : 'text-muted-foreground'
            )}
          />
          <span>
            {statusMessage.text}
            {statusMessage.monarchHref && (
              <>
                {' '}
                <a
                  href={statusMessage.monarchHref}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="font-medium text-primary underline underline-offset-2 hover:text-primary/80"
                >
                  Review in Monarch
                </a>
              </>
            )}
          </span>
        </div>
      )}

      {/* Desktop table */}
      <div className="hidden md:block rounded-xl border border-border bg-card overflow-hidden shadow-sm">
        <Table>
          <TableHeader>
            <TableRow className="bg-muted/40 hover:bg-muted/40 border-b border-border">
              <TableHead className="w-10 pl-4">
                <Checkbox
                  aria-label="Select all visible transactions"
                  checked={allSelected}
                  onCheckedChange={(checked) => {
                    setSelectedIds((prev) => {
                      const next = { ...prev }
                      for (const tx of filteredTxs) next[tx.id] = Boolean(checked)
                      return next
                    })
                  }}
                />
              </TableHead>
              <TableHead className="text-[12px] font-medium text-muted-foreground">Date</TableHead>
              <TableHead className="text-[12px] font-medium text-muted-foreground">Merchant</TableHead>
              <TableHead className="text-[12px] font-medium text-muted-foreground">Amount</TableHead>
              <TableHead className="text-[12px] font-medium text-muted-foreground min-w-[200px]">Category</TableHead>
              <TableHead className="text-[12px] font-medium text-muted-foreground">Status</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {filteredTxs.map((tx) => (
              <TableRow
                key={tx.id}
                className={cn(
                  'border-b border-border/60 transition-colors',
                  selectedIds[tx.id] && 'bg-primary/5'
                )}
              >
                <TableCell className="pl-4">
                  <Checkbox
                    aria-label={`Select transaction ${tx.id}`}
                    checked={Boolean(selectedIds[tx.id])}
                    onCheckedChange={(checked) =>
                      setSelectedIds((prev) => ({ ...prev, [tx.id]: Boolean(checked) }))
                    }
                  />
                </TableCell>
                <TableCell className="text-[13px] text-muted-foreground whitespace-nowrap">
                  {new Date(tx.email_received_at ?? tx.occurred_at).toLocaleDateString('en-IN', {
                    day: '2-digit',
                    month: 'short',
                    year: '2-digit',
                  })}
                  <div className="text-[11px] text-muted-foreground/70">
                    {new Date(tx.email_received_at ?? tx.occurred_at).toLocaleTimeString('en-IN', {
                      hour: '2-digit',
                      minute: '2-digit',
                    })}
                  </div>
                </TableCell>
                <TableCell className="text-[13px] font-medium text-foreground max-w-[200px] truncate">
                  {tx.merchant_raw}
                </TableCell>
                <TableCell className="text-[13px] whitespace-nowrap">
                  <span className="font-medium text-foreground">{tx.direction === 'credit' ? '+' : ''}₹{tx.amount.toFixed(0)}</span>
                  <div className="text-[11px] text-muted-foreground">
                    ${usdPerInr ? Math.abs(tx.amount * usdPerInr).toFixed(2) : '—'}
                  </div>
                </TableCell>
                <TableCell>
                  <TransactionCategoryField
                    txId={tx.id}
                    value={categoryDrafts[tx.id] ?? tx.category ?? ''}
                    onCategoryChange={handleCategoryChange}
                    categoryGroups={categoryGroups}
                    hasCategories={hasCategories}
                    disabled={isBusy}
                  />
                </TableCell>
                <TableCell>
                  {tx.status === 'failed' && tx.raw_payload?.publish_error ? (
                    <Badge
                      className={cn(
                        'border text-[11px] cursor-help',
                        STATUS_CONFIG[tx.status].className
                      )}
                      title={tx.raw_payload.publish_error}
                    >
                      {STATUS_CONFIG[tx.status].label}
                    </Badge>
                  ) : (
                    <Badge
                      className={cn('border text-[11px]', STATUS_CONFIG[tx.status].className)}
                    >
                      {STATUS_CONFIG[tx.status].label}
                    </Badge>
                  )}
                </TableCell>
              </TableRow>
            ))}
            {filteredTxs.length === 0 && (
              <TableRow>
                <TableCell colSpan={6} className="h-24 text-center text-[13px] text-muted-foreground">
                  {isLoading ? 'Loading transactions…' : 'No transactions match this filter.'}
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
      </div>

      {/* Mobile card list */}
      <div className="md:hidden space-y-2">
        {/* Select all */}
        {filteredTxs.length > 0 && (
          <div className="flex items-center gap-2 px-1">
            <Checkbox
              aria-label="Select all visible transactions"
              checked={allSelected}
              onCheckedChange={(checked) => {
                setSelectedIds((prev) => {
                  const next = { ...prev }
                  for (const tx of filteredTxs) next[tx.id] = Boolean(checked)
                  return next
                })
              }}
            />
            <span className="text-[12px] text-muted-foreground">Select all</span>
          </div>
        )}

        {filteredTxs.map((tx) => (
          <div
            key={tx.id}
            className={cn(
              'rounded-xl border border-border bg-card p-3 shadow-sm transition-colors',
              selectedIds[tx.id] && 'border-primary/30 bg-primary/5'
            )}
          >
            {/* Top row: checkbox + merchant + amount + status */}
            <div className="flex items-start gap-2.5 mb-2.5">
              <Checkbox
                aria-label={`Select transaction ${tx.id}`}
                checked={Boolean(selectedIds[tx.id])}
                onCheckedChange={(checked) =>
                  setSelectedIds((prev) => ({ ...prev, [tx.id]: Boolean(checked) }))
                }
                className="mt-0.5 shrink-0"
              />
              <div className="flex-1 min-w-0">
                <p className="text-[13px] font-medium text-foreground truncate">{tx.merchant_raw}</p>
                <p className="text-[11px] text-muted-foreground">
                  {new Date(tx.email_received_at ?? tx.occurred_at).toLocaleDateString('en-IN', {
                    day: '2-digit',
                    month: 'short',
                    year: '2-digit',
                  })}
                  {' · '}
                  {new Date(tx.email_received_at ?? tx.occurred_at).toLocaleTimeString('en-IN', {
                    hour: '2-digit',
                    minute: '2-digit',
                  })}
                </p>
              </div>
              <div className="shrink-0 text-right">
                <p className="text-[13px] font-semibold text-foreground">{tx.direction === 'credit' ? '+' : ''}₹{tx.amount.toFixed(0)}</p>
                <p className="text-[11px] text-muted-foreground">
                  ${usdPerInr ? Math.abs(tx.amount * usdPerInr).toFixed(2) : '—'}
                </p>
              </div>
            </div>

            {/* Bottom row: category + status badge + delete */}
            <div className="flex items-center gap-2">
              <div className="flex-1 min-w-0">
                <TransactionCategoryField
                  txId={tx.id}
                  value={categoryDrafts[tx.id] ?? tx.category ?? ''}
                  onCategoryChange={handleCategoryChange}
                  categoryGroups={categoryGroups}
                  hasCategories={hasCategories}
                  disabled={isBusy}
                />
              </div>
              {tx.status === 'failed' && tx.raw_payload?.publish_error ? (
                <Badge
                  className={cn('border text-[11px] shrink-0 cursor-help', STATUS_CONFIG[tx.status].className)}
                  title={tx.raw_payload.publish_error}
                >
                  {STATUS_CONFIG[tx.status].label}
                </Badge>
              ) : (
                <Badge className={cn('border text-[11px] shrink-0', STATUS_CONFIG[tx.status].className)}>
                  {STATUS_CONFIG[tx.status].label}
                </Badge>
              )}
              <Button
                variant="ghost"
                size="icon"
                className="h-7 w-7 shrink-0 text-muted-foreground hover:text-destructive hover:bg-destructive/10"
                onClick={() => deleteTransaction(tx.id)}
                disabled={isBusy}
                aria-label="Delete transaction"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </Button>
            </div>
          </div>
        ))}

        {filteredTxs.length === 0 && (
          <div className="rounded-xl border border-border bg-card p-8 text-center text-[13px] text-muted-foreground">
            {isLoading ? 'Loading transactions…' : 'No transactions match this filter.'}
          </div>
        )}
      </div>
    </div>
  )
}

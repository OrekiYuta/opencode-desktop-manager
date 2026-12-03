import type { WorkBuddyAccount } from "./types.js"

export function formatCredits(value: number | null | undefined): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "—"
  return new Intl.NumberFormat(undefined, { maximumFractionDigits: 6 }).format(value)
}

export function formatCombinedBalance(accounts: WorkBuddyAccount[]): string {
  if (!accounts.some((account) => account.totalCredits !== null)) return ""
  return accounts.map((acc) => formatCredits(acc.totalCredits)).join(" / ")
}

export function formatExpiryDate(value: string | number | null | undefined): string {
  if (!value) return "N/A"
  if (typeof value === "string") return value
  const d = new Date(value)
  if (Number.isNaN(d.getTime())) return "N/A"
  const pad = (n: number) => String(n).padStart(2, "0")
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

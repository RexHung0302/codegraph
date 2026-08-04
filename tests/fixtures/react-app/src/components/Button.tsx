import { cn } from '@/lib/utils'

export function Button({ label }: { label: string }) {
  return <button className={cn('btn')}>{label}</button>
}

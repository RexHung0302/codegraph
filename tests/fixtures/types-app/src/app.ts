import { format } from '@/lib'
import { Repo, name } from './repo'

export function run(repo: Repo): string {
  return format(repo.name())
}

export function moduleName(): string {
  return name()
}

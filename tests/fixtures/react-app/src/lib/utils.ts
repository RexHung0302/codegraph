export function cn(...parts: string[]): string {
  return parts.join(' ')
}

export const VERSION = '1.0.0'

export type Theme = 'light' | 'dark'

export interface User {
  id: string
  name: string
}

export enum Status {
  Active,
  Inactive,
}
